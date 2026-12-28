// Speech-to-text that stays on this PC. Runs whisper.cpp's server program and hands it one stretch of speech at a time.
// The program is started the first time it is needed and stopped after a while of quiet, so its model does not keep
// the graphics card's memory while nobody is talking. Nothing heard is written to a file or to the log.
import { execFile, spawn as spawnProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { terminateTree } from './detect.js';
import { UserError } from './hub.js';

const RATE = 16000;
const MAX_SECONDS = 30;
/** Below this the recording holds no voice. The program must not get it: from silence it makes up words. */
const QUIET = 0.004;
/** Words the model would otherwise spell its own way. Korean only: with "Claude" here it writes the names in English. */
const HINT = '모여톡에서 클로드와 코덱스에게 말합니다.';
const MADE_UP = [
  /시청해\s*주셔서\s*감사합니다/, /구독과\s*좋아요/, /다음\s*영상에서\s*만나요/, /MBC\s*뉴스/, /자막\s*(제공|제작)/, /한글\s*자막/,
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const bad = (why) => new UserError(`소리를 읽지 못했습니다. ${why}`);

/** The samples of a 16 kHz, mono, 16-bit recording; anything else is refused. */
export function readWav(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 44 || bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WAVE') throw bad('WAV 형식이 아닙니다.');
  let format = null;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = bytes.toString('latin1', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= bytes.length) {
      format = { kind: bytes.readUInt16LE(body), channels: bytes.readUInt16LE(body + 2), rate: bytes.readUInt32LE(body + 4), bits: bytes.readUInt16LE(body + 14) };
    } else if (id === 'data') {
      if (!format) break;
      if (format.kind !== 1 || format.channels !== 1 || format.rate !== RATE || format.bits !== 16) throw bad('16kHz 모노 16비트 소리만 받습니다.');
      const length = Math.min(size, bytes.length - body) & ~1;
      if (length > MAX_SECONDS * RATE * 2) throw bad(`한 번에 ${MAX_SECONDS}초까지만 받습니다.`);
      // A copy, so that the samples sit at an even address whatever the request's buffer looked like.
      return new Int16Array(new Uint8Array(bytes.subarray(body, body + length)).buffer);
    }
    at = body + size + (size & 1);
  }
  throw bad('소리 내용이 없습니다.');
}

/** How loud the recording is, from 0 (silence) to 1. */
export function loudness(samples) {
  if (!samples.length) return 0;
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.sqrt(sum / samples.length) / 32768;
}

/** What the program wrote, tidied; empty when it is one of the things the model makes up rather than hears. */
export function clean(text) {
  const out = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!out) return '';
  if (MADE_UP.some((re) => re.test(out))) return '';
  if (out.replace(/[\s.]/g, '') === HINT.replace(/[\s.]/g, '')) return ''; // the hint, read back
  if (/^[\[(*♪][^\])*]*[\])*♪]?\.?$/.test(out)) return ''; // "(박수)", "[음악]", "♪"
  // No Korean and letters from some other alphabet: a stray word in a language nobody spoke. English may stay.
  if (!/[가-힣]/.test(out) && /[^\x00-\x7f]/.test(out)) return '';
  return out;
}

function pickPort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
  });
}

/**
 * Stops a speech program left behind by a 모여톡 that was ended abruptly: nothing else would ever stop it, and it
 * would keep the graphics card's memory. The number on file may belong to another program by now, so only a
 * process that still carries the speech program's name is stopped.
 */
async function reap(pidFile, engine) {
  let pid;
  try { pid = Number(fs.readFileSync(pidFile, 'utf8')); } catch { return; }
  fs.rmSync(pidFile, { force: true });
  if (process.platform !== 'win32' || !Number.isSafeInteger(pid) || pid <= 0) return;
  const run = (file, args) => new Promise((resolve) => execFile(file, args, { windowsHide: true, timeout: 4000 }, (err, stdout) => resolve(err ? '' : String(stdout))));
  const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const listed = await run(path.join(system, 'tasklist.exe'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
  if (listed.toLowerCase().includes(`"${path.basename(engine).toLowerCase()}"`)) await run(path.join(system, 'taskkill.exe'), ['/PID', String(pid), '/T', '/F']);
}

export function createSpeech({
  engine, model, pidFile, log = () => {}, idleMs = 5 * 60_000, startMs = 30_000,
  spawn = spawnProcess, fetch = globalThis.fetch, exists = fs.existsSync, freePort = pickPort, stopChild = terminateTree,
} = {}) {
  let running = null; // { child, port, gone, ready }
  let starting = null;
  let idle = null;
  let queue = Promise.resolve();
  const reaped = pidFile ? reap(pidFile, engine).catch(() => {}) : Promise.resolve();
  const note = (pid) => { if (!pidFile) return; try { if (pid) fs.writeFileSync(pidFile, String(pid)); else fs.rmSync(pidFile, { force: true }); } catch { /* the note is a convenience */ } };

  const status = () => ({ available: Boolean(engine && model && exists(engine) && exists(model)) });

  async function start() {
    await reaped;
    const port = await freePort();
    // Only this PC can reach it, and it serves no pages: it answers the one request below.
    const child = spawn(engine, ['-m', model, '-l', 'ko', '--host', '127.0.0.1', '--port', String(port), '-nt'], { cwd: path.dirname(engine), windowsHide: true, stdio: 'ignore' });
    const entry = { child, port, gone: false };
    note(child.pid);
    const lost = () => { entry.gone = true; if (running === entry) running = null; };
    child.once('exit', lost);
    child.once('error', lost);
    const until = Date.now() + startMs;
    for (;;) {
      if (entry.gone) throw new Error('the speech program stopped while starting');
      if (Date.now() > until) { await stopChild(child); throw new Error('the speech program did not start in time'); }
      try { await (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) })).arrayBuffer(); break; } catch { await sleep(100); }
    }
    running = entry;
    return entry;
  }
  function ensure() {
    if (running && !running.gone) return Promise.resolve(running);
    starting ??= start().finally(() => { starting = null; });
    return starting;
  }
  async function halt() {
    clearTimeout(idle);
    const entry = running;
    running = null;
    if (starting) await starting.then((e) => stopChild(e.child), () => {});
    if (entry && !entry.gone) await stopChild(entry.child);
    if (running) { const late = running; running = null; await stopChild(late.child); }
    note(null);
  }
  function used() {
    clearTimeout(idle);
    idle = setTimeout(() => { halt().catch(() => {}); }, idleMs);
    idle.unref?.();
  }

  async function hearOnce(wav) {
    const entry = await ensure();
    const form = new FormData();
    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
    form.append('response_format', 'json');
    form.append('temperature', '0');
    form.append('language', 'ko');
    form.append('prompt', HINT);
    const res = await fetch(`http://127.0.0.1:${entry.port}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(45_000) });
    if (!res.ok) throw new Error(`the speech program answered ${res.status}`);
    const data = await res.json();
    if (typeof data?.text !== 'string') throw new Error('the speech program sent no text');
    return clean(data.text);
  }
  async function hear(wav) {
    if (loudness(readWav(wav)) < QUIET) return { text: '' };
    if (!status().available) throw new UserError('이 PC에는 음성 인식 프로그램이 없습니다.');
    used();
    for (let attempt = 1; ; attempt++) {
      try {
        const text = await hearOnce(wav);
        used();
        return { text };
      } catch (e) {
        log(`speech: ${e?.message ?? e}`);
        await halt(); // a program that hung or died is replaced by a fresh one, once
        if (attempt === 2) throw new UserError('음성 인식 프로그램이 응답하지 않습니다. 다시 눌러 주세요.');
      }
    }
  }

  return {
    status,
    /** Starts the program ahead of the first words, so they do not wait for the model to load. */
    async warm() {
      if (!status().available) return;
      used();
      await ensure();
    },
    /** One stretch of speech (a WAV file's bytes) to text. One at a time, in the order they came. */
    transcribe(wav) {
      const turn = queue.then(() => hear(wav));
      queue = turn.catch(() => {});
      return turn;
    },
    stop: halt,
  };
}

// Starts 모여톡: one copy per computer, a local web server, and an app window.
// Run with: node --experimental-sqlite --disable-warning=ExperimentalWarning server/index.js [--port N] [--no-open]
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { detectAll } from './detect.js';
import { createHub } from './hub.js';
import { openLogin, setupFor } from './setup.js';
import { createAvatarStore } from './avatars.js';
import { createSpeech } from './speech.js';
import { createUsageService } from './usage.js';
import { getAdapters } from './adapters/index.js';

const config = loadConfig();
const runFile = path.join(config.run, 'server.json');
const logFile = path.join(config.logs, `server-${new Date().toLocaleDateString('sv-SE')}.log`);
const log = (line) => fs.appendFile(logFile, `${new Date().toISOString()} ${line}\n`, () => {});

/** Shows the chat as its own window (Edge or Chrome app mode), or in the default browser if neither is there. */
function openWindow(url) {
  if (process.platform !== 'win32') return;
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const browsers = roots.flatMap((r) => [path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe')]);
  const browser = browsers.find((b) => fs.existsSync(b));
  const [cmd, args] = browser ? [browser, [`--app=${url}`, '--window-size=1240,860']] : ['rundll32.exe', ['url.dll,FileProtocolHandler', url]];
  spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
}

/** If 모여톡 is already running, returns its address so this launch can just show that window. */
async function runningInstance() {
  try {
    const info = JSON.parse(fs.readFileSync(runFile, 'utf8'));
    const res = await fetch(`http://127.0.0.1:${info.port}/api/ping`, { signal: AbortSignal.timeout(1500) });
    const body = await res.json();
    if (body.app === 'moyeotalk' && body.pid === info.pid) return `http://127.0.0.1:${info.port}/?t=${info.token}`;
  } catch { /* not running, or a stale file */ }
  return null;
}

const lockFile = path.join(config.run, 'server.lock');
/** Takes the one-copy lock before anything else is opened. Returns false while another copy holds it. */
function takeLock() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(lockFile, String(process.pid), { flag: 'wx' });
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let alive = false;
      try { process.kill(Number(fs.readFileSync(lockFile, 'utf8')), 0); alive = true; } catch { /* its owner is gone */ }
      if (alive) return false;
      fs.rmSync(lockFile, { force: true }); // left behind by a copy that crashed
    }
  }
  return false;
}
function showExisting(url) {
  console.log(`MOYEOTALK_READY ${url}`);
  if (config.open) openWindow(url);
  process.exit(0);
}

let existing = await runningInstance();
if (existing) showExisting(existing);
if (!takeLock()) {
  // Another copy is starting this very moment: wait for it rather than open the database a second time.
  for (let i = 0; i < 40 && !existing; i++) {
    await new Promise((r) => setTimeout(r, 250));
    existing = await runningInstance();
  }
  if (existing) showExisting(existing);
  // Nothing came up: the lock belongs to an unrelated program that happens to have the same process number.
  fs.rmSync(lockFile, { force: true });
  if (!takeLock()) {
    console.error('모여톡이 이미 시작되는 중입니다. 잠시 뒤 다시 실행해 주세요.');
    process.exit(1);
  }
}
const releaseLock = () => { try { if (fs.readFileSync(lockFile, 'utf8') === String(process.pid)) fs.rmSync(lockFile, { force: true }); } catch { /* already gone */ } };
process.on('exit', releaseLock);

const db = openDb(config.db);
const adapters = getAdapters({ fakeAgents: config.fakeAgents });
// How much of each AI's plan is left, and which models it offers. Read again whenever an AI finishes a turn.
let usage = null;
const hub = createHub({ db, config, adapters, log, onTurnEnd: (agentId) => { usage?.refresh(agentId, { force: true }).catch(() => {}); } });
const token = randomBytes(24).toString('hex');
// Each AI carries its own "what to do next" guide, so the window can walk a newcomer through install and sign-in.
const rescan = async () => {
  const found = (await detectAll(adapters)).map((a) => ({ ...a, setup: setupFor(a) }));
  hub.setAgents(found);
  usage?.refresh().catch(() => {}); // an AI that has just been signed in shows its allowance without waiting for a turn
  return found;
};
usage = createUsageService({
  adapters,
  ready: (agentId) => hub.agents().find((a) => a.id === agentId)?.setup?.step === 'ready',
  onChange: (snapshot) => app.broadcast('usage', { usage: snapshot }),
  log,
});
// Speech recognition on this PC, where its program and model are installed.
const speech = createSpeech({ engine: config.speechEngine, model: config.speechModel, pidFile: path.join(config.run, 'speech.pid'), log });
const app = createApp({ hub, config, token, rescan, openLogin, usage, avatars: createAvatarStore({ dir: config.avatars }), speech, log });

let closing = false;
async function shutdown(reason) {
  if (closing) return;
  closing = true;
  log(`stopping: ${reason}`);
  try { if (JSON.parse(fs.readFileSync(runFile, 'utf8')).pid === process.pid) fs.rmSync(runFile, { force: true }); } catch { /* already gone */ }
  await Promise.race([Promise.all([hub.shutdown(), Promise.resolve(speech.stop()).catch(() => {})]), new Promise((r) => setTimeout(r, 5000))]);
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 2000))]);
  db.close();
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (e) => log(`uncaught: ${e?.stack ?? e}`));
process.on('unhandledRejection', (e) => log(`unhandled: ${e?.stack ?? e}`));

// The browser remembers "allow the microphone" per address, and the address includes the port. So the port stays the
// same from one start to the next where it can; when another program has taken it, any free port will do.
const remembered = config.port ? 0 : Number(db.getSetting('port', 0)) || 0;
let retried = false;
app.server.on('error', (e) => {
  if (e.code === 'EADDRINUSE' && remembered && !retried) { retried = true; app.server.listen(0, '127.0.0.1'); return; }
  console.error(`모여톡을 시작하지 못했습니다: ${e.message}`);
  process.exit(1);
});
app.server.listen(config.port || remembered, '127.0.0.1');
app.server.once('listening', async () => {
  const { port } = app.server.address();
  if (!config.port) db.setSetting('port', port);
  const url = `http://127.0.0.1:${port}/?t=${token}`;
  fs.writeFileSync(runFile, JSON.stringify({ pid: process.pid, port, token, startedAt: Date.now() }));
  log(`started on port ${port}, data in ${config.dataDir}`);
  await rescan().catch((e) => log(`detect failed: ${e?.stack ?? e}`));
  console.log(`MOYEOTALK_READY ${url}`);
  if (config.open) {
    openWindow(url);
    // Closing the window closes the program, once no AI is still working.
    setInterval(() => {
      if (app.clientCount() === 0 && !hub.busy() && Date.now() - app.lastClientAt() > config.idleExitMs) shutdown('window closed');
    }, 10_000).unref();
  }
});

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { UserError } from '../server/hub.js';
import { clean, createSpeech, loudness, readWav } from '../server/speech.js';

/** A WAV file of `seconds` of a 220 Hz tone at the given loudness (0..1). */
function wav({ seconds = 1, level = 0.2, rate = 16000, channels = 1, bits = 16, kind = 1 } = {}) {
  const n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8, 'latin1');
  b.writeUInt32LE(16, 16); b.writeUInt16LE(kind, 20); b.writeUInt16LE(channels, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * channels * bits / 8, 28); b.writeUInt16LE(channels * bits / 8, 32); b.writeUInt16LE(bits, 34);
  b.write('data', 36, 'latin1'); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 220 / rate) * level * 32767), 44 + i * 2);
  return b;
}

/** A pretend speech program: `answer(form)` plays the program's reply to each recording. */
function engine({ answer = () => ({ text: ' 안녕하세요.\n' }), up = () => true } = {}) {
  const children = [], heard = [], stopped = [];
  const spawn = (file, args) => { const child = new EventEmitter(); child.file = file; child.args = args; children.push(child); return child; };
  const fetch = async (url, init) => {
    const child = children.at(-1);
    if (!child || child.dead || !up(children.length)) throw new Error('connection refused');
    if (init?.method !== 'POST') return { arrayBuffer: async () => new ArrayBuffer(0) }; // the "are you up?" knock
    heard.push(Object.fromEntries([...init.body.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : 'file'])));
    const reply = await answer(heard.length, children.length);
    if (reply instanceof Error) throw reply;
    return { ok: true, json: async () => reply };
  };
  const stopChild = async (child) => { if (!child.dead) { child.dead = true; stopped.push(child); child.emit('exit'); } };
  const make = (more = {}) => createSpeech({ engine: 'C:/speech/whisper-server.exe', model: 'D:/speech/model.bin', spawn, fetch, stopChild, exists: () => true, freePort: async () => 5000 + children.length, ...more });
  return { children, heard, stopped, make };
}

test('readWav: only 16 kHz mono 16-bit recordings of up to 30 seconds', () => {
  assert.equal(readWav(wav({ seconds: 0.5 })).length, 8000);
  for (const broken of [Buffer.from('not a wav file at all, just some text that is long enough'), wav({ rate: 44100 }), wav({ channels: 2 }), wav({ bits: 8 }), wav({ kind: 3 }), wav({ seconds: 31 }), wav().subarray(0, 40), 'text']) {
    assert.throws(() => readWav(broken), UserError);
  }
});

test('clean: tidies what was heard and drops what the model makes up', () => {
  assert.equal(clean(' 클로드만  대답해봐\n 지금 누가 듣고 있어.\n'), '클로드만 대답해봐 지금 누가 듣고 있어.');
  assert.equal(clean('감사합니다.'), '감사합니다.', 'a real thing to say');
  assert.equal(clean('OK, Claude Code'), 'OK, Claude Code', 'English may be what was said');
  for (const made of [' Ďakujem.', '시청해 주셔서 감사합니다.', '구독과 좋아요 부탁드립니다', 'MBC 뉴스 김철수입니다.', '(박수)', '[음악]', '♪', 'ご視聴ありがとうございました', '모여톡에서 클로드와 코덱스에게 말합니다.', '   ']) {
    assert.equal(clean(made), '', made);
  }
});

test('silence never reaches the speech program', async () => {
  const e = engine();
  const speech = e.make();
  assert.ok(loudness(readWav(wav({ level: 0 }))) < 0.001);
  assert.deepEqual(await speech.transcribe(wav({ level: 0.0005 })), { text: '' });
  assert.equal(e.children.length, 0, 'the program was not even started');
});

test('the program starts on first use, is reused, and gets Korean and the hint with every recording', async () => {
  const e = engine();
  const speech = e.make();
  assert.deepEqual(speech.status(), { available: true });
  assert.deepEqual(await speech.transcribe(wav()), { text: '안녕하세요.' });
  assert.deepEqual(await speech.transcribe(wav()), { text: '안녕하세요.' });
  assert.equal(e.children.length, 1);
  const [child] = e.children;
  assert.equal(child.file, 'C:/speech/whisper-server.exe');
  assert.deepEqual(child.args.slice(0, 6), ['-m', 'D:/speech/model.bin', '-l', 'ko', '--host', '127.0.0.1'], 'this PC only');
  assert.equal(e.heard[0].language, 'ko');
  assert.equal(e.heard[0].temperature, '0');
  assert.match(e.heard[0].prompt, /클로드/);
  await speech.stop();
  assert.equal(e.stopped.length, 1);
});

test('recordings are written down one at a time, in the order they came', async () => {
  const order = [];
  const e = engine({ answer: async (n) => { order.push(`start ${n}`); await new Promise((r) => setTimeout(r, n === 1 ? 30 : 1)); order.push(`end ${n}`); return { text: `말 ${n}` }; } });
  const speech = e.make();
  const [a, b] = await Promise.all([speech.transcribe(wav()), speech.transcribe(wav())]);
  assert.deepEqual([a.text, b.text], ['말 1', '말 2']);
  assert.deepEqual(order, ['start 1', 'end 1', 'start 2', 'end 2']);
  await speech.stop();
});

test('a program that stops answering is replaced once, then the user is told', async () => {
  const e = engine({ answer: (n) => (n === 1 ? new Error('hung') : { text: '다시 들었어요' }) });
  const speech = e.make();
  assert.deepEqual(await speech.transcribe(wav()), { text: '다시 들었어요' });
  assert.equal(e.children.length, 2, 'a fresh program took over');
  assert.equal(e.stopped.length, 1);

  const dead = engine({ answer: () => new Error('hung') });
  await assert.rejects(dead.make().transcribe(wav()), (err) => err instanceof UserError && /응답하지 않습니다/.test(err.message));
  assert.equal(dead.children.length, 2);
});

test('after a while of quiet the program is stopped, and started again when needed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const e = engine();
  const speech = e.make({ idleMs: 60_000 });
  await speech.warm();
  assert.equal(e.children.length, 1);
  t.mock.timers.tick(60_000);
  await new Promise((r) => setImmediate(r));
  assert.equal(e.stopped.length, 1, 'the graphics memory is given back');
  assert.deepEqual(await speech.transcribe(wav()), { text: '안녕하세요.' });
  assert.equal(e.children.length, 2);
  await speech.stop();
});

test('without the program or its model, nothing is available and nothing is started', async () => {
  const e = engine();
  const speech = e.make({ exists: (file) => !file.endsWith('model.bin') });
  assert.deepEqual(speech.status(), { available: false });
  await speech.warm();
  await assert.rejects(speech.transcribe(wav()), UserError);
  assert.equal(e.children.length, 0);
});

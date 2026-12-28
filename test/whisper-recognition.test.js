import assert from 'node:assert/strict';
import test from 'node:test';
import { createDictation } from '../web/dictation.js';
import { createSegmenter, createWhisperRecognition, encodeWav, RATE } from '../web/whisper-recognition.js';

/** `ms` of sound: a tone at `level` (0 = silence, with a little room noise). */
function sound(ms, level = 0) {
  const out = new Float32Array(Math.round(ms * RATE / 1000));
  for (let i = 0; i < out.length; i++) out[i] = Math.sin(i * 2 * Math.PI * 200 / RATE) * level + Math.sin(i * 7.3) * 0.001;
  return out;
}
const seconds = (samples) => samples.length / RATE;

test('encodeWav: a 16 kHz mono 16-bit file', () => {
  const view = new DataView(encodeWav(Int16Array.of(1, -2, 32767)));
  const tag = (at) => String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i)));
  assert.deepEqual([tag(0), tag(8), tag(12), tag(36)], ['RIFF', 'WAVE', 'fmt ', 'data']);
  assert.deepEqual([view.getUint16(20, true), view.getUint16(22, true), view.getUint32(24, true), view.getUint16(34, true), view.getUint32(40, true)], [1, 1, 16000, 16, 6]);
  assert.deepEqual([view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true)], [1, -2, 32767]);
});

test('segmenter: speech is cut at the pauses, with a little room before and after', () => {
  const segments = [];
  let voice = 0;
  const seg = createSegmenter({ onVoice: () => voice++, onSegment: (s) => segments.push(s) });
  seg.push(sound(1000));
  assert.equal(voice, 0, 'quiet is not speech');
  seg.push(sound(1500, 0.2));
  assert.equal(voice > 0, true);
  assert.equal(segments.length, 0, 'still speaking');
  seg.push(sound(600));
  assert.equal(segments.length, 0, 'a short breath does not end the sentence');
  seg.push(sound(900, 0.2));
  seg.push(sound(1000));
  assert.equal(segments.length, 1);
  assert.ok(seconds(segments[0]) > 3.0 && seconds(segments[0]) < 3.6, `one stretch with the breath inside it: ${seconds(segments[0])}s`);
  seg.push(sound(800, 0.2));
  seg.push(sound(1000));
  assert.equal(segments.length, 2, 'what is said after the pause is its own stretch');
});

test('segmenter: clicks and silence are never sent, long speech is cut, and the user can finish mid-sentence', () => {
  const segments = [];
  let voice = 0;
  const seg = createSegmenter({ onVoice: () => voice++, onSegment: (s) => segments.push(s) });
  seg.push(sound(500));
  seg.push(sound(40, 0.5)); // a click
  seg.push(sound(1500));
  seg.push(sound(200, 0.3)); // a cough
  seg.push(sound(1500));
  assert.equal(segments.length, 0);

  voice = 0;
  seg.push(sound(26_000, 0.2));
  assert.equal(segments.length, 1, 'no stretch is longer than one request may be');
  assert.ok(seconds(segments[0]) <= 25.1);
  assert.ok(voice >= 20, 'while speech goes on, the listener keeps being told so');

  seg.push(sound(600, 0.2));
  seg.flush();
  assert.equal(segments.length, 2, 'pressing "done" keeps the words in progress');
  seg.flush();
  assert.equal(segments.length, 2);
});

/** A pretend microphone and sound system; `feed(samples)` plays sound into the recogniser. */
function rig({ transcribe, deny } = {}) {
  const track = { stopped: false, stop() { this.stopped = true; } };
  const context = { state: 'running', closed: false, audioWorklet: { addModule: async () => {} }, destination: {}, createMediaStreamSource: () => ({ connect() {} }), async close() { this.closed = true; this.state = 'closed'; } };
  let tap;
  const Recognition = createWhisperRecognition({
    transcribe,
    media: { getUserMedia: async () => { if (deny) throw Object.assign(new Error('no'), { name: deny }); return { getTracks: () => [track] }; } },
    AudioContextClass: class { constructor(options) { context.options = options; return context; } },
    WorkletNode: class { constructor() { this.port = {}; tap = this; } connect() {} },
  });
  return { Recognition, track, context, feed: (samples) => tap.port.onmessage({ data: samples }) };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test('what was said appears in the order it was said, even when the answers come back out of order', async () => {
  const waiting = [];
  const r = rig({ transcribe: (wav) => new Promise((resolve) => waiting.push({ wav, resolve })) });
  const rec = new r.Recognition();
  const events = [];
  rec.onstart = () => events.push('start');
  rec.onresult = (e) => events.push(e.results.map((x) => x[0].transcript).join(' | '));
  rec.onend = () => events.push('end');
  rec.start();
  await settle();
  assert.deepEqual(events, ['start']);
  assert.equal(r.context.options.sampleRate, 16000);
  r.feed(sound(500)); r.feed(sound(1000, 0.2)); r.feed(sound(900));
  r.feed(sound(1000, 0.2)); r.feed(sound(900));
  await settle();
  assert.equal(waiting.length, 2);
  assert.ok(waiting[0].wav instanceof ArrayBuffer);
  waiting[1].resolve(' 둘째 말 ');
  await settle();
  waiting[0].resolve('첫째 말');
  await settle();
  assert.deepEqual(events, ['start', '둘째 말', '첫째 말 | 둘째 말']);

  r.feed(sound(800, 0.2)); // still talking when "done" is pressed
  rec.stop();
  assert.equal(r.track.stopped, true, 'the microphone is let go at once');
  await settle();
  assert.equal(events.includes('end'), false, 'but the last words are waited for');
  waiting[2].resolve('마지막 말');
  await settle();
  assert.deepEqual(events.slice(-2), ['첫째 말 | 둘째 말 | 마지막 말', 'end']);
  assert.equal(r.context.closed, true);
});

test('made-up or empty answers add nothing, and abort drops what is still on its way', async () => {
  const waiting = [];
  const r = rig({ transcribe: () => new Promise((resolve) => waiting.push(resolve)) });
  const rec = new r.Recognition();
  const results = [];
  let ended = 0;
  rec.onresult = (e) => results.push(e.results.length);
  rec.onend = () => ended++;
  rec.start();
  await settle();
  r.feed(sound(500)); r.feed(sound(1000, 0.2)); r.feed(sound(900));
  await settle();
  waiting[0]('');
  await settle();
  assert.deepEqual(results, [], 'nothing heard, nothing shown');
  r.feed(sound(1000, 0.2)); r.feed(sound(900));
  await settle();
  rec.abort();
  assert.equal(ended, 1);
  assert.equal(r.track.stopped, true);
  waiting[1]('늦게 온 말');
  await settle();
  assert.deepEqual(results, []);
  assert.equal(ended, 1);
});

test('a refused microphone, a missing microphone and a failing speech program each say so', async () => {
  for (const [deny, error] of [['NotAllowedError', 'not-allowed'], ['NotFoundError', 'audio-capture']]) {
    const r = rig({ transcribe: async () => '', deny });
    const rec = new r.Recognition();
    const seen = [];
    rec.onerror = (e) => seen.push(e.error);
    rec.onend = () => seen.push('end');
    rec.start();
    await settle();
    assert.deepEqual(seen, [error, 'end']);
  }
  const r = rig({ transcribe: async () => { throw new Error('down'); } });
  const rec = new r.Recognition();
  const seen = [];
  rec.onerror = (e) => seen.push(e.error);
  rec.onend = () => seen.push('end');
  rec.start();
  await settle();
  r.feed(sound(500)); r.feed(sound(1000, 0.2)); r.feed(sound(900));
  await settle();
  assert.deepEqual(seen, ['engine', 'end']);
  assert.equal(r.track.stopped, true);
});

test('with dictation.js: words land in the draft, and long speech is not cut off by the silence timer', async (t) => {
  const r = rig({ transcribe: async () => '클로드만 대답해 봐' });
  const input = { value: '', selectionStart: 0, selectionEnd: 0, readOnly: false, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; } };
  const phases = [];
  const speech = createDictation(input, (phase, error) => phases.push(error ?? phase), r.Recognition, { quietMs: 4000, maxMs: 60_000 });
  speech.start();
  await settle();
  assert.equal(phases.at(-1), 'listening');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (let i = 0; i < 12; i++) { r.feed(sound(1000, 0.2)); t.mock.timers.tick(1000); } // twelve seconds without a breath
  assert.equal(speech.active, true, 'speaking for longer than the silence limit is not silence');
  r.feed(sound(900));
  t.mock.timers.reset();
  await settle();
  assert.equal(input.value, '클로드만 대답해 봐');
  speech.stop();
  await settle();
  assert.equal(speech.active, false);
  assert.equal(input.readOnly, false);
  assert.equal(r.track.stopped, true);
});

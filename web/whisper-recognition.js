// Speech recognition done by the speech program on this PC, shaped like the browser's own SpeechRecognition so that
// dictation.js can use either. The microphone's sound is cut into stretches of speech at the pauses; each stretch is
// sent off to be written down, and silence is never sent (from silence the model makes up words).
export const RATE = 16000;
const FRAME = 320; // 20 ms

/** A WAV file (16 kHz, mono, 16-bit) holding these samples. */
export function encodeWav(samples) {
  const bytes = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at, s) => { for (let i = 0; i < s.length; i++) bytes.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); bytes.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVE');
  text(12, 'fmt '); bytes.setUint32(16, 16, true); bytes.setUint16(20, 1, true); bytes.setUint16(22, 1, true);
  bytes.setUint32(24, RATE, true); bytes.setUint32(28, RATE * 2, true); bytes.setUint16(32, 2, true); bytes.setUint16(34, 16, true);
  text(36, 'data'); bytes.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) bytes.setInt16(44 + i * 2, samples[i], true);
  return bytes.buffer;
}

/**
 * Finds the stretches of speech in a stream of sound. Feed it samples (-1..1) with push(); it calls
 * onVoice() when someone starts speaking and about once a second while they go on, and onSegment(samples) with
 * each finished stretch. A stretch ends at a pause, or when it has grown as long as one request may be.
 */
export function createSegmenter({
  onVoice = () => {}, onSegment = () => {},
  pauseMs = 700, minSpeechMs = 300, leadMs = 240, tailMs = 240, maxMs = 25_000, beatMs = 1000,
} = {}) {
  const frames = (ms) => Math.round(ms / 20);
  const lead = []; // the last moments of quiet, so the first syllable is not cut off
  let rest = new Float32Array(0);
  let noise = 0.004; // how loud the room is when nobody speaks; follows the microphone
  let speaking = false;
  let loudRun = 0, quietRun = 0, voiced = 0, sinceBeat = 0;
  let taken = [];

  function close() {
    const enough = voiced >= frames(minSpeechMs);
    // The pause that ended the stretch is not part of it, beyond a short tail.
    const keep = taken.length - Math.max(0, quietRun - frames(tailMs));
    const kept = taken.slice(0, Math.max(keep, 0));
    speaking = false; loudRun = 0; quietRun = 0; voiced = 0; sinceBeat = 0; taken = [];
    if (!enough || !kept.length) return;
    const out = new Int16Array(kept.length * FRAME);
    kept.forEach((frame, i) => { for (let j = 0; j < FRAME; j++) out[i * FRAME + j] = Math.max(-32768, Math.min(32767, Math.round(frame[j] * 32767))); });
    onSegment(out);
  }

  function frame(samples) {
    let sum = 0;
    for (const s of samples) sum += s * s;
    const level = Math.sqrt(sum / FRAME);
    const loud = level > Math.max(0.012, noise * 3.5);
    if (!speaking) {
      if (!loud) noise = noise * 0.95 + level * 0.05;
      lead.push(samples);
      if (lead.length > frames(leadMs)) lead.shift();
      loudRun = loud ? loudRun + 1 : 0;
      if (loudRun < 3) return; // a click or a bump is not speech
      speaking = true;
      taken = lead.splice(0);
      voiced = loudRun; quietRun = 0; sinceBeat = 0;
      onVoice();
      return;
    }
    taken.push(samples);
    if (loud) { voiced++; quietRun = 0; } else quietRun++;
    if (++sinceBeat >= frames(beatMs)) { sinceBeat = 0; if (quietRun < frames(pauseMs) / 2) onVoice(); }
    if (quietRun >= frames(pauseMs) || taken.length >= frames(maxMs)) close();
  }

  return {
    push(samples) {
      const all = new Float32Array(rest.length + samples.length);
      all.set(rest); all.set(samples, rest.length);
      let at = 0;
      for (; at + FRAME <= all.length; at += FRAME) frame(all.subarray(at, at + FRAME));
      rest = all.slice(at);
    },
    /** The user is done: whatever was being said counts as a finished stretch. */
    flush() { if (speaking) close(); },
  };
}

export function createWhisperRecognition({
  transcribe, media = globalThis.navigator?.mediaDevices, AudioContextClass = globalThis.AudioContext,
  WorkletNode = globalThis.AudioWorkletNode, worklet = '/pcm-worklet.js',
} = {}) {
  return class WhisperRecognition {
    #phase = 'idle'; // idle -> starting -> listening -> stopping -> over
    #stream; #context; #segmenter;
    #heard = []; // one entry per stretch, in the order spoken; null until its text is back
    #waiting = 0;

    start() {
      if (this.#phase !== 'idle') return;
      this.#phase = 'starting';
      this.#open().catch((e) => this.#fail(e?.name === 'NotAllowedError' || e?.name === 'SecurityError' ? 'not-allowed'
        : e?.name === 'NotFoundError' || e?.name === 'NotReadableError' || e?.name === 'OverconstrainedError' ? 'audio-capture' : 'engine'));
    }

    async #open() {
      if (!media?.getUserMedia || !AudioContextClass) throw Object.assign(new Error('no microphone support'), { name: 'NotFoundError' });
      const stream = await media.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      this.#stream = stream;
      if (this.#phase !== 'starting') return this.#close(); // called off while the browser was asking
      // The browser converts the microphone to the rate the speech program wants.
      const context = this.#context = new AudioContextClass({ sampleRate: RATE });
      await context.audioWorklet.addModule(worklet);
      if (this.#phase !== 'starting') return this.#close();
      const tap = new WorkletNode(context, 'pcm-tap');
      this.#segmenter = createSegmenter({
        onVoice: () => { if (this.#phase === 'listening') this.onspeechstart?.(); },
        onSegment: (samples) => this.#send(samples),
      });
      tap.port.onmessage = (e) => { if (this.#phase === 'listening') this.#segmenter.push(e.data); };
      context.createMediaStreamSource(stream).connect(tap);
      tap.connect(context.destination); // it plays nothing; being connected keeps it running
      this.#phase = 'listening';
      this.onstart?.();
    }

    #send(samples) {
      const at = this.#heard.push(null) - 1;
      this.#waiting++;
      if (this.#phase === 'listening') this.onspeechend?.();
      Promise.resolve().then(() => transcribe(encodeWav(samples))).then((text) => {
        if (this.#phase === 'over') return;
        this.#heard[at] = String(text ?? '').trim();
        // Everything heard so far, in the order it was said, even when a later stretch came back first.
        const results = this.#heard.filter(Boolean).map((transcript) => [{ transcript }]);
        if (results.length) this.onresult?.({ results });
      }, () => this.#fail('engine')).finally(() => {
        this.#waiting--;
        if (this.#phase === 'stopping' && !this.#waiting) this.#end();
      });
    }

    /** Stop listening, but wait for what was already said to be written down. */
    stop() {
      if (this.#phase === 'starting') return this.abort();
      if (this.#phase !== 'listening') return;
      this.#phase = 'stopping';
      this.#segmenter?.flush();
      this.#close();
      if (!this.#waiting) this.#end();
    }

    /** Stop at once and drop whatever has not come back yet. */
    abort() {
      if (this.#phase === 'idle' || this.#phase === 'over') return;
      this.#end();
    }

    #fail(error) {
      if (this.#phase === 'over') return;
      this.#phase = 'over';
      this.#close();
      this.onerror?.({ error });
      this.onend?.();
    }
    #end() {
      this.#phase = 'over';
      this.#close();
      this.onend?.();
    }
    /** Lets go of the microphone, so that Windows stops showing it as in use. */
    #close() {
      for (const track of this.#stream?.getTracks?.() ?? []) track.stop();
      this.#stream = null;
      const context = this.#context;
      this.#context = null;
      if (context && context.state !== 'closed') Promise.resolve(context.close()).catch(() => {});
    }
  };
}

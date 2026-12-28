// One controller per composer. Speech only edits a draft, never sends a message.
// The draft stays the user's while the microphone is on: what they delete or fix is kept, and what is heard after
// that is added where the cursor is.
// People stop to think in the middle of a sentence: four seconds of silence cut them off. Nothing is sent on its own,
// so waiting longer costs nothing but a moment.
export const QUIET_MS = 10_000;
export const MAX_LISTEN_MS = 180_000;

const errors = {
  'not-allowed': '마이크를 사용할 수 없습니다. 브라우저와 Windows 설정에서 마이크를 허용해 주세요.',
  'service-not-allowed': '브라우저에서 음성 인식 서비스가 차단됐습니다.',
  'audio-capture': '마이크 연결과 기본 입력 장치를 확인해 주세요.',
  'no-speech': '목소리가 들리지 않았습니다. 마이크를 확인하고 다시 말해 주세요.',
  network: '음성 인식 서비스에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.',
  'language-not-supported': '이 브라우저에서는 한국어 음성 입력을 지원하지 않습니다.',
  unsupported: '이 브라우저에서는 음성 입력을 지원하지 않습니다.',
  timeout: '마이크를 준비하지 못했습니다. 마이크 권한을 확인해 주세요.',
  engine: '음성 인식 프로그램이 응답하지 않습니다. 다시 눌러 주세요.',
};

// Each event contains the whole session, including revisions to the last phrase.
function transcript(results) {
  return Array.from(results, result => result[0]?.transcript.trim())
    .filter(Boolean).join(' ').replace(/ +([,.!?。？！])/gu, '$1');
}

function preview(input, session, text) {
  const { draft, start, end } = session;
  if (!text) {
    input.value = draft;
    input.setSelectionRange(start, end);
    return;
  }
  const before = draft.slice(0, start);
  const after = draft.slice(end);
  const left = before && !/[\s@([{"'“‘]$/u.test(before) && !/^[,.!?。？！]/u.test(text) ? ' ' : '';
  const right = after && !/^[\s,.!?。？！)\]}"'”’]/u.test(after) ? ' ' : '';
  const caret = before.length + left.length + text.length;
  input.value = before + left + text + right + after;
  input.setSelectionRange(caret, caret);
}

export function createDictation(input, update, Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition,
  { quietMs = QUIET_MS, maxMs = MAX_LISTEN_MS } = {}) {
  let active;

  function disconnect(session) {
    try { session.recognition?.abort(); } catch { /* Already disconnected. */ }
  }

  function finish(session, { abort = false, cancel = false, error } = {}) {
    if (!session || active !== session) return;
    active = null; // Ignore late events, including synchronous ones from abort().
    clearTimeout(session.timer);
    clearTimeout(session.limit);
    if (abort) disconnect(session);
    for (const [type, fn] of Object.entries(session.keys ?? {})) input.removeEventListener?.(type, fn);
    if (cancel) preview(input, session.original, '');
    update('idle', error && (errors[error] || '음성 입력이 중단됐습니다. 다시 시도해 주세요.'));
  }

  function stop() {
    const session = active;
    if (!session || session.stopping) return;
    if (!session.started) return finish(session, { abort: true });
    session.stopping = true;
    update('stopping');
    clearTimeout(session.timer);
    clearTimeout(session.limit);
    // stop() can deliver one final correction before the end event.
    session.timer = setTimeout(() => finish(session, { abort: true }), 3000);
    try { session.recognition.stop(); } catch { finish(session, { abort: true }); }
  }

  function start() {
    if (active) return;
    if (!Recognition) return update('idle', errors.unsupported);
    const session = active = { draft: input.value, start: input.selectionStart, end: input.selectionEnd, base: 0, count: 0 };
    session.original = { draft: session.draft, start: session.start, end: session.end }; // what "cancel" goes back to
    const seen = () => { session.shown = input.value; session.from = input.selectionStart; session.to = input.selectionEnd; };
    seen();
    update('starting');
    session.timer = setTimeout(() => finish(session, { abort: true, error: 'timeout' }), 30_000);
    // Some browsers don't signal the end of a phrase in continuous mode. In that
    // case, also count silence from the last change to the running transcript.
    function listening(ended = false) {
      if (active !== session || session.stopping) return;
      if (!session.started) {
        session.started = true;
        // Other applications' audio could keep producing results indefinitely.
        session.limit = setTimeout(stop, maxMs);
      }
      session.ended = ended;
      clearTimeout(session.timer);
      session.timer = setTimeout(stop, quietMs);
      update('listening');
    }
    try {
      const rec = session.recognition = new Recognition();
      rec.lang = 'ko-KR';
      rec.interimResults = true;
      rec.continuous = true;
      rec.onstart = () => {
        // Permission may have been granted after the user switched rooms.
        if (active !== session) return disconnect(session);
        listening();
      };
      rec.onspeechstart = () => listening();
      rec.onspeechend = () => listening(true);
      rec.onresult = event => {
        if (active !== session) return;
        // Half-way through typing a Korean syllable, rewriting the box would break the syllable. The words wait.
        if (session.typing) { session.held = event; return; }
        const results = Array.from(event.results);
        // The user edited the draft or moved the cursor since the last words landed. What is there now is theirs:
        // it becomes the starting point, and only what is heard from here on is added, at the cursor.
        if (input.value !== session.shown || input.selectionStart !== session.from || input.selectionEnd !== session.to) {
          Object.assign(session, { draft: input.value, start: input.selectionStart, end: input.selectionEnd, base: session.count, text: '' });
        }
        session.count = results.length;
        const text = transcript(results.slice(session.base));
        if ((session.text ?? '') === text) return;
        session.text = text;
        if (text) session.heard = true;
        preview(input, session, session.text);
        seen();
        if (session.stopping) update('stopping');
        else if (session.ended) update('listening');
        else listening();
      };
      rec.onerror = event => finish(session, { abort: true, error: event.error });
      rec.onend = () => {
        if (session.held) { session.typing = false; rec.onresult(session.held); }
        finish(session, { error: session.heard ? undefined : 'no-speech' });
      };
      session.keys = {
        compositionstart: () => { session.typing = true; },
        compositionend: () => { session.typing = false; const held = session.held; session.held = null; if (held) rec.onresult(held); },
      };
      for (const [type, fn] of Object.entries(session.keys)) input.addEventListener?.(type, fn);
      rec.start();
    } catch (error) {
      finish(session, { abort: true, error: error.name === 'NotAllowedError' ? 'not-allowed' : 'failed' });
    }
  }

  return {
    get active() { return Boolean(active); },
    supported: Boolean(Recognition),
    start, stop,
    cancel: () => finish(active, { abort: true, cancel: true }),
    // Keep what is visible when the user switches rooms or hides the window.
    // The browser's own "allow the microphone?" prompt takes the focus away from the page. With pending: false a
    // request that has not started listening yet is left alone, so that the answer the user gives still counts.
    release: ({ pending = true } = {}) => { if (pending || active?.started) finish(active, { abort: true }); },
  };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { createDictation } from '../web/dictation.js';

function setup(value = '', start = value.length, end = start) {
  const input = {
    value, selectionStart: start, selectionEnd: end, readOnly: false,
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
  };
  const events = [], calls = [];
  class Recognition {
    start() { calls.push(this); }
    stop() { this.stopped = true; }
    abort() { this.aborted = true; this.onerror({ error: 'aborted' }); this.onend(); }
    result(...parts) { this.onresult({ results: parts.map(transcript => [{ transcript }]) }); }
  }
  const update = (phase, error) => events.push({ phase, error });
  // The timings are fixed here so that the tests check the rules, not whatever the app's current numbers are.
  const speech = createDictation(input, update, Recognition, { quietMs: 4000, maxMs: 45_000 });
  return { input, speech, calls, events, update };
}

test('명시적으로 시작하며 중간 인식 결과가 바뀌어도 같은 말을 중복 삽입하지 않는다', () => {
  const { input, speech, calls, events } = setup('@Claude ');
  assert.equal(calls.length, 0);
  speech.start();
  speech.start();
  assert.equal(calls.length, 1);
  const [mic] = calls;
  assert.equal(mic.lang, 'ko-KR');
  assert.ok(mic.continuous && mic.interimResults);
  assert.equal(input.readOnly, false, 'the draft stays editable while listening');
  mic.onstart();
  mic.result('오늘 일');
  mic.result('오늘 일정', '좀');
  assert.equal(input.value, '@Claude 오늘 일정 좀');
  mic.result('오늘 일정');
  assert.equal(input.value, '@Claude 오늘 일정');
  speech.stop();
  assert.ok(mic.stopped);
  assert.equal(events.at(-1).phase, 'stopping');
  mic.result('오늘 일정', '정리해 줘', '.');
  mic.onend();
  assert.equal(input.value, '@Claude 오늘 일정 정리해 줘.');
  assert.equal(input.selectionStart, input.value.length);
  assert.equal(input.readOnly, false);
  assert.equal(events.at(-1).phase, 'idle');
  assert.equal(speech.active, false);
});

test('선택 영역을 바꿔 받아쓰다가 취소하면 원래 글과 선택 범위를 돌려놓는다', () => {
  const { input, speech, calls } = setup('오늘 오전 일정', 3, 5);
  speech.start();
  calls[0].result('오후');
  assert.equal(input.value, '오늘 오후 일정');
  speech.cancel();
  assert.ok(calls[0].aborted);
  assert.equal(input.value, '오늘 오전 일정');
  assert.deepEqual([input.selectionStart, input.selectionEnd], [3, 5]);
  assert.equal(input.readOnly, false);
});

test('방을 나가면 들은 내용까지만 보존하고 이전 마이크의 늦은 결과와 오류를 무시한다', () => {
  const { input, speech, calls } = setup('안녕');
  speech.start();
  calls[0].result('클로드');
  speech.release();
  assert.equal(input.value, '안녕 클로드');
  assert.ok(calls[0].aborted);
  speech.start();
  calls[1].result('검토해 줘');
  calls[0].result('이전 음성');
  calls[0].onerror({ error: 'network' });
  calls[0].onend();
  assert.ok(speech.active);
  assert.equal(input.value, '안녕 클로드 검토해 줘');
  calls[1].onend();
  assert.equal(input.readOnly, false);
});

test('권한 대기 중 중단, 거절, 네트워크 오류, 무음 이후에도 초안을 편집하고 다시 시도할 수 있다', () => {
  const { input, speech, calls, events } = setup('기존 글');
  speech.start();
  speech.stop();
  calls[0].onstart();
  calls[0].result('무시');
  assert.equal(speech.active, false);
  for (const [error, hint] of [['not-allowed', /허용/], ['audio-capture', /마이크/], ['network', /인터넷/], [null, /목소리/]]) {
    speech.start();
    const mic = calls.at(-1);
    if (error) mic.onerror({ error });
    mic.onend();
    assert.match(events.at(-1).error, hint);
    assert.equal(input.value, '기존 글');
    assert.equal(input.readOnly, false);
  }
});

test('지원하지 않는 브라우저와 시작 예외는 한글로 알리고 편집을 막지 않는다', () => {
  const { input, update, events } = setup('초안');
  const unsupported = createDictation(input, update, null);
  unsupported.start();
  assert.match(events.at(-1).error, /지원하지/);
  const broken = createDictation(input, update, class { start() { throw new Error('failure'); } });
  broken.start();
  assert.equal(broken.active, false);
  assert.equal(input.readOnly, false);
  assert.equal(input.value, '초안');
  assert.match(events.at(-1).error, /다시/);
});

test('인식기가 끝 신호를 주지 않아도 입력창이 잠긴 채로 남지 않는다', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { input, speech, calls } = setup();
  speech.start();
  t.mock.timers.tick(30_000);
  assert.ok(calls[0].aborted);
  assert.equal(input.readOnly, false);
  speech.start();
  calls[1].result('받아쓴 글');
  t.mock.timers.tick(4000);
  assert.ok(calls[1].stopped);
  t.mock.timers.tick(3000);
  assert.ok(calls[1].aborted);
  assert.equal(input.readOnly, false);
  assert.equal(input.value, '받아쓴 글');
});

test('말을 멈추면 4초 후 듣기를 끝내고, 늦은 인식 교정으로 시간이 늘지 않는다', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { input, speech, calls } = setup();
  speech.start();
  const [mic] = calls;
  mic.onstart();
  t.mock.timers.tick(3000);
  mic.onspeechstart();
  mic.result('초안');
  t.mock.timers.tick(2500);
  mic.onspeechend();
  t.mock.timers.tick(3000);
  mic.result('초안을 봐줘');
  t.mock.timers.tick(999);
  assert.ok(!mic.stopped);
  t.mock.timers.tick(1);
  assert.ok(mic.stopped);
  mic.onend();
  assert.equal(speech.active, false);
  assert.equal(input.value, '초안을 봐줘');
  t.mock.timers.tick(60_000);
  assert.equal(calls.length, 1);
});

test('다시 말하면 기다리되 다른 앱의 목소리가 이어져도 한 번에 45초까지만 듣는다', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { speech, calls } = setup();
  speech.start();
  const [mic] = calls;
  mic.onstart();
  mic.onspeechend();
  t.mock.timers.tick(3000);
  mic.onspeechstart();
  for (let i = 1; i <= 14; i++) {
    mic.result('대화 ' + i);
    t.mock.timers.tick(3000);
    if (i < 14) assert.ok(!mic.stopped);
  }
  assert.ok(mic.stopped);
  mic.onend();
  assert.equal(speech.active, false);
});

test('아무 말이 없거나 브라우저에서 말끝 신호를 주지 않아도 자동으로 끈다', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { input, speech, calls } = setup('초안');
  speech.start();
  calls[0].onstart();
  t.mock.timers.tick(4000);
  assert.ok(calls[0].stopped);
  calls[0].onend();
  assert.equal(input.value, '초안');
  speech.start();
  calls[1].onstart();
  t.mock.timers.tick(3000);
  calls[1].result('추가');
  t.mock.timers.tick(3500);
  assert.ok(!calls[1].stopped);
  t.mock.timers.tick(500);
  assert.ok(calls[1].stopped);
  calls[1].onend();
  assert.equal(input.value, '초안 추가');
});

test('브라우저의 마이크 허용 창이 초점을 가져가도 허용을 기다리고, 듣는 중에 창을 떠나면 끈다', () => {
  const { input, speech, calls } = setup('');
  speech.start();
  speech.release({ pending: false }); // The window lost focus to the browser's own permission prompt.
  assert.equal(speech.active, true, 'the request the user is answering must survive');
  assert.equal(calls[0].aborted, undefined);
  calls[0].onstart(); // The user allowed the microphone.
  calls[0].result('안녕');
  assert.equal(input.value, '안녕');
  speech.release({ pending: false }); // Now losing focus means the user went elsewhere.
  assert.equal(speech.active, false);
  assert.ok(calls[0].aborted);
  assert.equal(input.value, '안녕');
});

test('듣는 중에 고친 글은 그대로 두고, 그 뒤에 들은 말만 커서 자리에 덧붙인다', () => {
  const { input, speech, calls, events } = setup('');
  speech.start();
  const [mic] = calls;
  mic.onstart();
  mic.result('사촌은 너무 짧아');
  assert.equal(input.value, '사촌은 너무 짧아');
  // The user fixes the misheard word while the microphone is still on.
  input.value = '4초는 너무 짧아';
  input.setSelectionRange(input.value.length, input.value.length);
  mic.result('사촌은 너무 짧아', '사람이 뜸을 들이잖아');
  assert.equal(input.value, '4초는 너무 짧아 사람이 뜸을 들이잖아', 'the fix stays, and only the new words are added');
  // Everything is deleted, and speech goes on.
  input.value = '';
  input.setSelectionRange(0, 0);
  mic.result('사촌은 너무 짧아', '사람이 뜸을 들이잖아', '다시 말할게');
  assert.equal(input.value, '다시 말할게');
  // New words go where the cursor was put.
  input.setSelectionRange(0, 0);
  mic.result('사촌은 너무 짧아', '사람이 뜸을 들이잖아', '다시 말할게', '클로드야');
  assert.equal(input.value, '클로드야 다시 말할게');
  // A fix with nothing said after it is not "nothing was heard".
  input.value = '클로드야, 다시 말할게';
  input.setSelectionRange(input.value.length, input.value.length);
  speech.stop();
  mic.onend();
  assert.equal(speech.active, false);
  assert.equal(events.at(-1).error, undefined);
  assert.equal(input.value, '클로드야, 다시 말할게');
});

test('듣는 중에 고친 뒤 취소하면 마이크를 누르기 전의 글과 커서로 돌아간다', () => {
  const { input, speech, calls } = setup('원래 글');
  speech.start();
  calls[0].onstart();
  calls[0].result('추가');
  assert.equal(input.value, '원래 글 추가');
  input.value = '원래 글 수정';
  input.setSelectionRange(input.value.length, input.value.length);
  calls[0].result('추가', '더');
  assert.equal(input.value, '원래 글 수정 더');
  speech.cancel();
  assert.equal(input.value, '원래 글');
  assert.deepEqual([input.selectionStart, input.selectionEnd], [4, 4]);
});

test('한글을 입력하는 도중에는 들은 말을 끼워 넣지 않고, 글자가 완성된 뒤에 덧붙인다', () => {
  const { input, speech, calls } = setup('');
  const handlers = {};
  input.addEventListener = (type, fn) => { handlers[type] = fn; };
  input.removeEventListener = (type) => { delete handlers[type]; };
  speech.start();
  const [mic] = calls;
  mic.onstart();
  mic.result('첫 말');
  handlers.compositionstart(); // the user starts typing a syllable
  input.value = '첫 말ㅎ';
  input.setSelectionRange(4, 4);
  mic.result('첫 말', '둘째 말');
  assert.equal(input.value, '첫 말ㅎ', 'the box is left alone while a syllable is being typed');
  input.value = '첫 말 하나';
  input.setSelectionRange(6, 6);
  handlers.compositionend();
  assert.equal(input.value, '첫 말 하나 둘째 말');
  speech.stop();
  mic.onend();
  assert.deepEqual(Object.keys(handlers), [], 'the listeners are taken off again');
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDb } from '../server/db.js';
import { addressees, createHub, parseHandoff, workspaceName } from '../server/hub.js';

const MEMBERS = [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }];

/** An AI whose every turn is played by `script(prompt, emit, session)`; `prompts` records what it was told. */
function scripted(id, name, script) {
  const prompts = [];
  const adapter = {
    id, name, kind: 'fake', prompts, sessions: [],
    capabilities: { approvals: true, questions: true, resume: true, streaming: true },
    detect: async () => ({ installed: true, version: '1', path: null, loggedIn: true, note: '' }),
    createSession(opts) {
      const session = {
        opts, approvals: new Map(), stopped: false, interrupted: null,
        async send(text) {
          prompts.push(text);
          let ended = false;
          const emit = (ev) => { if (ev.type === 'done') ended = true; opts.onEvent(ev); };
          await script(text, emit, session);
          if (!ended) opts.onEvent({ type: 'done', status: 'completed' });
        },
        respondApproval(cardId, decision) { const r = session.approvals.get(cardId); if (!r) return false; session.approvals.delete(cardId); r(decision); return true; },
        respondQuestion() { return false; },
        async interrupt() { session.interrupted?.(); },
        async stop() { session.stopped = true; session.interrupted?.(); },
      };
      adapter.sessions.push(session);
      return session;
    },
  };
  return adapter;
}
const reply = (text) => async (prompt, emit) => emit({ type: 'message', text });

function setup(adapters, { maxAutoTurns = 8 } = {}) {
  const rooms = fs.mkdtempSync(path.join(os.tmpdir(), 'moyeotalk-test-'));
  const db = openDb(':memory:');
  const hub = createHub({ db, config: { rooms, maxAutoTurns }, adapters });
  hub.setAgents(adapters.map((a) => ({ id: a.id, name: a.name, installed: true })));
  const events = [];
  hub.subscribe((type, payload) => events.push({ type, ...payload }));
  const texts = (roomId) => db.listMessages(roomId).filter((m) => m.kind === 'text').map((m) => `${m.sender}: ${m.text}`);
  const notices = (roomId) => db.listMessages(roomId).filter((m) => m.kind === 'system').map((m) => m.text);
  const idle = async () => { for (let i = 0; i < 400 && hub.busy(); i++) await new Promise((r) => setTimeout(r, 5)); assert.equal(hub.busy(), false, 'hub should go idle'); };
  return { db, hub, events, texts, notices, idle, cleanup: () => { db.close(); fs.rmSync(rooms, { recursive: true, force: true }); } };
}
const until = async (fn) => { for (let i = 0; i < 400; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); } assert.fail('condition was never met'); };

test('addressees: mentions pick members, no mention means everyone', () => {
  assert.deepEqual(addressees('@codex 이거 봐줘', MEMBERS), ['codex']);
  assert.deepEqual(addressees('@Claude야, @Codex랑 같이 해', MEMBERS), ['claude', 'codex']);
  assert.deepEqual(addressees('다들 어떻게 생각해?', MEMBERS), ['claude', 'codex']);
  assert.deepEqual(addressees('@모두 확인', MEMBERS), ['claude', 'codex']);
});

test('parseHandoff: only the last line in the exact form counts', () => {
  assert.equal(parseHandoff('검토 끝.\n@Codex 전달: 테스트를 돌려 줘', MEMBERS, 'claude'), 'codex');
  assert.equal(parseHandoff('@Codex 전달: 이건 예시야\n그리고 끝.', MEMBERS, 'claude'), null, 'not the last line');
  assert.equal(parseHandoff('@Codex 가 말한 대로 했어', MEMBERS, 'claude'), null, 'a plain mention');
  assert.equal(parseHandoff('@Claude 전달: 나에게', MEMBERS, 'claude'), null, 'cannot hand off to oneself');
  assert.equal(parseHandoff('@Gemini 전달: 없는 멤버', MEMBERS, 'claude'), null);
});

test('workspaceName: keeps Korean, drops characters Windows forbids', () => {
  assert.equal(workspaceName('가계부: 앱/만들기?', 'abcdef123'), '가계부 앱 만들기-abcdef');
  assert.equal(workspaceName('...', 'abcdef123'), '대화방-abcdef');
});

test('without a mention every AI answers in turn, and the later one sees the earlier reply', async () => {
  const claude = scripted('claude', 'Claude', reply('Claude의 답'));
  const codex = scripted('codex', 'Codex', reply('Codex의 답'));
  const t = setup([claude, codex]);
  const room = t.hub.createRoom({ name: '시험', memberIds: ['claude', 'codex'] });
  assert.ok(fs.existsSync(room.cwd), 'a default workspace folder is created');
  t.hub.postMessage(room.id, '안녕');
  await t.idle();
  assert.deepEqual(t.texts(room.id), ['user: 안녕', 'claude: Claude의 답', 'codex: Codex의 답']);
  assert.match(codex.prompts[0], /사용자: 안녕[\s\S]*Claude: Claude의 답/);
  assert.doesNotMatch(claude.prompts[0], /Codex의 답/);

  t.hub.postMessage(room.id, '@codex 너만');
  await t.idle();
  assert.equal(claude.prompts.length, 1, 'Claude was not addressed');
  assert.doesNotMatch(codex.prompts[1], /사용자: 안녕/, 'old messages are not sent twice');
  t.hub.postMessage(room.id, '@claude 이제 너');
  await t.idle();
  assert.match(claude.prompts[1], /Codex: Codex의 답[\s\S]*사용자: @codex 너만[\s\S]*사용자: @claude 이제 너/, 'Claude catches up on what it missed');
  t.cleanup();
});

test('calling an AI by name, without @, gives the turn to that AI alone', async () => {
  const claude = scripted('claude', 'Claude', reply('Claude의 답'));
  const codex = scripted('codex', 'Codex', reply('Codex의 답'));
  const t = setup([claude, codex]);
  const room = t.hub.createRoom({ name: '지목', memberIds: ['claude', 'codex'] });
  t.hub.postMessage(room.id, '클로드만 대답해 봐');
  await t.idle();
  assert.deepEqual(t.texts(room.id), ['user: 클로드만 대답해 봐', 'claude: Claude의 답']);
  assert.equal(codex.prompts.length, 0, 'Codex is not started at all, so it never shows as typing');
  assert.ok(!t.events.some((e) => e.type === 'room.status' && e.status.codex !== 'idle'), 'Codex was never queued');

  t.hub.postMessage(room.id, '코덱스 너는 왜 대답 하려다가 말아. 뭐야?');
  await t.idle();
  assert.equal(claude.prompts.length, 1, 'Claude stays out of a question put to Codex');
  assert.match(codex.prompts[0], /사용자: 클로드만 대답해 봐[\s\S]*Claude: Claude의 답[\s\S]*사용자: 코덱스 너는 왜/, 'Codex catches up on what it sat out');

  t.hub.postMessage(room.id, '클로드가 방금 한 말 다들 어떻게 생각해?');
  await t.idle();
  assert.equal(claude.prompts.length, 2, 'a name that is only the topic still goes to everyone');
  assert.equal(codex.prompts.length, 2);
  t.cleanup();
});

test('hand-offs call the named AI, and stop after the limit', async () => {
  const claude = scripted('claude', 'Claude', reply('내 차례 끝.\n@Codex 전달: 이어서 해 줘'));
  const codex = scripted('codex', 'Codex', reply('받았어.\n@Claude 전달: 다시 네 차례'));
  const t = setup([claude, codex], { maxAutoTurns: 4 });
  const room = t.hub.createRoom({ name: '핑퐁', memberIds: ['claude', 'codex'] });
  t.hub.postMessage(room.id, '@claude 시작');
  await t.idle();
  assert.equal(claude.prompts.length + codex.prompts.length, 4);
  assert.ok(t.notices(room.id).some((n) => n.includes('4번 연속')), 'the user is told why it stopped');
  t.cleanup();
});

test('[패스] leaves no message behind', async () => {
  const t = setup([scripted('claude', 'Claude', reply('답')), scripted('codex', 'Codex', reply('[패스]'))]);
  const room = t.hub.createRoom({ name: '패스', memberIds: ['claude', 'codex'] });
  t.hub.postMessage(room.id, '질문');
  await t.idle();
  assert.deepEqual(t.texts(room.id), ['user: 질문', 'claude: 답']);
  assert.ok(t.events.some((e) => e.type === 'message.delete'));
  t.cleanup();
});

test('streaming, tool activity and an approval card', async () => {
  const claude = scripted('claude', 'Claude', async (prompt, emit, session) => {
    emit({ type: 'delta', text: '파일을 ' });
    emit({ type: 'delta', text: '만들게요.' });
    emit({ type: 'message', text: '파일을 만들게요.' });
    emit({ type: 'activity', id: 'a1', kind: 'file', title: '파일 쓰기: a.txt', status: 'started' });
    const decision = await new Promise((resolve) => { session.approvals.set('card-1', resolve); emit({ type: 'approval', id: 'card-1', kind: 'file', title: '파일 쓰기: a.txt', detail: 'a.txt', canAllowSession: false }); });
    emit({ type: 'approvalResolved', id: 'card-1', decision, by: 'user' });
    emit({ type: 'activity', id: 'a1', kind: 'tool', title: '도구 결과', status: decision === 'allow' ? 'completed' : 'failed' });
    emit({ type: 'message', text: decision === 'allow' ? '만들었어요.' : '알겠어요, 안 만들게요.' });
  });
  const t = setup([claude]);
  const room = t.hub.createRoom({ name: '승인', memberIds: ['claude'] });
  t.hub.postMessage(room.id, '파일 만들어 줘');
  const card = await until(() => t.db.listMessages(room.id).find((m) => m.kind === 'approval'));
  assert.equal(card.meta.state, 'pending');
  assert.equal(t.hub.room(room.id).status.claude, 'waiting');
  assert.throws(() => t.hub.answerCard(room.id, 'card-1', 'allowSession'), /계속 허용할 수 없습니다/);
  t.hub.answerCard(room.id, 'card-1', 'allow');
  await t.idle();
  assert.throws(() => t.hub.answerCard(room.id, 'card-1', 'allow'), /이미 처리/);

  const all = t.db.listMessages(room.id);
  assert.equal(all.find((m) => m.kind === 'approval').meta.state, 'allow');
  assert.deepEqual(all.find((m) => m.kind === 'activity').meta.items.map((i) => [i.title, i.status]), [['파일 쓰기: a.txt', 'completed']]);
  assert.deepEqual(t.texts(room.id), ['user: 파일 만들어 줘', 'claude: 파일을 만들게요.', 'claude: 만들었어요.']);
  assert.equal(t.events.filter((e) => e.type === 'message.delta').map((e) => e.text).join(''), '파일을 만들게요.');
  t.cleanup();
});

test('a failed turn is reported and its messages are delivered again next time', async () => {
  let fail = true;
  const claude = scripted('claude', 'Claude', async (prompt, emit) => {
    if (fail) return emit({ type: 'done', status: 'failed', error: '연결 끊김' });
    emit({ type: 'message', text: '이제 됐어요' });
  });
  const t = setup([claude]);
  const room = t.hub.createRoom({ name: '실패', memberIds: ['claude'] });
  t.hub.postMessage(room.id, '첫 메시지');
  await t.idle();
  assert.ok(t.notices(room.id).some((n) => n.includes('연결 끊김')));
  fail = false;
  t.hub.postMessage(room.id, '다시');
  await t.idle();
  assert.match(claude.prompts[1], /사용자: 첫 메시지[\s\S]*사용자: 다시/);
  t.cleanup();
});

test('stop interrupts the running turn and clears the queue; a message sent mid-turn is not lost', async () => {
  const claude = scripted('claude', 'Claude', async (prompt, emit, session) => {
    if (!prompt.includes('오래')) return emit({ type: 'message', text: '짧은 답' });
    emit({ type: 'delta', text: '쓰는 중' });
    await new Promise((resolve) => { session.interrupted = resolve; });
    emit({ type: 'done', status: 'interrupted' });
  });
  const codex = scripted('codex', 'Codex', reply('Codex 답'));
  const t = setup([claude, codex]);
  const room = t.hub.createRoom({ name: '중지', memberIds: ['claude', 'codex'] });
  t.hub.postMessage(room.id, '오래 걸리는 일');
  await until(() => t.hub.room(room.id).status.claude === 'working');
  assert.equal(t.hub.room(room.id).status.codex, 'queued');
  assert.equal(await t.hub.stop(room.id), true);
  await t.idle();
  assert.equal(codex.prompts.length, 0, 'the queued turn was dropped');
  assert.equal(t.db.listMessages(room.id).find((m) => m.sender === 'claude').status, 'interrupted');
  assert.equal(await t.hub.stop(room.id), false, 'nothing left to stop');

  t.hub.postMessage(room.id, '@codex 이어서');
  await t.idle();
  assert.match(codex.prompts[0], /사용자: 오래 걸리는 일[\s\S]*Claude: 쓰는 중[\s\S]*사용자: @codex 이어서/);
  t.cleanup();
});

test('invite, kick and room changes', async () => {
  const claude = scripted('claude', 'Claude', reply('네'));
  const codex = scripted('codex', 'Codex', reply('넵'));
  const t = setup([claude, codex]);
  assert.throws(() => t.hub.createRoom({ name: '', memberIds: ['claude'] }), /이름/);
  assert.throws(() => t.hub.createRoom({ name: '빈 방', memberIds: [] }), /한 명 이상/);
  assert.throws(() => t.hub.createRoom({ name: '모름', memberIds: ['gemini'] }), /알 수 없는 AI/);
  const room = t.hub.createRoom({ name: '멤버', memberIds: ['claude'] });
  assert.throws(() => t.hub.invite(room.id, 'claude'), /이미/);
  t.hub.invite(room.id, 'codex');
  t.hub.postMessage(room.id, '둘 다');
  await t.idle();
  assert.equal(codex.prompts.length, 1);
  assert.match(codex.prompts[0], /\(안내\) Codex님을 초대했습니다/);

  await t.hub.kick(room.id, 'codex');
  assert.equal(codex.sessions[0].stopped, true);
  assert.deepEqual(t.hub.room(room.id).members, ['claude']);
  t.hub.postMessage(room.id, '@codex 있어?');
  await t.idle();
  assert.equal(codex.prompts.length, 1, 'a member who left is not called');

  t.hub.updateRoom(room.id, { permissionMode: 'auto' });
  t.hub.postMessage(room.id, '권한 바뀜');
  await t.idle();
  assert.equal(claude.sessions.length, 2, 'a new session picks up the new permission');
  assert.equal(claude.sessions[1].opts.permissionMode, 'auto');
  assert.equal(claude.sessions[0].stopped, true);
  assert.throws(() => t.hub.updateRoom(room.id, { cwd: 'C:\\' }), /드라이브 전체/);

  await t.hub.deleteRoom(room.id);
  assert.deepEqual(t.hub.rooms(), []);
  t.cleanup();
});

// ---- cases found in Codex's review ----

/** An AI whose turn stays open until the test lets it finish. */
function gated(id, name) {
  const gate = { release: null };
  const adapter = scripted(id, name, async (prompt, emit, session) => {
    const how = await new Promise((resolve) => { gate.release = resolve; session.interrupted = () => resolve('late'); });
    // 'late' imitates an AI that ignores the interrupt and reports a normal finish with a hand-off.
    emit({ type: 'message', text: how === 'late' ? '끝냈어요.\n@Codex 전달: 이어서' : `끝: ${how}` });
  });
  adapter.gate = gate;
  return adapter;
}

test('requests the user makes one after another are all kept', async () => {
  const claude = gated('claude', 'Claude');
  const codex = scripted('codex', 'Codex', reply('Codex 답'));
  const gemini = scripted('gemini', 'Gemini', reply('Gemini 답'));
  const t = setup([claude, codex, gemini]);
  const room = t.hub.createRoom({ name: '연속', memberIds: ['claude', 'codex', 'gemini'] });
  t.hub.postMessage(room.id, '@claude 먼저');
  await until(() => claude.gate.release);
  t.hub.postMessage(room.id, '@codex 다음');
  t.hub.postMessage(room.id, '@gemini 그다음');
  claude.gate.release('ok');
  await t.idle();
  assert.equal(codex.prompts.length, 1, 'the earlier request was not dropped');
  assert.equal(gemini.prompts.length, 1);
  t.cleanup();
});

test('a stopped turn cannot hand off, even if the AI finishes normally afterwards', async () => {
  const claude = gated('claude', 'Claude');
  const codex = scripted('codex', 'Codex', reply('Codex 답'));
  const t = setup([claude, codex]);
  const room = t.hub.createRoom({ name: '늦은 완료', memberIds: ['claude', 'codex'] });
  t.hub.postMessage(room.id, '@claude 시작');
  await until(() => claude.gate.release);
  await t.hub.stop(room.id);
  await t.idle();
  assert.equal(codex.prompts.length, 0);
  t.cleanup();
});

test('changing the permission stops the work and closes its approval card', async () => {
  const claude = scripted('claude', 'Claude', async (prompt, emit, session) => {
    const decision = await new Promise((resolve) => {
      session.approvals.set('c1', resolve);
      session.interrupted = () => resolve('deny');
      emit({ type: 'approval', id: 'c1', kind: 'file', title: '파일 쓰기', detail: '', canAllowSession: false });
    });
    emit({ type: 'message', text: decision });
  });
  const t = setup([claude]);
  const room = t.hub.createRoom({ name: '권한 변경', memberIds: ['claude'] });
  t.hub.postMessage(room.id, '써 줘');
  await until(() => t.db.listMessages(room.id).find((m) => m.kind === 'approval'));
  t.hub.updateRoom(room.id, { permissionMode: 'readonly' });
  assert.throws(() => t.hub.answerCard(room.id, 'c1', 'allow'), /이미 처리/, 'the old card can no longer be allowed');
  await t.idle();
  assert.equal(t.db.listMessages(room.id).find((m) => m.kind === 'approval').meta.state, 'expired');
  assert.ok(t.notices(room.id).some((n) => n.includes('설정이 바뀌어')));
  t.cleanup();
});

test('a room being deleted takes no new work', async () => {
  const claude = gated('claude', 'Claude');
  const t = setup([claude]);
  const room = t.hub.createRoom({ name: '삭제', memberIds: ['claude'] });
  t.hub.postMessage(room.id, '시작');
  await until(() => claude.gate.release);
  const gone = t.hub.deleteRoom(room.id);
  assert.throws(() => t.hub.postMessage(room.id, '아직 있어?'), /찾을 수 없습니다/);
  await gone;
  await t.idle();
  assert.deepEqual(t.hub.rooms(), []);
  t.cleanup();
});

test('the hand-off limit holds with three AIs', async () => {
  const names = { claude: 'Codex', codex: 'Gemini', gemini: 'Claude' };
  const make = (id, name) => scripted(id, name, reply(`넘겨요.\n@${names[id]} 전달: 다음`));
  const all = [make('claude', 'Claude'), make('codex', 'Codex'), make('gemini', 'Gemini')];
  const t = setup(all, { maxAutoTurns: 5 });
  const room = t.hub.createRoom({ name: '셋', memberIds: ['claude', 'codex', 'gemini'] });
  t.hub.postMessage(room.id, '다 같이');
  await t.idle();
  assert.equal(all.reduce((n, a) => n + a.prompts.length, 0), 5);
  t.cleanup();
});

test('an AI that stops without a word after a refusal is explained to the user', async () => {
  const codex = scripted('codex', 'Codex', async (prompt, emit, session) => {
    const decision = await new Promise((resolve) => { session.approvals.set('c1', resolve); emit({ type: 'approval', id: 'c1', kind: 'command', title: '명령 실행', detail: 'x', canAllowSession: false }); });
    emit({ type: 'approvalResolved', id: 'c1', decision, by: 'user' });
    emit({ type: 'done', status: 'interrupted' });
  });
  const t = setup([codex]);
  const room = t.hub.createRoom({ name: '거절', memberIds: ['codex'] });
  t.hub.postMessage(room.id, '실행해 줘');
  await until(() => t.db.listMessages(room.id).find((m) => m.kind === 'approval'));
  t.hub.answerCard(room.id, 'c1', 'deny');
  await t.idle();
  assert.ok(t.notices(room.id).some((n) => n.includes('거절된 작업에서 멈췄습니다')));
  t.cleanup();
});

test('each AI in each room can be given its own model and reasoning effort, applied from its next turn', async () => {
  const claude = scripted('claude', 'Claude', reply('네'));
  const ended = [];
  const rooms = fs.mkdtempSync(path.join(os.tmpdir(), 'moyeotalk-test-'));
  const db = openDb(':memory:');
  const hub = createHub({ db, config: { rooms, maxAutoTurns: 8 }, adapters: [claude], onTurnEnd: (id) => ended.push(id) });
  hub.setAgents([{ id: 'claude', name: 'Claude', installed: true }]);
  const idle = async () => { for (let i = 0; i < 400 && hub.busy(); i++) await new Promise((r) => setTimeout(r, 5)); };
  const notices = (roomId) => db.listMessages(roomId).filter((m) => m.kind === 'system').map((m) => m.text);
  try {
    const room = hub.createRoom({ name: '모델 방', memberIds: ['claude'] });
    assert.deepEqual(room.settings, { claude: { model: null, effort: null } }, 'a new room uses each AI as it is set up');
    hub.postMessage(room.id, '첫 질문');
    await idle();
    assert.equal(claude.sessions.length, 1);
    assert.equal(claude.sessions[0].opts.model, undefined);
    assert.deepEqual(ended, ['claude'], 'the end of a turn is reported, so usage can be read again');

    hub.setMemberModel(room.id, 'claude', { model: 'sonnet', effort: 'high' }, { modelName: 'Sonnet 5.6', effortName: '높음' });
    assert.deepEqual(hub.room(room.id).settings.claude, { model: 'sonnet', effort: 'high' });
    assert.match(notices(room.id).at(-1), /Claude의 설정을 바꿨습니다. 모델은 Sonnet 5.6, 추론 강도는 높음입니다/);
    assert.equal(claude.sessions.length, 1, 'nothing is restarted until the AI is next called');
    const before = notices(room.id).length;
    hub.setMemberModel(room.id, 'claude', { model: 'sonnet', effort: 'high' });
    assert.equal(notices(room.id).length, before, 'choosing the same thing again says nothing');

    hub.postMessage(room.id, '둘째 질문');
    await idle();
    assert.equal(claude.sessions.length, 2, 'a fresh session carries the new choice');
    assert.equal(claude.sessions[0].stopped, true);
    assert.deepEqual([claude.sessions[1].opts.model, claude.sessions[1].opts.effort], ['sonnet', 'high']);

    hub.setMemberModel(room.id, 'claude', { model: null, effort: null });
    assert.match(notices(room.id).at(-1), /모델은 AI 기본 설정, 추론 강도는 AI 기본 설정/);
    assert.throws(() => hub.setMemberModel(room.id, 'codex', { model: 'x' }), /멤버가 아닙니다/);
    assert.throws(() => hub.setMemberModel(room.id, 'claude', { model: 'a b; rm' }), /고를 수 없는 값/);

    // The choice survives a restart: it is stored with the room.
    const again = createHub({ db, config: { rooms, maxAutoTurns: 8 }, adapters: [claude] });
    hub.setMemberModel(room.id, 'claude', { model: 'haiku', effort: null });
    assert.deepEqual(again.room(room.id).settings.claude, { model: 'haiku', effort: null });
  } finally {
    db.close();
    fs.rmSync(rooms, { recursive: true, force: true });
  }
});

test('AIs are got ready ahead of their turn: all of them when the user starts typing, the ones waiting when a message is sent', async () => {
  const ready = { claude: 0, codex: 0, plain: 0 };
  const able = (id, name) => {
    const adapter = scripted(id, name, reply('네'));
    const make = adapter.createSession;
    adapter.createSession = (opts) => Object.assign(make(opts), { async prepare() { ready[id] += 1; } });
    return adapter;
  };
  // An AI that cannot be prepared is simply left alone.
  const t = setup([able('claude', 'Claude'), able('codex', 'Codex'), scripted('plain', 'Plain', reply('네'))]);
  try {
    const room = t.hub.createRoom({ name: '준비', memberIds: ['claude', 'codex', 'plain'] });
    t.hub.warm(room.id);
    await until(() => ready.claude === 1 && ready.codex === 1);
    t.hub.warm('no-such-room'); // typing in a room that is gone is not an error

    ready.claude = ready.codex = 0;
    t.hub.postMessage(room.id, '안녕');
    await t.idle();
    assert.equal(ready.claude, 0, 'the AI whose turn it is needs no head start');
    assert.equal(ready.codex, 1, 'the AI waiting its turn is got ready while the first one answers');
    assert.deepEqual(t.texts(room.id), ['user: 안녕', 'claude: 네', 'codex: 네', 'plain: 네']);
  } finally { t.cleanup(); }
});

test('a failed head start changes nothing: the turn runs as usual', async () => {
  const adapter = scripted('claude', 'Claude', reply('네'));
  const make = adapter.createSession;
  adapter.createSession = (opts) => Object.assign(make(opts), { prepare() { throw new Error('준비 실패'); } });
  const t = setup([adapter]);
  try {
    const room = t.hub.createRoom({ name: '준비 실패', memberIds: ['claude'] });
    t.hub.warm(room.id);
    t.hub.postMessage(room.id, '안녕');
    await t.idle();
    assert.deepEqual(t.texts(room.id), ['user: 안녕', 'claude: 네']);
  } finally { t.cleanup(); }
});

/** Like `scripted`, but its sessions can be prepared, and stopping one takes until `release()` is called. */
function careful(id, name, script) {
  const adapter = scripted(id, name, script);
  const make = adapter.createSession;
  adapter.gates = [];
  adapter.createSession = (opts) => {
    const session = make(opts);
    const stop = session.stop;
    session.prepared = 0;
    session.prepare = async () => { session.prepared += 1; };
    session.stop = async () => { await stop(); if (adapter.slowStop) await new Promise((resolve) => adapter.gates.push(resolve)); };
    return session;
  };
  adapter.release = () => adapter.gates.splice(0).forEach((open) => open());
  return adapter;
}

test('stop pressed while a changed model is still taking over: the waiting message is not sent', async () => {
  const claude = careful('claude', 'Claude', reply('네'));
  const t = setup([claude]);
  try {
    const room = t.hub.createRoom({ name: '교체 중 멈춤', memberIds: ['claude'] });
    t.hub.postMessage(room.id, '하나');
    await t.idle();
    claude.slowStop = true;
    t.hub.setMemberModel(room.id, 'claude', { model: 'm2', effort: null });
    t.hub.postMessage(room.id, '둘');
    await until(() => claude.gates.length === 1); // the old session is still letting go
    await t.hub.stop(room.id);
    claude.release();
    await t.idle();
    assert.equal(claude.prompts.length, 1, 'only the first message ever reached the AI');
  } finally { t.cleanup(); }
});

test('changing the model of the AI that is answering does not cut its answer off', async () => {
  let finish;
  const claude = careful('claude', 'Claude', async (prompt, emit) => { await new Promise((resolve) => { finish = resolve; }); emit({ type: 'message', text: '긴 답' }); });
  const t = setup([claude]);
  try {
    const room = t.hub.createRoom({ name: '답하는 중 변경', memberIds: ['claude'] });
    t.hub.postMessage(room.id, '하나');
    await until(() => finish);
    t.hub.setMemberModel(room.id, 'claude', { model: 'm2', effort: null });
    t.hub.postMessage(room.id, '둘');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(claude.sessions.length, 1, 'no new session is made while the old one is talking');
    assert.equal(claude.sessions[0].stopped, false);
    const first = finish; finish = null;
    first();
    await until(() => finish); // the second turn, in the new session
    finish();
    await t.idle();
    assert.deepEqual(t.texts(room.id), ['user: 하나', 'user: 둘', 'claude: 긴 답', 'claude: 긴 답']);
    assert.equal(claude.sessions[1].opts.model, 'm2');
  } finally { t.cleanup(); }
});

test('settings changed twice in a row: the newest session waits until the oldest has let go', async () => {
  const claude = careful('claude', 'Claude', reply('네'));
  const t = setup([claude]);
  try {
    const room = t.hub.createRoom({ name: '연달아 변경', memberIds: ['claude'] });
    t.hub.postMessage(room.id, '하나');
    await t.idle();
    claude.slowStop = true;
    t.hub.setMemberModel(room.id, 'claude', { model: 'm2', effort: null });
    t.hub.warm(room.id); // the m2 session waits for the first one to stop
    await until(() => claude.gates.length === 1);
    claude.slowStop = false;
    t.hub.setMemberModel(room.id, 'claude', { model: 'm3', effort: null });
    t.hub.warm(room.id); // the m3 session must wait for the first one too
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(claude.sessions.at(-1).opts.model, 'm3');
    assert.equal(claude.sessions.at(-1).prepared, 0, 'not started while the first session is still going');
    claude.release();
    await until(() => claude.sessions.at(-1).prepared === 1);
  } finally { t.cleanup(); }
});

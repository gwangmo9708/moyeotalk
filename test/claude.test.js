import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClaudeAdapter, describeTool, detectClaude, toModelList, toUsage } from '../server/adapters/claude.js';
import { isAdapterEvent } from '../server/adapters/contract.js';

/**
 * A stand-in for the SDK's query(): `play(options, text)` is an async generator of SDK messages.
 * It records the options it was called with and whether interrupt() was used.
 */
function fakeSdk(play) {
  const seen = { calls: [], interrupted: 0 };
  const query = ({ prompt, options }) => {
    seen.calls.push(options);
    let stop;
    const stopped = new Promise((resolve) => { stop = resolve; });
    const stream = (async function* () {
      const first = await prompt[Symbol.asyncIterator]().next();
      yield { type: 'system', subtype: 'init', session_id: 'session-1' };
      yield* play(options, first.value.message.content, stopped);
    })();
    stream.interrupt = async () => { seen.interrupted += 1; stop(); };
    return stream;
  };
  return { query, seen };
}
const say = (text) => ({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text }] } });
const ok = { type: 'result', subtype: 'success', is_error: false };

function open(play, opts = {}) {
  const { query, seen } = fakeSdk(play);
  const events = [];
  const session = createClaudeAdapter({ query }).createSession({ roomId: 'r', cwd: 'C:\\work', permissionMode: 'ask', instructions: '규칙', onEvent: (ev) => events.push(ev), ...opts });
  return { session, events, seen, types: () => events.map((e) => e.type) };
}

test('a plain reply: session id, streamed text, the finished message, done', async () => {
  const t = open(async function* (options, text) {
    yield { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '안녕' } } };
    yield say(`안녕: ${text}`);
    yield ok;
  });
  await t.session.send('질문');
  assert.deepEqual(t.types(), ['session', 'delta', 'message', 'done']);
  assert.equal(t.events[0].resumeId, 'session-1');
  assert.equal(t.events[2].text, '안녕: 질문');
  assert.equal(t.events[3].status, 'completed');
  assert.ok(t.events.every(isAdapterEvent), 'every event follows the adapter contract');
  const options = t.seen.calls[0];
  assert.equal(options.permissionMode, 'default');
  assert.deepEqual(options.settingSources, ['project']);
  assert.equal(options.systemPrompt.append, '규칙');
  assert.deepEqual(options.disallowedTools, []);

  await t.session.send('두 번째');
  assert.equal(t.seen.calls[1].resume, 'session-1', 'the next turn continues the same Claude session');
});

test('a tool that needs approval waits for the user, then runs with their answer', async () => {
  let verdict;
  const t = open(async function* (options) {
    yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'npm test' } }] } };
    verdict = await options.canUseTool('Bash', { command: 'npm test' }, { signal: new AbortController().signal, suggestions: [{ type: 'addRules', destination: 'localSettings' }] });
    yield { type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', is_error: false }] } };
    yield say('테스트 통과');
    yield ok;
  });
  const turn = t.session.send('테스트 돌려 줘');
  while (!t.events.some((e) => e.type === 'approval')) await new Promise((r) => setTimeout(r, 2));
  const card = t.events.find((e) => e.type === 'approval');
  assert.deepEqual([card.kind, card.title, card.detail, card.canAllowSession], ['command', '명령 실행', 'npm test', true]);
  assert.equal(t.session.respondApproval('wrong-id', 'allow'), false);
  assert.equal(t.session.respondApproval(card.id, 'allowSession'), true);
  assert.equal(t.session.respondApproval(card.id, 'allow'), false, 'a card is answered once');
  await turn;
  assert.equal(verdict.behavior, 'allow');
  assert.deepEqual(verdict.updatedPermissions, [{ type: 'addRules', destination: 'session' }], '"this session" never becomes a saved rule');
  assert.deepEqual(t.events.filter((e) => e.type === 'activity').map((e) => e.status), ['started', 'completed']);
  assert.deepEqual(t.events.find((e) => e.type === 'approvalResolved'), { type: 'approvalResolved', id: card.id, decision: 'allowSession', by: 'user' });
  assert.ok(t.events.every(isAdapterEvent));
});

test('a read-only room takes the changing tools away and refuses them without asking', async () => {
  let verdict;
  const t = open(async function* (options) {
    verdict = await options.canUseTool('Write', { file_path: 'C:\\work\\a.txt', content: 'x' }, { signal: new AbortController().signal });
    yield say('읽기 전용이라 못 썼어요');
    yield ok;
  }, { permissionMode: 'readonly' });
  await t.session.send('써 줘');
  assert.ok(['Write', 'Edit', 'Bash', 'PowerShell'].every((tool) => t.seen.calls[0].disallowedTools.includes(tool)));
  assert.equal(verdict.behavior, 'deny');
  assert.equal(t.events.some((e) => e.type === 'approval'), false);
  assert.equal(t.events.find((e) => e.type === 'approvalResolved').by, 'auto');
});

test("Claude's question becomes a question card and gets the user's answer", async () => {
  let verdict;
  const input = { questions: [{ question: '어느 쪽으로 할까요?', options: [{ label: 'A안', description: '빠름' }, { label: 'B안' }], multiSelect: false }] };
  const t = open(async function* (options) {
    verdict = await options.canUseTool('AskUserQuestion', input, { signal: new AbortController().signal });
    yield ok;
  });
  const turn = t.session.send('골라야 해');
  while (!t.events.some((e) => e.type === 'question')) await new Promise((r) => setTimeout(r, 2));
  const card = t.events.find((e) => e.type === 'question');
  assert.ok(isAdapterEvent(card));
  assert.equal(card.questions[0].options[0].label, 'A안');
  assert.equal(t.session.respondQuestion(card.id, { '어느 쪽으로 할까요?': ['B안'] }), true);
  await turn;
  assert.deepEqual(verdict.updatedInput.answers, { '어느 쪽으로 할까요?': 'B안' });
});

test('stop interrupts at once and the cut-off text is not presented as a finished reply', async () => {
  const t = open(async function* (options, text, stopped) {
    yield { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '쓰는 중' } } };
    await stopped;
    yield say('쓰는 중');
    yield { type: 'result', subtype: 'error_during_execution', is_error: true };
  });
  const turn = t.session.send('긴 글');
  while (!t.events.some((e) => e.type === 'delta')) await new Promise((r) => setTimeout(r, 2));
  await t.session.interrupt();
  await turn;
  assert.equal(t.seen.interrupted, 1);
  assert.deepEqual(t.types(), ['session', 'delta', 'done']);
  assert.equal(t.events.at(-1).status, 'interrupted');
  await t.session.interrupt(); // nothing running: must not throw
});

test('a crash in the SDK ends the turn as failed, with the reason', async () => {
  const t = open(async function* () { throw new Error('연결이 끊겼습니다'); });
  await t.session.send('안녕');
  assert.deepEqual(t.events.at(-1), { type: 'done', status: 'failed', error: '연결이 끊겼습니다' });
});

test('describeTool puts tool calls in the user\'s words', () => {
  assert.deepEqual(describeTool('Bash', { command: 'dir' }), { kind: 'command', title: '명령 실행', detail: 'dir' });
  assert.equal(describeTool('Write', { file_path: 'C:\\work\\메모.md', content: '# 메모' }).title, '파일 쓰기: 메모.md');
  assert.match(describeTool('Edit', { file_path: 'C:\\work\\a.js', old_string: 'a', new_string: 'b' }).detail, /- a\n\+ b/);
  assert.equal(describeTool('SomethingNew', { x: 1 }).title, '도구 사용: SomethingNew');
});

test('detection asks Claude Code whether someone is signed in, and keeps only the yes or no', { skip: process.platform !== 'win32' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'moyeotalk-claude-'));
  const bin = path.join(home, '.local', 'bin');
  const env = { PATH: '' };
  const answers = (status) => async (file, args) => {
    if (args[0] === '--version') return { stdout: '9.9.9 (Claude Code)\n' };
    if (status instanceof Error) throw status;
    return { stdout: status };
  };
  try {
    assert.deepEqual(await detectClaude(env, { home, exec: answers('{}') }), { installed: false, version: null, path: null, loggedIn: null, note: 'Claude Code가 설치되어 있지 않습니다.' });

    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'claude.exe'), '');
    const signedIn = await detectClaude(env, { home, exec: answers(JSON.stringify({ loggedIn: true, email: 'someone@example.com' })) });
    assert.deepEqual(signedIn, { installed: true, version: '9.9.9', path: path.join(bin, 'claude.exe'), loggedIn: true, note: '' }, 'no account detail leaves the adapter');

    const failing = Object.assign(new Error('exit 1'), { stdout: JSON.stringify({ loggedIn: false }) });
    const signedOut = await detectClaude(env, { home, exec: answers(failing) });
    assert.equal(signedOut.loggedIn, false, 'a signed-out answer is read even when the command exits with an error');
    assert.match(signedOut.note, /로그인이 필요/);

    const old = await detectClaude(env, { home, exec: answers(new Error('unknown command auth')) });
    assert.equal(old.loggedIn, null, 'an old Claude Code that cannot answer leaves it unknown');
    assert.equal((await detectClaude({ PATH: '', ANTHROPIC_API_KEY: 'x' }, { home, exec: answers(failing) })).loggedIn, true, 'an API key needs no sign-in');

    // An npm shim whose package was removed is not an installation.
    fs.rmSync(path.join(bin, 'claude.exe'));
    const npm = path.join(home, 'npm');
    fs.mkdirSync(npm);
    fs.writeFileSync(path.join(npm, 'claude.cmd'), '');
    assert.equal((await detectClaude({ PATH: npm }, { home, exec: answers('{}') })).installed, false, 'a leftover shim');
    const pkg = path.join(npm, 'node_modules', '@anthropic-ai', 'claude-code');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'cli.js'), '');
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version: '1.2.3' }));
    const shim = await detectClaude({ PATH: npm }, { home, exec: answers('{}') });
    assert.equal(shim.installed, true);
    assert.equal(shim.version, '1.2.3');
    assert.equal(shim.path, path.join(npm, 'claude.cmd'), 'an old script package is reached through its shim');

    // Newer npm packages ship a program instead of cli.js; that program is what gets asked and launched.
    fs.rmSync(path.join(pkg, 'cli.js'));
    assert.equal((await detectClaude({ PATH: npm }, { home, exec: answers('{}') })).installed, false, 'a package with nothing to run');
    fs.mkdirSync(path.join(pkg, 'bin'));
    fs.writeFileSync(path.join(pkg, 'bin', 'claude.exe'), '');
    const native = await detectClaude({ PATH: npm }, { home, exec: answers(JSON.stringify({ loggedIn: false })) });
    assert.deepEqual([native.installed, native.version, native.path, native.loggedIn], [true, '1.2.3', path.join(pkg, 'bin', 'claude.exe'), false]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('the room\'s model and effort go to Claude Code; unset leaves its own setting alone', async () => {
  const plain = open(async function* () { yield say('네'); yield ok; });
  await plain.session.send('안녕');
  assert.deepEqual([plain.seen.calls[0].model, plain.seen.calls[0].effort], [undefined, undefined]);
  const chosen = open(async function* () { yield say('네'); yield ok; }, { model: 'sonnet', effort: 'low', resumeId: 'old-session' });
  await chosen.session.send('안녕');
  assert.deepEqual([chosen.seen.calls[0].model, chosen.seen.calls[0].effort, chosen.seen.calls[0].resume], ['sonnet', 'low', 'old-session'], 'the conversation is resumed with the new choice');
});

test('model list: Claude Code\'s own list in the shared shape, without its "default" row', () => {
  const { models } = toModelList([
    { value: 'default', resolvedModel: 'claude-opus-5-6', displayName: 'Default (recommended)', description: 'Opus', supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
    { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6', description: 'For complex work', supportsEffort: true, supportedEffortLevels: ['low', 'high'] },
    { value: 'claude-opus-5-6', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6 (pinned)', description: '' , supportsEffort: true, supportedEffortLevels: ['low'] },
    { value: 'claude-haiku-4-5', displayName: 'Haiku 4.5', description: 'Fastest' },
  ]);
  assert.deepEqual(models.map((m) => [m.id, m.name, m.isDefault, m.efforts.map((e) => e.id)]), [
    ['opus', 'Opus 5.6', true, ['low', 'high']],
    ['claude-opus-5-6', 'Opus 5.6 (pinned)', false, ['low']],
    ['claude-haiku-4-5', 'Haiku 4.5', false, []],
  ]);
  assert.deepEqual(toModelList(undefined), { models: [] });
});

test('usage: plan windows become "how much is used and when it resets"; no account detail is kept', async () => {
  const answer = {
    subscription_type: 'max', rate_limits_available: true,
    session: { total_cost_usd: 1 },
    rate_limits: {
      five_hour: { utilization: 2, utilization_precise: 1.7, resets_at: '2026-12-28T04:50:00+00:00' },
      seven_day: { utilization: 8, resets_at: null },
      seven_day_opus: null,
      model_scoped: [{ display_name: 'Fable', utilization: 12, utilization_precise: 11.1, resets_at: '2026-12-29T08:00:00+00:00' }],
      extra_usage: { is_enabled: false },
    },
  };
  assert.deepEqual(toUsage(answer), { available: true, plan: 'max', windows: [
    { id: 'five_hour', label: '5시간 한도', usedPercent: 1.7, resetsAt: Date.parse('2026-12-28T04:50:00Z') },
    { id: 'seven_day', label: '주간 한도', usedPercent: 8, resetsAt: null },
    { id: 'model:Fable', label: '주간 한도 (Fable)', usedPercent: 11.1, resetsAt: Date.parse('2026-12-29T08:00:00Z') },
  ] });
  const apiKey = toUsage({ subscription_type: null, rate_limits_available: false, rate_limits: null });
  assert.equal(apiKey.available, false);
  assert.match(apiKey.reason, /API 키/);

  // Asking opens Claude Code without sending a message, and closes it afterwards.
  let closed = 0;
  const sent = [];
  const query = ({ prompt }) => {
    (async () => { for await (const m of prompt) sent.push(m); })();
    return { supportedModels: async () => [{ value: 'opus', displayName: 'Opus' }], usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => answer, close() { closed += 1; } };
  };
  const adapter = createClaudeAdapter({ query });
  assert.deepEqual((await adapter.listModels()).models.map((m) => m.id), ['opus']);
  assert.equal((await adapter.readUsage()).windows.length, 3);
  assert.equal(closed, 2);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(sent, [], 'nothing is said to the model');
  const old = createClaudeAdapter({ query: () => ({ close() {} }) });
  assert.match((await old.readUsage()).reason, /사용량을 알려 주지 않습니다/);
  const broken = createClaudeAdapter({ query: () => ({ usage: async () => { throw new Error('not signed in'); }, close() {} }) });
  assert.deepEqual(await broken.readUsage(), { available: false, reason: '사용량을 확인하지 못했습니다.', plan: null, windows: [] });
});

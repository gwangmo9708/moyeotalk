import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.js';
import { openDb } from '../server/db.js';
import { createHub, UserError } from '../server/hub.js';

const TOKEN = 'a'.repeat(48);
const echo = {
  id: 'echo', name: 'Echo', kind: 'fake', capabilities: { approvals: false, questions: false, resume: false, streaming: false },
  detect: async () => ({ installed: true, version: '1', path: null, loggedIn: true, note: '' }),
  createSession: ({ onEvent }) => ({
    async send(text) { onEvent({ type: 'message', text: `들었어요: ${text.length}자` }); onEvent({ type: 'done', status: 'completed' }); },
    respondApproval: () => false, respondQuestion: () => false, interrupt: async () => {}, stop: async () => {},
  }),
};

async function start({ agents = [{ id: 'echo', name: 'Echo', installed: true }], browse, openLogin, usage, avatars } = {}) {
  const rooms = fs.mkdtempSync(path.join(os.tmpdir(), 'moyeotalk-app-'));
  const db = openDb(':memory:');
  const hub = createHub({ db, config: { rooms, maxAutoTurns: 8 }, adapters: [echo] });
  hub.setAgents(agents);
  const app = createApp({ hub, config: { dataDir: rooms, maxAutoTurns: 8 }, token: TOKEN, rescan: async () => hub.agents(), choose: async () => null, browse, openLogin, usage, avatars });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  /** One HTTP request with full control over the headers (fetch cannot set Host). */
  const call = (method, url, { headers = {}, body, auth = true } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { ...(auth ? { Authorization: `Bearer ${TOKEN}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(data); } catch { /* not JSON */ } resolve({ status: res.statusCode, headers: res.headers, text: data, json }); });
    });
    req.on('error', reject);
    req.end(typeof body === 'string' ? body : body ? JSON.stringify(body) : undefined);
  });
  return { hub, port, call, stop: async () => { await app.close(); db.close(); fs.rmSync(rooms, { recursive: true, force: true }); } };
}

test('only the launch token opens the door', async () => {
  const s = await start();
  assert.equal((await s.call('GET', '/api/ping', { auth: false })).json.app, 'moyeotalk');
  assert.equal((await s.call('GET', '/api/state', { auth: false })).status, 401);
  assert.equal((await s.call('GET', '/api/state', { auth: false, headers: { Authorization: `Bearer ${'b'.repeat(48)}` } })).status, 401);
  assert.equal((await s.call('GET', '/api/state', { auth: false, headers: { Cookie: `moyeotalk=${TOKEN}` } })).status, 401, 'a cookie is not accepted');
  assert.equal((await s.call('GET', `/api/events?t=${'b'.repeat(48)}`, { auth: false })).status, 401);
  assert.equal((await s.call('POST', '/api/rooms', { auth: false, body: { name: 'x', memberIds: ['echo'] } })).status, 401);
  const page = await s.call('GET', `/?t=${TOKEN}`, { auth: false });
  assert.equal(page.status, 200, 'the page itself is public; it holds no data');
  assert.equal(page.headers['set-cookie'], undefined);
  const state = await s.call('GET', '/api/state');
  assert.equal(state.status, 200);
  assert.deepEqual(state.json.rooms, []);
  await s.stop();
});

test('테마는 앱 전체에 저장하고 시작 화면에는 유효한 실행 주소로만 전달한다', async t => {
  const s = await start();
  t.after(s.stop);
  const state = async () => (await s.call('GET', '/api/state')).json;
  const change = (theme, auth = true) => s.call('PATCH', '/api/theme', { body: { theme }, auth });
  assert.equal((await state()).theme, 'system');
  assert.equal((await change('dark', false)).status, 401);
  const events = [];
  s.hub.subscribe((type, data) => { if (type === 'theme') events.push(data.theme); });
  for (const theme of ['dark', 'light', 'system']) {
    assert.deepEqual((await change(theme)).json, { theme });
    assert.equal((await state()).theme, theme);
    const page = await s.call('GET', '/?t=' + TOKEN, { auth: false });
    assert.ok(page.text.includes('data-theme="' + theme + '"'));
    assert.match((await s.call('GET', '/', { auth: false })).text, /data-theme="system"/);
    for (const invalid of [null, 'dusk', ['dark'], '" onload="alert(1)']) {
      assert.equal((await change(invalid)).status, 400);
    }
    assert.equal((await state()).theme, theme);
  }
  assert.deepEqual(events, ['dark', 'light', 'system']);
});

test('other sites cannot reach it, even with the cookie', async () => {
  const s = await start();
  assert.equal((await s.call('GET', '/api/state', { headers: { Host: 'evil.example' } })).status, 403, 'DNS rebinding');
  assert.equal((await s.call('POST', '/api/rooms', { headers: { Origin: 'http://evil.example' }, body: { name: 'x', memberIds: ['echo'] } })).status, 403, 'cross-site request');
  assert.equal((await s.call('POST', '/api/rooms', { headers: { Origin: `http://127.0.0.1:${s.port}` }, body: { name: '우리 방', memberIds: ['echo'] } })).status, 200);
  await s.stop();
});

test('files outside the web folder are not served', async () => {
  const s = await start();
  assert.equal((await s.call('GET', '/')).status, 200);
  assert.match((await s.call('GET', '/app.js')).headers['content-type'], /javascript/);
  for (const url of ['/..%2f..%2fpackage.json', '/%2e%2e/package.json', '/..%5cserver%5cindex.js', '/nope.js']) {
    assert.equal((await s.call('GET', url)).status, 404, url);
  }
  await s.stop();
});

test('rooms, messages and friendly errors over the API', async () => {
  const s = await start();
  assert.equal((await s.call('POST', '/api/rooms', { body: '{not json' })).status, 400);
  const empty = await s.call('POST', '/api/rooms', { body: { name: '', memberIds: ['echo'] } });
  assert.equal(empty.status, 400);
  assert.match(empty.json.error, /이름/);
  assert.equal((await s.call('POST', '/api/rooms/no-such-room/messages', { body: { text: 'hi' } })).status, 400);
  assert.equal((await s.call('POST', '/api/rooms', { body: { name: 'x'.repeat(2_000_000), memberIds: ['echo'] } })).status, 413);

  const { room } = (await s.call('POST', '/api/rooms', { body: { name: '시험', memberIds: ['echo'] } })).json;
  // "The user is typing" is only a head start for the AIs: it never fails, not even for a room that is gone.
  assert.equal((await s.call('POST', `/api/rooms/${room.id}/warm`)).status, 200);
  assert.equal((await s.call('POST', '/api/rooms/no-such-room/warm')).status, 200);
  assert.equal((await s.call('POST', `/api/rooms/${room.id}/messages`, { body: { text: '안녕' } })).status, 200);
  for (let i = 0; i < 200 && s.hub.busy(); i++) await new Promise((r) => setTimeout(r, 5));
  const { messages } = (await s.call('GET', `/api/rooms/${room.id}/messages`)).json;
  assert.deepEqual(messages.filter((m) => m.kind === 'text').map((m) => m.sender), ['user', 'echo']);
  assert.equal((await s.call('PATCH', `/api/rooms/${room.id}`, { body: { permissionMode: 'everything' } })).status, 400);
  assert.equal((await s.call('DELETE', `/api/rooms/${room.id}`)).status, 200);
  assert.deepEqual((await s.call('GET', '/api/state')).json.rooms, []);
  await s.stop();
});

test('setup help: the page names an AI, the server decides which address or sign-in window to open', async () => {
  const opened = [];
  const signIns = [];
  const guide = (step, canOpen) => ({ step, install: { url: `https://example.com/${step}`, label: '설치 페이지 열기', steps: [] }, login: { steps: [], canOpen } });
  const s = await start({
    agents: [
      { id: 'missing', name: 'Missing', installed: false, setup: guide('install', true) },
      { id: 'signedout', name: 'SignedOut', installed: true, setup: guide('login', true) },
      { id: 'manual', name: 'Manual', installed: true, setup: guide('login', false) },
      { id: 'plain', name: 'Plain', installed: true },
    ],
    browse: (url) => opened.push(url),
    openLogin: async (agent) => { signIns.push(agent.id); },
  });
  assert.equal((await s.call('POST', '/api/agents/missing/install-page', { auth: false })).status, 401);
  assert.equal((await s.call('POST', '/api/agents/missing/install-page', { body: { url: 'https://evil.example/' } })).status, 200);
  assert.deepEqual(opened, ['https://example.com/install'], 'an address sent by the page is ignored');
  assert.equal((await s.call('POST', '/api/agents/nobody/install-page')).status, 404);
  assert.equal((await s.call('POST', '/api/agents/plain/install-page')).status, 404, 'an AI without a guide has nothing to open');

  assert.equal((await s.call('POST', '/api/agents/signedout/login')).status, 200);
  assert.deepEqual(signIns, ['signedout']);
  const notYet = await s.call('POST', '/api/agents/missing/login');
  assert.equal(notYet.status, 400, 'nothing to sign in to before it is installed');
  assert.match(notYet.json.error, /로그인 창/);
  assert.equal((await s.call('POST', '/api/agents/manual/login')).status, 400);
  assert.deepEqual(signIns, ['signedout']);
  await s.stop();
});

test('setup help that fails says why, in words the person can act on', async () => {
  const guide = { step: 'login', install: { url: 'https://example.com/install', label: '', steps: [] }, login: { steps: [], canOpen: true } };
  const s = await start({
    agents: [{ id: 'broken', name: 'Broken', installed: true, setup: guide }],
    browse: async () => { throw new Error('spawn rundll32.exe ENOENT'); },
    openLogin: async () => { throw new Error('로그인 프로그램을 찾지 못했습니다.', { cause: new Error('ENOENT') }); },
  });
  const page = await s.call('POST', '/api/agents/broken/install-page');
  assert.equal(page.status, 400);
  assert.match(page.json.error, /브라우저를 열지 못했습니다.*https:\/\/example\.com\/install/);
  const login = await s.call('POST', '/api/agents/broken/login');
  assert.equal(login.status, 400);
  assert.equal(login.json.error, '로그인 프로그램을 찾지 못했습니다.');
  await s.stop();
});

test('models and usage: only what the AI itself offers can be chosen', async () => {
  const list = { models: [
    { id: 'big', name: 'Big 2', description: '', isDefault: true, efforts: [{ id: 'low', description: '' }, { id: 'high', description: '' }], defaultEffort: 'low' },
    { id: 'small', name: 'Small 2', description: '', isDefault: false, efforts: [], defaultEffort: null },
  ] };
  const reading = { echo: { available: true, plan: 'pro', windows: [{ id: 'five_hour', label: '5시간 한도', usedPercent: 40, resetsAt: 1_800_000_000_000 }], checkedAt: 1 } };
  let forced = 0;
  let fail = false;
  const s = await start({ usage: {
    snapshot: () => reading,
    refresh: async (id, opts) => { if (opts?.force) forced += 1; return reading; },
    models: async (id) => (fail ? { models: [], reason: '읽지 못함' } : list),
  } });
  assert.deepEqual((await s.call('GET', '/api/agents/echo/models')).json, list);
  assert.equal((await s.call('GET', '/api/agents/nobody/models')).status, 404);
  assert.deepEqual((await s.call('GET', '/api/usage')).json.usage, reading);
  assert.deepEqual((await s.call('POST', '/api/usage/refresh')).json.usage, reading);
  assert.equal(forced, 1, 'asking by hand reads again even if the last reading is recent');
  assert.equal((await s.call('GET', '/api/usage', { auth: false })).status, 401);

  const { room } = (await s.call('POST', '/api/rooms', { body: { name: '모델', memberIds: ['echo'] } })).json;
  const set = (body) => s.call('PATCH', `/api/rooms/${room.id}/members/echo`, { body });
  const ok = await set({ model: 'big', effort: 'high' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.room.settings.echo, { model: 'big', effort: 'high' });
  const { messages } = (await s.call('GET', `/api/rooms/${room.id}/messages`)).json;
  assert.match(messages.at(-1).text, /모델은 Big 2, 추론 강도는 높음/, 'the room is told in names, not ids');

  assert.match((await set({ model: 'huge' })).json.error, /고를 수 없는 모델/);
  assert.match((await set({ model: 'small', effort: 'high' })).json.error, /고를 수 없는 추론 강도/, 'an effort the model does not offer');
  assert.equal((await set({ effort: 'high' })).status, 200, 'effort alone goes with the usual model');
  assert.match((await set({ effort: 'max' })).json.error, /추론 강도/);
  assert.deepEqual((await set({})).json.room.settings.echo, { model: null, effort: null }, 'empty means back to the AI\'s own setting');
  assert.equal((await s.call('PATCH', `/api/rooms/${room.id}/members/ghost`, { body: {} })).status, 400);

  fail = true;
  assert.match((await set({ model: 'big' })).json.error, /모델 목록을 불러오지 못해/);
  assert.equal((await set({})).status, 200, 'going back to the default needs no list');
  await s.stop();
});

test('profile pictures: one per AI, kept by the store, and every open window hears of a change', async () => {
  const kept = {};
  const avatars = {
    all: () => ({ ...kept }),
    save: (id, image) => { if (!image.startsWith('data:image/png;base64,')) throw new UserError('PNG, JPG, WebP 그림만 쓸 수 있습니다.'); kept[id] = image; },
    remove: (id) => { delete kept[id]; },
  };
  const s = await start({ avatars });
  const heard = [];
  s.hub.subscribe(() => {}); // the hub's own events are not what carries this
  const events = await fetch(`http://127.0.0.1:${s.port}/api/events?t=${TOKEN}`);
  const reader = events.body.getReader();
  const listen = (async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; heard.push(Buffer.from(value).toString()); } })();

  const picture = 'data:image/png;base64,iVBORw0KGgo=';
  assert.deepEqual((await s.call('GET', '/api/state')).json.avatars, {});
  const saved = await s.call('PUT', '/api/agents/echo/avatar', { body: { image: picture } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.avatars, { echo: picture });
  assert.deepEqual((await s.call('GET', '/api/state')).json.avatars, { echo: picture });
  for (let i = 0; i < 100 && !heard.join('').includes('event: avatars'); i++) await new Promise((r) => setTimeout(r, 5));
  assert.match(heard.join(''), /event: avatars/);

  const refused = await s.call('PUT', '/api/agents/echo/avatar', { body: { image: 'data:image/svg+xml;base64,PHN2Zz4=' } });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /그림만/);
  assert.equal((await s.call('PUT', '/api/agents/nobody/avatar', { body: { image: picture } })).status, 400, 'an AI the program does not know gets no picture');
  assert.equal((await s.call('PUT', '/api/agents/echo/avatar', { body: {} })).status, 400);
  assert.equal((await s.call('PUT', '/api/agents/echo/avatar', { auth: false, body: { image: picture } })).status, 401);

  assert.deepEqual((await s.call('DELETE', '/api/agents/echo/avatar')).json.avatars, {});
  await reader.cancel();
  await listen;
  await s.stop();
});

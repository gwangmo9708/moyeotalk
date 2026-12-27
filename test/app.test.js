import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.js';
import { openDb } from '../server/db.js';
import { createHub } from '../server/hub.js';

const TOKEN = 'a'.repeat(48);
const echo = {
  id: 'echo', name: 'Echo', kind: 'fake', capabilities: { approvals: false, questions: false, resume: false, streaming: false },
  detect: async () => ({ installed: true, version: '1', path: null, loggedIn: true, note: '' }),
  createSession: ({ onEvent }) => ({
    async send(text) { onEvent({ type: 'message', text: `들었어요: ${text.length}자` }); onEvent({ type: 'done', status: 'completed' }); },
    respondApproval: () => false, respondQuestion: () => false, interrupt: async () => {}, stop: async () => {},
  }),
};

async function start() {
  const rooms = fs.mkdtempSync(path.join(os.tmpdir(), 'moyeotalk-app-'));
  const db = openDb(':memory:');
  const hub = createHub({ db, config: { rooms, maxAutoTurns: 8 }, adapters: [echo] });
  hub.setAgents([{ id: 'echo', name: 'Echo', installed: true }]);
  const app = createApp({ hub, config: { dataDir: rooms, maxAutoTurns: 8 }, token: TOKEN, rescan: async () => hub.agents(), choose: async () => null });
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
  assert.equal((await s.call('POST', `/api/rooms/${room.id}/messages`, { body: { text: '안녕' } })).status, 200);
  for (let i = 0; i < 200 && s.hub.busy(); i++) await new Promise((r) => setTimeout(r, 5));
  const { messages } = (await s.call('GET', `/api/rooms/${room.id}/messages`)).json;
  assert.deepEqual(messages.filter((m) => m.kind === 'text').map((m) => m.sender), ['user', 'echo']);
  assert.equal((await s.call('PATCH', `/api/rooms/${room.id}`, { body: { permissionMode: 'everything' } })).status, 400);
  assert.equal((await s.call('DELETE', `/api/rooms/${room.id}`)).status, 200);
  assert.deepEqual((await s.call('GET', '/api/state')).json.rooms, []);
  await s.stop();
});

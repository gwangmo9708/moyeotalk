import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';
import { openDb } from '../server/db.js';
import { createHub } from '../server/hub.js';

test('방 순서 저장, 다른 창에 알림, 대화·추가·삭제 후 유지, 최근순 복원', async t => {
  const db = openDb(':memory:');
  const config = { maxAutoTurns: 8 };
  const adapter = { id: 'demo', name: 'Demo', installed: true };
  const makeHub = () => createHub({ db, config, adapters: [adapter] });
  const hub = makeHub();
  hub.setAgents([adapter]);
  const add = name => hub.createRoom({ name, cwd: process.cwd(), memberIds: [adapter.id] }).id;
  const a = add('A'), b = add('B'), c = add('C');
  const events = [];
  hub.subscribe((type, payload) => { if (type === 'room.order') events.push(payload); });
  const token = 'a'.repeat(48);
  const app = createApp({ hub, config, token });
  t.after(async () => { await app.close(); db.close(); });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const api = 'http://127.0.0.1:' + app.server.address().port + '/api/';
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const state = async () => (await fetch(api + 'state', { headers })).json();
  const save = (ids, auth = true) => fetch(api + 'room-order', {
    method: 'PATCH', headers: auth ? headers : {}, body: JSON.stringify({ ids }),
  });
  const order = async () => (await state()).rooms.map(room => room.id);
  assert.equal((await state()).manualRoomOrder, false);
  assert.deepEqual(await order(), [c, b, a]);
  assert.equal((await save([a, b, c], false)).status, 401);
  for (const ids of [[a, b], [a, a, c], [a, b, 'missing'], undefined, false]) {
    assert.equal((await save(ids)).status, 400);
  }
  assert.deepEqual(events, []);
  assert.equal((await save([b, a, c])).status, 200);
  assert.deepEqual(events, [{ ids: [b, a, c], manual: true }]);
  assert.equal((await state()).manualRoomOrder, true);
  hub.updateRoom(a, { name: 'A+' }); // Adds a notice, making A the most recent room.
  assert.deepEqual(await order(), [b, a, c]);
  assert.deepEqual(makeHub().rooms().map(r => r.id), [b, a, c]);
  const d = add('D');
  assert.deepEqual(await order(), [d, b, a, c]);
  await hub.deleteRoom(b);
  assert.equal((await save([b, a, c])).status, 400);
  assert.deepEqual(await order(), [d, a, c]);
  hub.updateRoom(c, { name: 'C+' });
  assert.deepEqual(await order(), [d, a, c]);
  assert.deepEqual(await (await save(null)).json(), { manual: false, ids: [c, d, a] });
  assert.deepEqual(await order(), [c, d, a]);
});

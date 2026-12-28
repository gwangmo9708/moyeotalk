import test from 'node:test';
import assert from 'node:assert/strict';
import { createUsageService } from '../server/usage.js';

const usage = (usedPercent=10) => ({available:true,plan:'demo',
  windows:[{id:'primary',label:'5시간 한도',usedPercent,resetsAt:5000000}]});
const models = () => ({models:[{id:'a',name:'A',description:'',isDefault:true,
  efforts:[{id:'high',description:'깊게'}],defaultEffort:'high'}]});
const agent = (extra={}) => ({id:'demo',capabilities:{models:true,usage:true},
  readUsage:async()=>usage(),listModels:async()=>models(),...extra});

test('사용량 갱신은 한 AI마다 합치고, 60초와 강제 갱신을 구분한다', async ()=>{
  const pending = Promise.withResolvers(), changes = [];
  let clock = 0, hits = 0, percent = 10;
  const a = agent({async readUsage(){ hits++; await pending.promise; return usage(percent); }});
  const service = createUsageService({adapters:[a],now:()=>clock,onChange:s=>changes.push(s)});
  assert.deepEqual(service.snapshot(),{});
  const jobs = [service.refresh(),service.refresh('demo',{force:true}),service.refresh('demo')];
  await Promise.resolve();
  assert.equal(hits,1);
  pending.resolve();
  const [first] = await Promise.all(jobs);
  assert.deepEqual(first.demo,{...usage(),checkedAt:0});
  first.demo.windows.length = 0;
  changes[0].demo.windows.length = 0;
  clock = 59999;
  assert.equal((await service.refresh()).demo.windows.length,1);
  assert.equal(hits,1);
  clock++;
  await service.refresh();
  assert.equal(hits,2);
  assert.equal(changes.length,1);
  assert.equal(service.snapshot().demo.checkedAt,60000);
  percent = 33;
  await service.refresh('demo',{force:true});
  assert.equal(changes.length,2);
  assert.equal(changes.at(-1).demo.windows[0].usedPercent,33);
});

test('준비되지 않은 AI와 미지원 AI는 실행하지 않고, 준비되면 즉시 확인한다', async ()=>{
  let calls = 0, ready = false;
  const a = agent({readUsage(){calls++;return usage();},listModels(){calls++;return models();}});
  const s = createUsageService({adapters:[a,{...a,id:'cli',capabilities:{models:false,usage:false}}],
    ready:id=>id==='cli'||ready});
  const snap = await s.refresh();
  for (const id of ['demo','cli','unknown']) {
    assert.equal((await s.models(id)).models.length,0);
    if (id!=='unknown') assert.equal(snap[id].available,false);
  }
  assert.equal(calls,0);
  ready = true;
  assert.equal((await s.refresh('demo')).demo.available,true);
  assert.deepEqual(await s.models('demo'),models());
  assert.equal(calls,2);
});

test('모델 조회는 합쳐서 10분간 재사용하며 실패한 목록은 다시 요청한다',async()=>{
  let time = 0, calls = 0;
  const a = agent({listModels(){if (++calls===2) throw Error('unavailable');return models();}});
  const s = createUsageService({adapters:[a],now:()=>time});
  const [result] = await Promise.all([s.models('demo'),s.models('demo')]);
  result.models[0].efforts.length = 0;
  time = 599999;
  assert.deepEqual(await s.models('demo'),models());
  assert.equal(calls,1);
  time++;
  const failure = await s.models('demo');
  assert.deepEqual(failure.models,[]);
  assert.match(failure.reason,/[가-힣]/);
  assert.deepEqual(await s.models('demo'),models());
  assert.equal(calls,3);
});

test('한 AI의 오류가 다른 조회를 막지 않으며 계정 정보와 원본 오류를 노출하지 않는다',async()=>{
  const logs = [];
  const a = agent({readUsage(){ throw Error('secret'); }});
  const b = agent({id:'b',readUsage(){const u=usage(150); u.accountId='secret';u.windows[0].email='secret';return u;}});
  const s = createUsageService({adapters:[a,b],log:x=>logs.push(x)});
  const snap = await s.refresh();
  assert.equal(snap.demo.available,false);
  assert.match(snap.demo.reason,/[가-힣]/);
  assert.equal(snap.b.windows[0].usedPercent,100);
  assert.ok(!JSON.stringify({snap,logs}).includes('secret'));
});

test('로그아웃 전에 시작한 조회가 늦게 도착해도 새 계정의 값을 덮지 않는다',async()=>{
  const wait = Promise.withResolvers();
  let ready = true, calls = 0;
  const a = agent({readUsage:()=>++calls===1?wait.promise:usage(25)});
  const s = createUsageService({adapters:[a],ready:()=>ready});
  const old = s.refresh();
  await Promise.resolve();
  ready = false;
  assert.equal((await s.refresh()).demo.available,false);
  ready = true;
  await s.refresh();
  wait.resolve(usage(75));
  await old;
  assert.equal(s.snapshot().demo.windows[0].usedPercent,25);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { isAdapterEvent, assertAdapterEvent } from '../server/adapters/contract.js';
import fake from '../server/adapters/fake.js';
import codex, { createCodexAdapter } from '../server/adapters/codex.js';
import { createCliAdapter } from '../server/adapters/cli.js';
import adapters from '../server/adapters/index.js';

function setup(adapter, mode='ask', extra={}) {
  const events = [];
  const bus = new EventEmitter();
  bus.on('error',()=>{}); // Error events are also valid nonfatal diagnostics.
  const session = adapter.createSession({
    roomId:'test', cwd:process.cwd(), permissionMode:mode, ...extra,
    onEvent(ev) { events.push(assertAdapterEvent(ev)); bus.emit(ev.type, ev); },
  });
  const wait = type => new Promise(resolve => bus.once(type, resolve));
  return { session, events, wait };
}

test('계약과 레지스트리 검증', () => {
  assert.ok(adapters.includes(codex));
  assert.equal(new Set(adapters.map(a=>a.id)).size, adapters.length);
  for (const a of [...adapters, fake]) {
    assert.equal(typeof a.detect, 'function');
    assert.equal(typeof a.createSession, 'function');
    for (const key of ['approvals','questions','resume','streaming','models','usage'])
      assert.equal(typeof a.capabilities[key], 'boolean');
    if (a.capabilities.models) assert.equal(typeof a.listModels,'function');
    if (a.capabilities.usage) assert.equal(typeof a.readUsage,'function');
  }
  for (const invalid of [null, {}, {type:'activity'}, {type:'message',text:1},
    {type:'question',id:'x',questions:[{id:'y',text:'?',options:[{}]}]},
    {type:'approvalResolved',id:'x',decision:'ok',by:'user'}, {type:'done',status:'ok'}]) {
    assert.equal(isAdapterEvent(invalid), false);
    assert.throws(()=>assertAdapterEvent(invalid), TypeError);
  }
});

test('데모 모델과 사용량, 방마다 다른 모델과 강도 표시', async ()=>{
  const {models} = await fake.listModels();
  assert.equal(models.length,2);
  assert.equal(models[0].efforts.length,0);
  const picked = {model:models[1].id,effort:models[1].efforts[0].id};
  const usage = await fake.readUsage();
  assert.ok(usage.available && usage.windows.every(w=>w.resetsAt>Date.now()));
  for (const options of [picked,{}]) {
    const {session,events} = setup(fake,'ask',options);
    await session.send('[모여톡 "테스트" 대화방]\n사용자: @fake /model\n');
    assert.ok(events.at(-2).text.includes(options.model || 'AI 기본 설정'));
    assert.ok(events.at(-2).text.includes(options.effort || 'AI 기본 설정'));
    await session.stop();
  }
});

test('fake 승인, 질문, 재개, 인계 및 중복 응답 거절', {timeout:4000}, async () => {
  const {session,events,wait} = setup(fake, 'ask', {resumeId:'abc'});
  const approval = wait('approval');
  let job = session.send('/approve');
  const {id} = await approval;
  assert.equal(session.respondApproval(id,'allow'),true);
  assert.equal(session.respondApproval(id,'deny'),false);
  await job;
  const question = wait('question');
  job = session.send('/question');
  const q = await question;
  assert.equal(session.respondQuestion(q.id,{}),false);
  assert.equal(session.respondQuestion(q.id,{[q.questions[0].id]:['예']}),true);
  await job;
  await session.send('/handoff Codex 검토 부탁');
  assert.equal(events[0].resumeId,'abc');
  assert.equal(events.filter(e=>e.type==='done').length,3);
  assert.match(events.at(-2).text, /@Codex 전달: 검토 부탁$/);
  await session.stop();
});

test('fake readonly와 auto 처리, 대기 중 취소, 중단 후 재사용', async () => {
  for (const [mode,decision] of [['readonly','deny'],['auto','allow']]) {
    const {session,events} = setup(fake, mode);
    await session.send('/approve');
    assert.equal(events.find(e=>e.type==='approvalResolved').decision,decision);
    assert.ok(!events.some(e=>e.type==='approval'));
    const job = session.send('/delay 5000 테스트');
    await session.interrupt();
    await job;
    assert.equal(events.at(-1).status,'interrupted');
    await session.send('안녕');
    assert.equal(events.at(-1).status,'completed');
    await session.stop();
  }
});

test('방에서 온 데모 명령을 인식하고 중단 후 이전 카드를 거부한다', {timeout:3000}, async () => {
  const {session,wait,events} = setup(fake);
  const card = wait('approval');
  const job = session.send('[모여톡 "테스트" 대화방 · 참여자: 사용자, 데모 AI]\n\n사용자: @fake /approve\n\n(데모 AI님 차례입니다.)');
  const {id} = await card;
  await session.interrupt();
  await job;
  assert.equal(session.respondApproval(id,'allow'),false);
  assert.equal(events.at(-2).by,'agent');
  assert.equal(events.at(-1).status,'interrupted');
  await session.stop();
});

test('단발 CLI는 셸 특수문자를 그대로 전달하고 실패도 done으로 끝난다', async () => {
  const adapter = createCliAdapter({id:'echo', name:'Echo', executable:process.execPath,
    args: text => ['-e', 'process.stdout.write(process.argv[1])', '--', text]});
  const {session,events} = setup(adapter,'auto');
  const text = '한글 & | " \\ $()\n둘째 줄';
  await session.send(text);
  assert.equal(events.at(-2).text, text);
  assert.equal(events.at(-1).status,'completed');
  assert.equal(adapter.capabilities.approvals,false);
  await session.stop();
  await session.send('x');
  assert.equal(events.at(-1).status,'failed');
});

test('단발 CLI 오류와 중단은 각각 한 번만 종료된다', async () => {
  const adapter = createCliAdapter({id:'test',name:'Test',executable:process.execPath,
    args:text=>['-e',text]});
  const {session,events} = setup(adapter);
  await session.send('process.exit(1)');
  const running = session.send('setInterval(()=>{},1000)');
  await session.interrupt();
  await running;
  await session.stop();
  assert.deepEqual(events.map(e=>e.status),['failed','interrupted']);
});

test('단발 CLI는 6만 자와 방 지침을 인수 노출 없이 표준입력으로 보낸다', {timeout:5000}, async () => {
  const adapter = createCliAdapter({id:'stdin',name:'Test',executable:process.execPath,
    args:['-e','if (process.argv.length!==1) process.exit(2); process.stdin.pipe(process.stdout)']});
  const {session,events} = setup(adapter,'ask',{instructions:'방 규칙'});
  const text = '가나다 😀'.repeat(10000);
  await session.send(text);
  assert.equal(events.at(-1).status,'completed');
  assert.equal(events[0].text,'방 규칙\n\n'+text);
  await session.stop();
});

test('단발 CLI 이벤트 처리기가 실패해도 send 종료와 재사용을 보장한다', {timeout:4000}, async () => {
  const adapter = createCliAdapter({id:'echo',name:'Test',executable:process.execPath,
    args:()=>['-e','console.log("ok")']});
  let fail = true;
  const events = [];
  const session = adapter.createSession({cwd:process.cwd(),onEvent(ev) {
    if (fail) throw Error('consumer failed');
    events.push(ev);
  }});
  await session.send('1');
  fail = false;
  await session.send('2');
  await session.stop();
  assert.equal(events.at(-1).status,'completed');
});

test('단발 CLI 제한 시간 초과는 사용자 중단과 구분한다', {timeout:6000}, async () => {
  const adapter = createCliAdapter({id:'timeout',name:'Test',executable:process.execPath,
    args:['-e','setInterval(()=>{},1000)'],timeout:120});
  const {session,events} = setup(adapter);
  await session.send('test');
  await session.stop();
  assert.equal(events.length,1);
  assert.equal(events[0].status,'failed');
  assert.match(events[0].error,/시간/);
});

// Exercise the real NDJSON parser and request correlation without a model or credentials.
function mockServer(onPacket) {
  const child = Object.assign(new EventEmitter(), {
    stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(),
    kill(){ this.emit('exit',0); this.emit('close',0); },
  });
  const write = data => child.stdout.write(JSON.stringify(data)+'\n');
  child.stdin.setEncoding('utf8').on('data',line=>{
    const msg = JSON.parse(line);
    queueMicrotask(()=>onPacket(msg,write,child));
  });
  return child;
}

function protocol(handler, mode='ask', extra={}, runtime={}) {
  const sent = [];
  const child = mockServer((msg,write,child)=>{
    sent.push(msg);
    const reply = result => write({id:msg.id,result});
    if (msg.method==='initialize') reply({});
    else if (msg.method==='config/read') reply({config:{},origins:{}});
    else if (msg.method==='thread/start' || msg.method==='thread/resume') reply({thread:{id:'thread'}});
    else if (msg.method==='turn/start') reply({turn:{id:'turn'}});
    else if (msg.method==='turn/interrupt') reply({});
    handler(msg,write,child);
  });
  const adapter = createCodexAdapter({executable:'mock', spawn:()=>child,...runtime});
  return {...setup(adapter,mode,extra), sent,adapter,child};
}
const context = {threadId:'thread',turnId:'turn'};
const finish = (write,status='completed') => write({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status}}});

function warming({failFirst=false,idleMs,opts={},hold,config={}}={}) {
  const sent = [], children = [], launches = [];
  const adapter = createCodexAdapter({executable:'mock',idleMs,spawn:(_exe,args)=>{
    launches.push(args);
    if (failFirst==='spawn' && launches.length===1) throw Error('spawn failed');
    const first = !children.length;
    const child = mockServer(async (msg,write,proc)=>{
      sent.push(msg);
      const reply = result=>write({id:msg.id,result});
      if (msg.method==='initialize') reply({});
      if (msg.method==='config/read') reply(config);
      if (msg.method==='thread/start'||msg.method==='thread/resume') {
        if (hold) await hold.promise;
        if (first && failFirst==='close') return proc.emit('close',1);
        if (first && failFirst==='rpc') return write({id:msg.id,error:{message:'prepare failed'}});
        reply({thread:{id:'thread'}});
      }
      if (msg.method==='turn/start') { reply({turn:{id:'turn'}});finish(write); }
    });
    children.push(child);
    return child;
  }});
  return {...setup(adapter,'ask',opts),sent,children,launches};
}

test('Codex 준비와 전송은 연결 하나를 공유하고 실제 전송 시에만 스레드 ID를 전달한다', {timeout:3000},async()=>{
  for (const simultaneous of [false,true]) {
    const {session,sent,children,events}=warming();
    const preparing=Promise.all([session.prepare(),session.prepare()]);
    if (!simultaneous) {
      await preparing;
      await session.prepare();
      assert.equal(sent.filter(m=>m.method==='turn/start').length,0);
      assert.deepEqual(events,[]);
    }
    await Promise.all([preparing,session.send('only once'),session.prepare()]);
    assert.equal(children.length,1);
    assert.equal(sent.filter(m=>m.method==='thread/start').length,1);
    assert.equal(sent.filter(m=>m.method==='turn/start').length,1);
    assert.deepEqual(events,[{type:'session',resumeId:'thread'},{type:'done',status:'completed'}]);
    await session.stop();
  }
});

test('Codex 준비 실패와 도중 연결 종료는 조용히 정리하고 전송에서 다시 연결한다', {timeout:3000},async()=>{
  for (const failFirst of ['close','rpc','spawn']) {
    const {session,events,children,sent,launches}=warming({failFirst});
    const ready=session.prepare();
    if (failFirst==='rpc') { await ready;assert.deepEqual(events,[]); }
    await Promise.all([ready,session.send('retry')]);
    assert.equal(launches.length,2);
    if (failFirst!=='spawn') assert.ok(children[0].stdin.destroyed);
    assert.equal(sent.filter(m=>m.method==='turn/start').length,1);
    assert.deepEqual(events.map(e=>e.type),['session','done']);
    assert.equal(events.at(-1).status,'completed');
    await session.stop();
  }
});

test('Codex 준비를 기다리는 전송을 취소하면 입력을 보내지 않고 다음 전송을 받는다', {timeout:3000},async()=>{
  const hold=Promise.withResolvers();
  const {session,sent,events,children}=warming({hold});
  const ready=session.prepare();
  const sending=session.send('cancelled');
  await sleep(10);
  assert.equal(sent.at(-1).method,'thread/start');
  await session.interrupt();
  hold.resolve();
  await Promise.all([sending,ready]);
  assert.deepEqual(events,[{type:'done',status:'interrupted'}]);
  assert.ok(children[0].stdin.destroyed);
  await Promise.all([session.send('next'),session.prepare()]);
  assert.equal(children.length,2);
  assert.deepEqual(sent.filter(m=>m.method==='turn/start').map(m=>m.params.input[0].text),['next']);
  assert.equal(events.at(-1).status,'completed');
  await session.stop();
});

test('Codex 준비만 한 프로세스도 유휴 종료하며 빈 스레드와 실제 대화를 구별한다', {timeout:3000},async()=>{
  const {session,sent,children,events}=warming({idleMs:30});
  await session.prepare();
  await sleep(80);
  assert.ok(children[0].stdin.destroyed);
  assert.deepEqual(events,[]);
  await session.send('first');
  await sleep(80);
  assert.ok(children[1].stdin.destroyed);
  await session.prepare();
  await session.send('second');
  assert.deepEqual(sent.filter(m=>m.method.startsWith('thread/')).map(m=>m.method),['thread/start','thread/start','thread/resume']);
  assert.equal(sent.at(-1).params.threadId,'thread');
  await session.stop();
});

test('Codex 준비 도중 stop하면 전송 없이 닫고 다시 준비하지 않는다', {timeout:3000},async()=>{
  const hold=Promise.withResolvers();
  const {session,events,children}=warming({hold});
  const ready=session.prepare();
  await sleep(10);
  await session.stop();
  hold.resolve();
  await ready;
  await session.prepare();
  assert.equal(children.length,1);
  assert.ok(children[0].stdin.destroyed);
  assert.deepEqual(events,[]);
});

test('Codex 방 전용 설정은 개인 MCP만 끄고 프로젝트·관리 설정·권한 정책은 유지한다',async()=>{
  const layer=type=>({name:{type}});
  const config={config:{mcp_servers:{personal:{},shared:{},managed:{},other:{}}},origins:{
    'mcp_servers.personal.command':layer('user'),'mcp_servers.shared.url':layer('project'),
    'mcp_servers.managed.command':layer('system'),'mcp_servers.other.command':layer('user'),
    'mcp_servers.other.enabled':layer('enterpriseManaged'),
  }};
  const {session,sent,launches}=warming({config,opts:{resumeId:'thread',model:'fast'}});
  await session.prepare();
  const resume=sent.find(m=>m.method==='thread/resume').params;
  assert.equal(resume.model,'fast');
  assert.equal(resume.sandbox,'read-only');
  assert.deepEqual(Object.keys(resume.config).filter(k=>k.startsWith('mcp_servers.')),['mcp_servers.personal.enabled']);
  assert.equal(resume.config['mcp_servers.personal.enabled'],false);
  assert.ok(launches[0].includes('hooks') && launches[0].includes('plugins'));
  await session.stop();
});

test('Codex 모델·강도는 시작과 재개에 적용하고 기본 설정 필드는 생략한다',async()=>{
  for (const options of [{},{model:'custom',effort:'high'},{resumeId:'thread',model:'new',effort:'low'},
    {resumeId:'thread',effort:'medium'},{resumeId:'thread'}]) {
    const {session,sent,events} = protocol((m,write)=>{
      if (m.method==='turn/start') finish(write);
    },'ask',options);
    await session.send('test');
    await session.stop();
    const thread = sent.find(m=>m.method.startsWith('thread/'));
    const turn = sent.find(m=>m.method==='turn/start');
    assert.equal(thread.method,options.resumeId?'thread/resume':'thread/start');
    assert.equal(thread.params.threadId,options.resumeId);
    assert.equal(thread.params.model,options.model);
    assert.equal(turn.params.threadId,'thread');
    assert.equal(turn.params.model,options.model);
    assert.equal(turn.params.effort,options.effort);
    assert.equal(events[0].resumeId,'thread');
    assert.equal(events.at(-1).status,'completed');
  }
});

test('Codex 모델 목록은 페이지를 끝까지 조회하고 숨김과 중복을 제외한다',async()=>{
  const first = {id:'internal',model:'public',displayName:'Model',description:'first',isDefault:true,
    supportedReasoningEfforts:[{reasoningEffort:'high',description:'deep'}],defaultReasoningEffort:'high'};
  const {adapter,sent,child} = protocol((m,write)=>{
    if (m.method==='model/list') write({id:m.id,result:m.params.cursor
      ? {data:[first,{id:'other'}],nextCursor:null}
      : {data:[first,{model:'hidden',hidden:true}],nextCursor:'page2'}});
  });
  const {models} = await adapter.listModels();
  assert.deepEqual(models.map(m=>m.id),['public','other']);
  assert.deepEqual(models[0],{id:'public',name:'Model',description:'first',isDefault:true,
    efforts:[{id:'high',description:'deep'}],defaultEffort:'high'});
  assert.equal(models[1].defaultEffort,null);
  assert.deepEqual(sent.map(m=>m.method),['initialize','initialized','model/list','model/list']);
  assert.equal(sent[2].params.includeHidden,false);
  assert.equal(sent[3].params.cursor,'page2');
  assert.ok(child.stdin.destroyed);
});

test('Codex 사용량은 한도별 창, 주간 단일 창, 추가 한도, 초기화 초 단위를 처리한다',async()=>{
  const weekly = {usedPercent:110,windowDurationMins:10080,resetsAt:1820000000};
  const main = {limitId:'codex',planType:'plus',primary:weekly,secondary:null};
  const extra = {limitName:'Extra',primary:{usedPercent:20.5,windowDurationMins:300,resetsAt:null},
    secondary:{usedPercent:null,windowDurationMins:60}};
  for (const multi of [true,false]) {
    const {adapter,sent} = protocol((m,write)=>{
      if (m.method==='account/rateLimits/read') write({id:m.id,result:{
        accountId:'secret',rateLimits:main,rateLimitsByLimitId:multi?{codex:main,extra}:null}});
    });
    const usage = await adapter.readUsage();
    assert.equal(usage.available,true);
    assert.equal(usage.plan,'plus');
    assert.equal(usage.windows.length,multi?2:1);
    assert.deepEqual(usage.windows[0],{id:'primary',label:'주간 한도',usedPercent:100,resetsAt:1820000000000});
    if (multi) assert.deepEqual(usage.windows[1],{id:'extra:primary',label:'5시간 한도 (Extra)',usedPercent:20.5,resetsAt:null});
    assert.ok(!JSON.stringify(usage).includes('secret'));
    assert.equal(sent.length,3);
  }
});

test('Codex 빈 한도, 인증 오류, 응답 지연은 원문을 노출하지 않고 실패를 반환한다',async()=>{
  for (const reply of [{result:{rateLimits:{primary:null}}},{error:{message:'Not logged in: secret'}},
    {error:{message:'API key: secret'}},null]) {
    const {adapter,child} = protocol((m,write)=>{
      if (m.method==='account/rateLimits/read' && reply) write({id:m.id,...reply});
    },'ask',{},{lookupTimeout:50});
    const result = await adapter.readUsage();
    assert.equal(result.available,false);
    assert.deepEqual(result.windows,[]);
    assert.match(result.reason,/[가-힣]/);
    assert.doesNotMatch(result.reason,/secret/);
    assert.ok(child.stdout.destroyed);
  }
});

test('Codex 잡음과 깨진 알림은 건너뛰고 정상 응답을 계속 읽는다', {timeout:3000}, async () => {
  const {session,events} = protocol((msg,write,child)=>{
    if (msg.method!=='turn/start') return;
    child.stdout.write('diagnostic non-JSON\nnull\n');
    write({method:'item/started',params:{}});
    write({method:'turn/completed',params:{turn:{}}});
    write({method:'item/agentMessage/delta',params:{delta:42}});
    write({method:'item/completed',params:{...context,item:{id:'m',type:'agentMessage',text:'정상'}}});
    finish(write);
  });
  await session.send('test');
  await session.stop();
  assert.equal(events.at(-1).status,'completed');
  assert.equal(events.at(-2).text,'정상');
  assert.equal(events.filter(e=>e.type==='error' && !e.fatal).length,1);
  assert.ok(!JSON.stringify(events).includes('non-JSON'));
});

test('Codex 무응답 경고는 턴을 종료하지 않고 승인 대기 시간은 제외한다', {timeout:4000}, async () => {
  const {session,wait,events} = protocol((msg,write)=>{
    if (msg.method==='turn/start') write({method:'item/fileChange/requestApproval',id:4,params:{...context,itemId:'file'}});
    if (msg.method==='turn/interrupt') finish(write,'interrupted');
  },'ask',{}, {idleMs:30});
  const waiting = wait('approval');
  const job = session.send('test');
  const card = await waiting;
  await sleep(80);
  assert.ok(!events.some(e=>e.type==='error'));
  session.respondApproval(card.id,'deny');
  await sleep(100);
  assert.equal(events.filter(e=>e.type==='error' && !e.fatal).length,1);
  assert.ok(!events.some(e=>e.type==='done'));
  await session.interrupt();
  await job;
  await session.stop();
  assert.equal(events.at(-1).status,'interrupted');
});

test('Codex 재개, 스트리밍, 승인과 질문의 원래 RPC id 반환', {timeout:4000}, async () => {
  const {session,events,wait,sent} = protocol((msg,write)=>{
    if (msg.method==='turn/start') {
      write({method:'item/agentMessage/delta',params:{...context,itemId:'m',delta:'안녕'}});
      write({id:1,method:'item/commandExecution/requestApproval',params:{...context,itemId:'c',command:'echo hello'}});
    } else if (msg.result?.decision) {
      write({id:'q',method:'item/tool/requestUserInput',params:{...context,questions:[{id:'name',question:'이름?',options:null}]}});
    } else if (msg.result?.answers) {
      write({method:'item/completed',params:{...context,item:{id:'m',type:'agentMessage',text:'안녕'}}});
      finish(write);
    }
  },'ask',{resumeId:'thread',instructions:'방 규칙'});
  const approval = wait('approval');
  const job = session.send('인사');
  const a = await approval;
  const q = wait('question');
  assert.equal(session.respondApproval(a.id,'allowSession'),true);
  assert.equal(session.respondQuestion((await q).id,{name:'모여톡'}),true);
  await job;
  assert.deepEqual(sent.slice(0,5).map(x=>x.method),['initialize','initialized','config/read','thread/resume','turn/start']);
  assert.equal(sent[3].params.threadId,'thread');
  assert.equal(sent[3].params.sandbox,'read-only');
  assert.equal(sent[3].params.approvalPolicy,'on-request');
  assert.equal(sent[5].id,1);
  assert.equal(sent[5].result.decision,'acceptForSession');
  assert.deepEqual(sent[6],{id:'q',result:{answers:{name:{answers:['모여톡']}}}});
  assert.deepEqual(events.map(e=>e.type),['session','delta','approval','approvalResolved','question','message','done']);
  await session.stop();
});

test('Codex ask는 읽기 전용 샌드박스를 사용하고 승인 카드에 스크립트 전체를 표시한다', {timeout:4000}, async () => {
  const ps = '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command ';
  const wire = JSON.stringify('C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe') + ' -Command ';
  const script = 'Get-Content -LiteralPath "D:\\team\\notes.txt"\nWrite-Output "\\\\server\\share"';
  const cases = [
    [wire + JSON.stringify(script), '', script],
    [ps + "'Get-Content C:\\work\\a.txt'", '파일 확인\n요청', '파일 확인 요청\n\nGet-Content C:\\work\\a.txt'],
    [ps + "'Set-Content '\\''a b.txt'\\'' hello'", '', "Set-Content 'a b.txt' hello"],
    ['pwsh -NoProfile -Command "Write-Output \\"hello\\""', '', 'Write-Output "hello"'],
    ['powershell.exe -Command Get-Date', '', 'Get-Date'],
    ['git status --short', '', 'git status --short'],
    ['"D:\\custom\\powershell.exe" -Command test', '', '"D:\\custom\\powershell.exe" -Command test'],
    [ps + "'Get-Date' ; Write-Output more", '', "'Get-Date' ; Write-Output more"],
  ];
  for (const [command,reason,expected] of cases) {
    const {session,wait,sent} = protocol((msg,write)=>{
      if (msg.method==='turn/start') write({id:5,method:'item/commandExecution/requestApproval',
        params:{...context,command,reason,cwd:process.cwd()}});
      else if (msg.id===5) finish(write);
    });
    const approval = wait('approval');
    const job = session.send('test');
    const card = await approval;
    session.respondApproval(card.id,'deny');
    await job;
    await session.stop();
    assert.equal(card.title,'명령 실행');
    assert.equal(card.detail,expected);
    const thread = sent.find(m=>m.method==='thread/start');
    assert.equal(thread.params.sandbox,'read-only');
    assert.equal(thread.params.approvalPolicy,'on-request');
  }
});

test('명령 표시를 정리해도 다른 작업 경로와 추가 권한은 남긴다', {timeout:4000}, async () => {
  const {session,wait} = protocol((msg,write)=>{
    if (msg.method==='turn/start') {
      write({method:'item/started',params:{...context,item:{type:'commandExecution',id:'c',
        command:"pwsh -Command 'Get-Date'",cwd:'D:/another-room'}}});
      write({id:8,method:'item/commandExecution/requestApproval',params:{...context,itemId:'c',
        additionalPermissions:{network:{enabled:true}}}});
    } else if (msg.id===8) finish(write);
  });
  const approval = wait('approval');
  const job = session.send('test');
  const card = await approval;
  session.respondApproval(card.id,'deny');
  await job;
  await session.stop();
  assert.match(card.detail,/^Get-Date\n\n작업 폴더: D:\/another-room\n\n/);
  assert.match(card.detail,/"network"/);
});

test('Codex 거절은 선택지에 decline이 없어도 명령만 거절하고 같은 턴에서 대화를 이어간다', {timeout:4000}, async () => {
  const {session,events,wait,sent} = protocol((msg,write)=>{
    if (msg.method==='turn/start') {
      write({id:42,method:'item/commandExecution/requestApproval',params:{
        ...context,itemId:'cmd',kind:'command',command:'Get-Content package.json',
        availableDecisions:['accept',{acceptWithExecpolicyAmendment:{execpolicy_amendment:['Get-Content']}},'cancel'],
      }});
    } else if (msg.id===42) {
      if (msg.result.decision!=='decline') return finish(write,'interrupted');
      write({method:'item/completed',params:{...context,item:{id:'reply',type:'agentMessage',text:'파일을 읽지 않고 설명할게요.'}}});
      finish(write);
    }
  });
  const pending = wait('approval');
  const job = session.send('확인해 줘');
  const card = await pending;
  assert.equal(card.canAllowSession,false);
  assert.equal(session.respondApproval(card.id,'deny'),true);
  await job;
  await session.stop();
  assert.deepEqual(sent.find(m=>m.id===42),{id:42,result:{decision:'decline'}});
  assert.equal(sent.filter(m=>m.method==='turn/start').length,1);
  assert.equal(events.at(-3).decision,'deny');
  assert.equal(events.at(-2).text,'파일을 읽지 않고 설명할게요.');
  assert.equal(events.at(-1).status,'completed');
});

test('Codex readonly는 파일 및 권한 요청을 모두 거절한다', {timeout:4000}, async () => {
  const {session,events,sent} = protocol((msg,write)=>{
    if (msg.method==='turn/start') {
      write({id:0,method:'item/fileChange/requestApproval',params:{...context,itemId:'f'}});
      write({id:9,method:'item/permissions/requestApproval',params:{...context,permissions:{network:{enabled:true}}}});
    } else if (msg.result?.permissions) finish(write);
  },'readonly');
  await session.send('test');
  assert.equal(sent.find(m=>m.method==='thread/start').params.approvalPolicy,'untrusted');
  assert.equal(sent.at(-2).result.decision,'decline');
  assert.deepEqual(sent.at(-1).result.permissions,{});
  assert.equal(events.filter(e=>e.by==='auto' && e.decision==='deny').length,2);
  await session.stop();
});

test('Codex 중단 시 승인 폐기, 종료 신호가 중복돼도 done 한 번', {timeout:4000}, async () => {
  const {session,events,wait,sent} = protocol((msg,write)=>{
    if (msg.method==='turn/start') write({id:'a',method:'item/fileChange/requestApproval',params:{...context,itemId:'f'}});
    if (msg.method==='turn/interrupt') finish(write,'interrupted');
  },'auto');
  const approval = wait('approval');
  const job = session.send('test');
  const a = await approval;
  await session.interrupt();
  await job;
  await session.stop();
  const thread = sent.find(m=>m.method==='thread/start');
  assert.equal(thread.params.sandbox,'workspace-write');
  assert.equal(thread.params.approvalPolicy,'on-request');
  assert.equal(session.respondApproval(a.id,'allow'),false);
  assert.deepEqual(events.filter(e=>e.type==='done'),[{type:'done',status:'interrupted'}]);
});

test('Codex 요청 범위를 넘는 세션 허용을 거부하고 부여한 권한만 반환한다', {timeout:4000}, async () => {
  const permissions = {network:{enabled:true}};
  const {session,events,wait,sent} = protocol((msg,write)=>{
    if (msg.method==='turn/start') {
      write({id:21,method:'item/commandExecution/requestApproval',params:{...context,command:'example',
        availableDecisions:['accept','decline']}});
    } else if (msg.id===21) {
      write({id:22,method:'item/permissions/requestApproval',params:{...context,permissions}});
    } else if (msg.id===22) finish(write);
  },'auto');
  const approval = wait('approval');
  const job = session.send('test');
  const first = await approval;
  assert.equal(first.canAllowSession,false);
  assert.equal(session.respondApproval(first.id,'allowSession'),false);
  const next = wait('approval');
  assert.equal(session.respondApproval(first.id,'deny'),true);
  assert.equal(session.respondApproval((await next).id,'allow'),true);
  await job;
  assert.deepEqual(sent.at(-1),{id:22,result:{permissions,scope:'turn'}});
  assert.equal(events.at(-1).status,'completed');
  await session.stop();
});

test('Codex 프로세스가 예기치 않게 종료되면 대기 중 요청도 정리한다', {timeout:4000}, async () => {
  const {session,events} = protocol((msg,write,child)=>{
    if (msg.method==='turn/start') {
      write({id:4,method:'item/fileChange/requestApproval',params:{...context,itemId:'x'}});
      child.emit('close',1);
    }
  });
  await session.send('test');
  assert.equal(events.at(-1).status,'failed');
  assert.equal(events.at(-2).by,'agent');
  assert.equal(events.filter(e=>e.type==='done').length,1);
  await session.stop();
});

test('Codex 실제 모델 왕복', {skip:process.env.MOYEOTALK_LIVE!=='1',timeout:90000}, async t=>{
  const {session,events} = setup(codex,'readonly');
  t.after(()=>session.stop());
  await session.send('Reply only with MOYEOTALK_OK. Do not use tools.');
  assert.equal(events.at(-1).status,'completed',events.at(-1).error);
  assert.ok(events.some(e=>e.type==='message' && e.text.includes('MOYEOTALK_OK')));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setupFor, openLogin } from '../server/setup.js';

const helper = fileURLToPath(new URL('../scripts/login.mjs', import.meta.url));
const consoleArgs = ['--', process.execPath, helper];
const agents = [
  ['claude','code.claude.com',['auth','login']],
  ['codex','developers.openai.com',['login']],
  ['gemini','geminicli.com',[]],
  ['copilot','docs.github.com',[]],
];
const agent = id => ({id,installed:true,loggedIn:false,path:'C:\\AI tools\\'+id+'.exe'});

test('미설치가 로그인 정보보다 우선하고 모르는 로그인 상태는 별도로 표시한다',()=>{
  for (const [installed,loggedIn,step,loginUnknown] of [
    [false,true,'install',false], [false,null,'install',false], [false,false,'install',false],
    [true,false,'login',false], [true,null,'ready',true], [true,true,'ready',false],
  ]) {
    const setup = setupFor({...agent('codex'),installed,loggedIn});
    assert.equal(setup.step,step);
    assert.equal(setup.loginUnknown,loginUnknown);
    assert.equal(setup.login.canOpen,installed);
  }
  const demo = setupFor({kind:'fake',id:'fake',loggedIn:false,installed:false});
  assert.equal(demo.step,'ready');
  assert.equal(demo.loginUnknown,false);
  assert.equal(demo.login.canOpen,false);
});

test('설치와 로그인 안내는 공식 주소와 짧은 한국어 단계만 제공한다',()=>{
  for (const [id,host] of agents) {
    const setup = setupFor({...agent(id),url:'https://example.org/',name:'untrusted'});
    const url = new URL(setup.install.url);
    assert.equal(url.protocol,'https:');
    assert.equal(url.hostname,host);
    assert.match(setup.install.label,/ 설치 페이지 열기$/);
    if (id==='codex') assert.equal(url.pathname,'/codex/cli');
    assert.equal(setup.optional,['gemini','copilot'].includes(id));
    assert.match(setup.account,/계정/);
    for (const {steps} of [setup.install,setup.login]) {
      assert.ok(steps.length>=2 && steps.length<=4);
      assert.ok(steps.every(s=>/[가-힣]/.test(s)));
      assert.match(steps.at(-1),/다시 확인/);
    }
    setup.install.steps.length = 0;
    assert.ok(setupFor(agent(id)).install.steps.length);
  }
});

function recordSpawn(calls, error) {
  return (exe,args,opts)=>{
    const child = new EventEmitter();
    child.unref = ()=>{ child.released = true; };
    calls.push({exe,args,opts,child});
    queueMicrotask(()=>error ? child.emit('error',error) : child.emit('spawn'));
    return child;
  };
}

test('Windows 로그인 창은 고정 명령만 별도 콘솔에서 실행한다',async ()=>{
  for (const [id,,args] of agents) {
    const calls = [];
    const a = {...agent(id),args:['--other'],command:'other',cwd:'D:\\untrusted'};
    await openLogin(a,{spawn:recordSpawn(calls),platform:'win32',exists:()=>true});
    assert.equal(calls.length,1);
    const [call] = calls;
    assert.match(call.exe,/System32[\\/]conhost\.exe$/i);
    assert.deepEqual(call.args,[...consoleArgs,a.path,...args]);
    assert.equal(call.opts.shell,false);
    assert.equal(call.opts.windowsHide,false);
    assert.equal(call.opts.detached,true);
    assert.notEqual(call.opts.cwd,a.cwd);
    assert.ok(call.child.released);
  }
});

test('JS 진입점은 현재 Node로 실행하고 Claude .cmd는 직접 실행하지 않는다',async ()=>{
  const calls = [];
  const deps = {spawn:recordSpawn(calls),platform:'win32',exists:()=>true};
  const path = 'C:\\AI & Tools\\codex.js';
  await openLogin({...agent('codex'),path},deps);
  assert.deepEqual(calls[0].args,[...consoleArgs,process.execPath,path,'login']);
  await openLogin({...agent('claude'),path:'C:\\npm\\claude.cmd'},deps);
  assert.deepEqual(calls[1].args,[...consoleArgs,process.execPath,'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js','auth','login']);
});

test('로그인 도우미는 오류 원문을 남기고 실패할 때만 Enter를 기다린다', {timeout:10000}, async t=>{
  async function run(args, expected) {
    const child = spawn(process.execPath,[helper,...args],{windowsHide:true,shell:false});
    t.after(()=>{ if (child.exitCode === null) child.kill(); });
    const closed = once(child,'close');
    let output = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',data=>{ output+=data; });
    if (expected) {
      let prompt = '';
      for await (const chunk of child.stdout) {
        prompt += chunk;
        if (!prompt.includes('Enter')) continue;
        assert.equal(child.exitCode,null);
        child.stdin.end('\n');
      }
      assert.match(prompt,/Enter/);
    } else child.stdout.resume();
    const [code] = await closed;
    if (expected) assert.match(output,expected);
    assert.equal(code,expected ? 1 : 0);
  }
  await run([process.execPath,'-e','process.exit(0)']);
  await run([process.execPath,'-e',"console.error('test error');process.exit(7)"],/test error/);
  await run([helper+'.missing'],/ENOENT/);
});

test('미설치, 가짜 AI, 잘못된 경로와 등록되지 않은 명령은 실행하지 않는다',async ()=>{
  const calls = [];
  const deps = {spawn:recordSpawn(calls),platform:'win32',exists:()=>true};
  for (const item of [{installed:false},{kind:'fake'},{id:'unknown'},{id:'constructor'},{path:'codex.exe'},
    {path:null},{path:'C:\\npm\\other.exe'},{path:'C:\\npm\\codex.bat'},{path:'C:\\npm\\codex.cmd'}]) {
    await assert.rejects(openLogin({...agent('codex'),...item},deps),/로그인/);
  }
  assert.equal(calls.length,0);
  await assert.rejects(openLogin(agent('codex'),{...deps,spawn:recordSpawn(calls,Error('ENOENT'))}),/로그인/);
  assert.equal(calls.length,1);
});

test('탐지 후 프로그램을 제거했으면 빈 로그인 창을 열지 않고 재확인을 안내한다',async ()=>{
  const calls = [];
  for (const [id] of agents) {
    await assert.rejects(openLogin(agent(id),{
      spawn:recordSpawn(calls),platform:'win32',exists:()=>false,
    }),/다시 확인/);
  }
  assert.equal(calls.length,0);
});

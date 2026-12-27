import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { detectAll, findExecutable, launchSpec, parseCodexLogin, probe, terminateTree } from '../server/detect.js';

test('공백이 있는 PATH, 설치 폴더, npm 네이티브 패키지를 셸 없이 탐지한다', () => {
  const root = path.resolve('Example User');
  const env = { PATH: '"'+root+'"', LOCALAPPDATA: root, APPDATA: root };
  for (const relative of ['codex.exe', 'Programs/OpenAI/Codex/bin/codex.exe',
    'npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/codex/codex.exe']) {
    const target = path.join(root, relative);
    const exists = file => file === target || file === path.join(root, 'codex.cmd');
    assert.equal(findExecutable('codex', { env, platform:'win32', arch:'x64', exists }), target);
  }
  assert.equal(findExecutable('codex', { env, platform:'win32', exists: f => f.endsWith('.cmd') }), null);
  assert.equal(findExecutable('codex', { env:{ PATH:'.' }, exists:()=>true }), null);
});

test('같은 프로세스에서 PATH에 없는 Codex 기본 설치와 CODEX_INSTALL_DIR를 다시 찾는다', () => {
  const base = path.resolve('가상 사용자');
  const env = {PATH:'', LOCALAPPDATA:base, CODEX_INSTALL_DIR:path.join(base,'custom')};
  const files = new Set();
  const locate = () => findExecutable('codex', {env,platform:'win32',exists:f=>files.has(f)});
  assert.equal(locate(),null);
  const normal = path.join(base,'Programs/OpenAI/Codex/bin/codex.exe');
  files.add(normal);
  assert.equal(locate(),normal);
  files.clear();
  const custom = path.join(env.CODEX_INSTALL_DIR,'codex.exe');
  files.add(custom);
  assert.equal(locate(),custom);
});

test('재탐지 때 Windows에 등록된 새 경로를 반영하고 실제 실행에도 같은 경로를 쓴다', async () => {
  const original = process.env.PATH;
  const dir = path.resolve('가상 설치 경로');
  const file = path.join(dir,'codex.exe');
  const locate = () => findExecutable('codex',{platform:'win32',exists:f=>f===file});
  const adapter = {id:'codex',detect:async()=>({installed:!!locate(),path:locate()})};
  let registered = '';
  const scan = async () => (await detectAll([adapter],{readPath:async()=>registered}))[0];
  assert.equal((await scan()).installed,false);
  registered = '.;\\\\host\\share;"'+dir+'"';
  assert.equal((await scan()).path,file);
  assert.equal(locate(),file);
  assert.equal(process.env.PATH,original);
  registered = '';
  assert.equal((await scan()).installed,false);
});

test('VS Code의 설치 안내용 shim보다 실제 Copilot을 우선하고 배치 실행을 차단한다', () => {
  const shim = path.resolve('VS Code','copilot-shim');
  const real = path.resolve('cli','copilot.exe');
  assert.equal(findExecutable('copilot',{platform:'win32',env:{PATH:shim+';'+path.dirname(real)},
    exists:file=>file===real || file===path.join(shim,'copilot.exe')}),real);
  assert.throws(()=>launchSpec('codex.CMD',['app-server']));
  assert.deepEqual(launchSpec('codex.js',['app-server']),{command:process.execPath,args:['codex.js','app-server']});
});

test('pnpm과 Yarn 전역 설치에서 배치 shim 대신 실제 패키지를 찾는다', () => {
  const root = path.resolve('Example User');
  const env = {PATH:'',LOCALAPPDATA:root,PNPM_HOME:path.join(root,'pnpm')};
  for (const parent of ['pnpm/global/5','Yarn/Data/global']) {
    const target = path.join(root,parent,'node_modules','@google','gemini-cli','dist','index.js');
    assert.equal(findExecutable('gemini',{env,platform:'win32',exists:f=>f===target}),target);
  }
});

test('로그인 실패와 확인 불가를 구분하고 탐지 대기 시간을 제한한다', async () => {
  assert.equal(parseCodexLogin('Logged in using ChatGPT'), true);
  assert.equal(parseCodexLogin('Not logged in'), false);
  assert.equal(parseCodexLogin('Error loading configuration'), null);
  const result = await probe(process.execPath, ['--version']);
  assert.equal(result.ok, true);
  assert.match(result.output, /^v\d+/);
  assert.equal((await probe(process.execPath, ['-e','setInterval(()=>{}, 5000)'], 100)).ok, false);
});

test('Windows 트리 종료 인수, 접근 거부 시 대체 종료, 종료된 PID 보호', async () => {
  const killed = [];
  const child = {pid:1234,exitCode:null,signalCode:null,kill:s=>killed.push(s)};
  const calls = [];
  const run = (file,args,opts,done)=>{
    calls.push({file,args,opts});
    done(calls.length===1 ? null : Error('access denied'));
  };
  await terminateTree(child,{platform:'win32',run});
  assert.match(calls[0].file,/System32[\\/]taskkill\.exe$/i);
  assert.deepEqual(calls[0].args,['/PID','1234','/T','/F']);
  assert.equal(calls[0].opts.shell,false);
  assert.equal(calls[0].opts.windowsHide,true);
  assert.deepEqual(killed,[]);
  await terminateTree(child,{platform:'win32',run});
  assert.deepEqual(killed,['SIGKILL']);
  child.exitCode = 0;
  await terminateTree(child,{platform:'win32',run});
  assert.equal(calls.length,2);
});

test('개별 탐지 오류를 격리하고 순서와 기능을 보존한다', async () => {
  const caps = { approvals:false, questions:false, resume:false, streaming:false };
  const make = (id, detect) => ({id, name:id, kind:'cli', capabilities:caps, detect});
  const found = await detectAll([
    make('a', () => {throw Error('probe failed');}),
    make('b', async () => ({installed:true, loggedIn:false, path:'b.exe', version:'1', note:''})),
  ]);
  assert.deepEqual(found.map(a=>a.id), ['a','b']);
  assert.equal(found[0].loggedIn, null);
  assert.match(found[0].note, /probe failed/);
  assert.equal(found[1].installed, true);
  assert.equal(found[1].loggedIn, false);
  assert.deepEqual(found[1].capabilities, caps);
});

import { execFile } from 'node:child_process';
import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';

// Keep the last scan's search paths for session creation without changing what children inherit.
let registeredPath = '';

async function readRegisteredPath() {
  if (process.platform !== 'win32') return '';
  const powershell = join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    "[Console]::Write([Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User'))",
  ].join('; ');
  return new Promise(resolve => {
    execFile(powershell,['-NoProfile','-NonInteractive','-Command',script],
      {windowsHide:true,shell:false,timeout:3000,encoding:'utf8'},
      (error, stdout) => resolve(error ? '' : stdout)).stdin?.end();
  });
}

function executable(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch { return false; }
}

// Ignore empty/relative PATH entries so changing a room's cwd cannot select its executable.
export function findExecutable(name, {
  env = process.env, platform = process.platform, arch = process.arch, exists = executable,
} = {}) {
  if (!/^[\w.-]+$/.test(name)) return null;
  const windows = platform === 'win32';
  const dirs = new Set();
  const add = (base, ...parts) => {
    if (!base || !isAbsolute(base) || /^[\\/]{2}/.test(base)) return;
    if (windows && process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(base)) return;
    dirs.add(join(base,...parts));
  };
  const addPath = value => {
    for (const dir of value.split(windows ? ';' : delimiter)) add(dir.trim().replace(/^"(.*)"$/, '$1'));
  };
  addPath(env.PATH ?? env.Path ?? '');
  add(env.USERPROFILE || env.HOME, '.local', 'bin');
  if (windows) {
    add(env.APPDATA, 'npm');
    if (name === 'codex') {
      add(env.CODEX_INSTALL_DIR);
      add(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin');
    }
    add(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links');
    add(env.LOCALAPPDATA, 'Programs', name, 'bin');
    add(env.USERPROFILE, '.bun', 'bin');
    add(env.USERPROFILE, 'scoop', 'shims');
    add(env.ProgramFiles, name);
    if (env === process.env) addPath(registeredPath);
  }
  let copilotShim;
  for (const dir of dirs) {
    const file = join(dir, windows ? name + '.exe' : name);
    // VS Code ships a launcher even when Copilot CLI has never been installed.
    if (name === 'copilot' && /[\\/]copilot-shim[\\/]?$/i.test(dir)) {
      if (exists(file)) copilotShim = file;
      continue;
    }
    if (exists(file)) return file;
  }
  if (!windows) return copilotShim ?? null;
  // A global npm .cmd shim is a batch program. Resolve known package layouts instead.
  const target = (arch === 'arm64' ? 'aarch64' : 'x86_64') + '-pc-windows-msvc';
  const vendor = join('vendor',target,'codex','codex.exe');
  const pkg = 'codex-win32-' + arch;
  const entries = {
    codex: [join('@openai','codex',vendor), join('@openai',pkg,vendor),
      join('@openai','codex','node_modules','@openai',pkg,vendor), '@openai/codex/bin/codex.js'],
    claude: ['@anthropic-ai/claude-code/cli.js'],
    gemini: ['@google/gemini-cli/dist/index.js'],
    copilot: ['@github/copilot/npm-loader.js', '@github/copilot/index.js', '@github/copilot/loader.js'],
  };
  const roots = new Set(dirs);
  for (const dir of dirs) {
    if (/[\\/]node_modules[\\/]\.bin[\\/]?$/i.test(dir)) roots.add(dirname(dirname(dir)));
  }
  if (env.LOCALAPPDATA) roots.add(join(env.LOCALAPPDATA,'Yarn','Data','global'));
  if (env.YARN_GLOBAL_FOLDER) roots.add(env.YARN_GLOBAL_FOLDER);
  const pnpm = env.PNPM_HOME || (env.LOCALAPPDATA && join(env.LOCALAPPDATA,'pnpm'));
  if (pnpm && isAbsolute(pnpm) && !pnpm.startsWith('\\\\')) {
    const global = join(pnpm,'global');
    try {
      const versions = readdirSync(global).filter(v=>/^v?\d+$/.test(v));
      for (const v of versions.sort((a,b)=>b.localeCompare(a,'en',{numeric:true}))) roots.add(join(global,v));
    } catch { /* Default layout can still be probed without directory listing access. */ }
    roots.add(join(global,'5'));
  }
  for (const dir of roots) {
    if (!isAbsolute(dir) || dir.startsWith('\\\\')) continue;
    for (const entry of entries[name] ?? []) {
      const file = join(dir,'node_modules',entry);
      if (exists(file)) return file;
    }
  }
  return copilotShim ?? null;
}

export function launchSpec(file, args) {
  if (!file || /\.(?:cmd|bat|ps1)$/i.test(file)) throw Error('실행 가능한 프로그램을 찾지 못했습니다.');
  return /\.[cm]?js$/i.test(file)
    ? {command:process.execPath, args:[file,...args]} : {command:file, args};
}

// End the tree before closing stdin: once the parent exits, taskkill cannot find its children.
export async function terminateTree(child, {platform=process.platform, run=execFile}={}) {
  const live = () => child.exitCode == null && child.signalCode == null && !child.killed;
  if (!live()) return;
  if (platform === 'win32' && Number.isSafeInteger(child.pid) && child.pid > 0) {
    const taskkill = join(process.env.SystemRoot || 'C:\\Windows','System32','taskkill.exe');
    try {
      await new Promise((resolve,reject)=>{
        run(taskkill,['/PID',String(child.pid),'/T','/F'],
          {windowsHide:true,shell:false,timeout:4000},err=>err ? reject(err) : resolve());
      });
      return;
    } catch { /* Some restricted Windows accounts cannot run taskkill. */ }
  }
  if (live()) {
    try { child.kill('SIGKILL'); }
    catch { /* The process may have exited between the check and kill. */ }
  }
}

export function probe(file, args=['--version'], timeout=5000) {
  const command = launchSpec(file,args);
  return new Promise(resolve => {
    execFile(command.command, command.args, {
      timeout, windowsHide:true, shell:false, maxBuffer:65536, encoding:'utf8',
    }, (err, stdout, stderr) => resolve({ok:!err, output:(stdout+'\n'+stderr).trim()}))
      .stdin?.end();
  });
}

export function parseCodexLogin(output) {
  if (/^not logged in\b/im.test(output)) return false;
  if (/^logged in\b/im.test(output)) return true;
  return null;
}

export async function detectProgram(name, file=findExecutable(name)) {
  if (!file) return {installed:false, path:null, version:null, loggedIn:null,
    note:'미설치 또는 실행 경로 확인 불가 · pnpm·Yarn의 사용자 지정 경로는 자동 탐지되지 않을 수 있습니다.'};
  const [info, login] = await Promise.all([
    probe(file), name === 'codex' ? probe(file,['login','status']) : null,
  ]);
  if (name === 'copilot' && !info.ok &&
      (/[\\/]copilot-shim[\\/]/i.test(file) || /Copilot CLI was not found/i.test(info.output)))
    return {installed:false,path:null,version:null,loggedIn:null,note:'GitHub Copilot CLI 설치를 확인할 수 없습니다.'};
  const version = info.ok ? info.output.match(/\b(?:v)?(\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?)/i)?.[1] ?? null : null;
  const loggedIn = login ? parseCodexLogin(login.output) : null;
  const note = [!version && '버전 확인 불가', loggedIn === false && '로그인 필요',
    loggedIn === null && '로그인 상태 확인 불가'].filter(Boolean).join(' · ');
  return {installed:true, path:file, version, loggedIn, note};
}

export async function detectAll(adapters, {readPath = readRegisteredPath} = {}) {
  if (adapters.some(a => ['codex','copilot','gemini'].includes(a.id))) {
    try { registeredPath = await readPath(); }
    catch { registeredPath = ''; } // Standard locations still work if PowerShell is unavailable.
  }
  return Promise.all(adapters.map(async adapter=>{
    const {id,name,kind,capabilities} = adapter;
    const base = {installed:false, version:null, path:null, loggedIn:null, note:''};
    try {
      const info = await adapter.detect();
      return {...base,...info,id,name,kind,capabilities};
    } catch (err) {
      return {...base,id,name,kind,capabilities,note:'탐지 실패 · '+err.message};
    }
  }));
}

import { spawn as spawnProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchSpec } from './detect.js';

const guides = {
  claude: {
    name: 'Claude Code', account: 'Claude', args: ['auth', 'login'],
    url: 'https://code.claude.com/docs/ko/setup',
    install: [
      '공식 페이지에서 Windows PowerShell용 설치 명령을 복사하세요.',
      '시작 메뉴에서 PowerShell을 열고 명령을 붙여 넣은 뒤 Enter를 누르세요.',
    ],
    login: [
      '로그인 창을 열고 안내에 따라 로그인 방법을 선택하세요.',
      '브라우저에서 Claude 계정으로 로그인하고 연결을 허용하세요.',
    ],
  },
  codex: {
    name: 'Codex CLI', account: 'ChatGPT', args: ['login'],
    url: 'https://developers.openai.com/codex/cli',
    install: [
      '모여톡에는 Codex CLI가 필요합니다. 공식 페이지에서 Windows용 설치 명령을 복사하세요.',
      '시작 메뉴에서 PowerShell을 열고 명령을 붙여 넣은 뒤 Enter를 누르세요.',
    ],
    login: [
      '로그인 창을 열면 브라우저가 열립니다. 열리지 않으면 창에 나온 주소로 이동하세요.',
      'ChatGPT 계정으로 로그인하고 Codex 연결을 허용하세요.',
    ],
  },
  gemini: {
    name: 'Gemini CLI', account: 'Google', args: [], optional: true,
    url: 'https://geminicli.com/docs/get-started/installation',
    install: [
      'npm으로 설치하려면 PC에 Node.js와 npm이 필요합니다. 모여톡에 포함된 Node.js는 모여톡 전용입니다.',
      '공식 페이지에서 npm으로 설치하는 명령(npm install로 시작)을 복사하세요.',
      '시작 메뉴에서 PowerShell을 열고 명령을 붙여 넣은 뒤 Enter를 누르세요.',
    ],
    login: ['로그인 창에서 Google 로그인을 선택하세요.', '브라우저에서 사용할 Google 계정을 선택하고 연결을 허용하세요.'],
  },
  copilot: {
    name: 'GitHub Copilot CLI', account: 'GitHub', args: [], optional: true,
    url: 'https://docs.github.com/ko/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli',
    install: [
      '공식 페이지에서 Windows용 설치 명령(winget으로 시작)을 복사하세요.',
      '시작 메뉴에서 PowerShell을 열고 명령을 붙여 넣은 뒤 Enter를 누르세요.',
    ],
    login: ['로그인 창에서 안내를 따르세요. 안내가 없으면 /login을 입력하고 Enter를 누르세요.',
      '브라우저에서 GitHub 계정으로 로그인하세요. 코드를 요청하면 로그인 창에 나온 코드를 입력하세요.'],
  },
};

const recheck = '마치면 모여톡으로 돌아와 ‘다시 확인’을 누르세요.';

export function setupFor(agent) {
  const fake = agent.kind === 'fake';
  const guide = !fake && Object.hasOwn(guides, agent.id) ? guides[agent.id] : null;
  const installed = fake || !!agent.installed;
  return {
    step: !installed ? 'install' : !fake && agent.loggedIn === false ? 'login' : 'ready',
    loginUnknown: !fake && installed && agent.loggedIn == null,
    optional: guide?.optional ?? false,
    install: guide ? { url: guide.url, label: guide.name + ' 설치 페이지 열기', steps: [...guide.install, recheck] }
      : { url: '', label: '', steps: [] },
    login: { steps: guide ? [...guide.login, recheck] : [], canOpen: !!(guide && installed && agent.path) },
    account: guide ? guide.account + ' 계정과 유료 요금제가 필요할 수 있습니다. 자세한 조건은 공식 페이지에서 확인하세요.' : '',
  };
}

// Only accept the server's detection result. Never use a room's cwd, a shell or client-supplied arguments.
export async function openLogin(agent, {spawn = spawnProcess, platform = process.platform, exists = existsSync} = {}) {
  if (!setupFor(agent).login.canOpen || platform !== 'win32') throw Error('이 PC에서 로그인 창을 열 수 없습니다.');
  const invalid = '로그인 프로그램을 찾지 못했습니다. 설치를 확인한 뒤 ‘다시 확인’을 누르세요.';
  let file = agent.path;
  if (typeof file !== 'string' || !/^[a-z]:[\\/]/i.test(file) || /["\0\r\n]/.test(file)) throw Error(invalid);
  const name = win32.basename(file).toLowerCase();
  if (agent.id === 'claude' && name === 'claude.cmd') {
    file = win32.join(win32.dirname(file), 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
  } else if (name !== agent.id + '.exe' && !/\.[cm]?js$/i.test(file)) {
    throw Error(invalid);
  }
  if (!exists(file)) throw Error(invalid);
  const spec = launchSpec(file, guides[agent.id].args);
  // The server has no console. Let Windows create one with interactive input for the CLI.
  const host = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'conhost.exe');
  try {
    const helper = fileURLToPath(new URL('../scripts/login.mjs', import.meta.url));
    if (!exists(helper)) throw Error('로그인 도우미 파일이 없습니다.');
    const child = spawn(host, ['--', process.execPath, helper, spec.command, ...spec.args], {
      cwd: homedir(), detached: true, windowsHide: false, stdio: 'ignore', shell: false,
    });
    await once(child, 'spawn');
    child.unref();
  } catch (cause) {
    throw Error('로그인 창을 열지 못했습니다. 프로그램을 다시 확인해 주세요.', {cause});
  }
}

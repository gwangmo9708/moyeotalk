// Where things live. Programs go on C:, data on D: (the user's rule); see docs/folder-structure.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_NAME = '모여톡';
export const APP_ID = 'Moyeotalk';
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WEB_DIR = path.join(ROOT, 'web');

export function resolveDataDir(env = process.env) {
  if (env.MOYEOTALK_DATA_DIR) return path.resolve(env.MOYEOTALK_DATA_DIR);
  if (process.platform === 'win32' && fs.existsSync('D:\\')) return `D:\\Data\\${APP_ID}`;
  return path.join(os.homedir(), `${APP_ID}-Data`);
}

export function loadConfig(argv = process.argv.slice(2), env = process.env) {
  const dataDir = resolveDataDir(env);
  const paths = {
    dataDir,
    db: path.join(dataDir, 'db', 'moyeotalk.db'),
    logs: path.join(dataDir, 'logs'),
    rooms: path.join(dataDir, 'rooms'),
    avatars: path.join(dataDir, 'avatars'), // profile pictures the user chose for AIs
    run: path.join(dataDir, 'run'),
    // Speech-to-text that never leaves this PC (optional): the whisper.cpp server program and the model it reads.
    // Where either is missing, the window falls back to the browser's own speech recognition.
    speechEngine: env.MOYEOTALK_SPEECH_ENGINE || path.join(env.LOCALAPPDATA || os.homedir(), 'Programs', 'MoyeotalkSpeech', 'Release', 'whisper-server.exe'),
    speechModel: env.MOYEOTALK_SPEECH_MODEL || path.join(dataDir, 'speech', 'models', 'ggml-large-v3-turbo.bin'),
  };
  for (const dir of [path.dirname(paths.db), paths.logs, paths.rooms, paths.run]) fs.mkdirSync(dir, { recursive: true });

  const portArg = argv.indexOf('--port');
  const port = portArg >= 0 ? Number(argv[portArg + 1]) : Number(env.MOYEOTALK_PORT || 0);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be a number between 0 and 65535');
  return {
    ...paths,
    port, // 0 = pick a free port
    open: !argv.includes('--no-open'),
    fakeAgents: env.MOYEOTALK_FAKE === '1', // adds pretend AIs for demos and tests
    idleExitMs: Number(env.MOYEOTALK_IDLE_EXIT_MS || 90_000), // quit this long after the last window closes
    maxAutoTurns: 8, // AI-to-AI turns in a row without the user
  };
}

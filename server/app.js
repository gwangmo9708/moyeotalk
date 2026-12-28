// HTTP for the chat window: the web page, a small JSON API, and a live event stream (SSE).
// Only this computer may talk to it: it binds to 127.0.0.1 and every API request must carry the launch token.
import { execFile, spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { APP_NAME, WEB_DIR } from './config.js';
import { UserError } from './hub.js';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2' };
const MAX_BODY = 1024 * 1024;
const MAX_SPEECH = 1536 * 1024; // one stretch of speech: 30 seconds of 16 kHz, 16-bit sound is just under 1 MB

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Opens the native "choose a folder" dialog on top of other windows. Resolves to the path, or null if cancelled. */
export function pickFolder() {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0 }',
    '$owner.Show(); $owner.Activate()',
    "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog -Property @{ Description = 'AI가 작업할 폴더를 골라 주세요'; ShowNewFolderButton = $true }",
    "if ($dialog.ShowDialog($owner) -eq 'OK') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; [Console]::Out.Write($dialog.SelectedPath) }",
    '$owner.Close()',
  ].join('; ');
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 10 * 60 * 1000 },
      (err, stdout) => resolve(err ? null : stdout.trim() || null));
  });
}

/** Shows a web page in the person's own browser. Only ever called with an address from our own setup guide. */
export function openInBrowser(url) {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32' || !/^https:\/\/[\w.-]+\//.test(url)) return reject(new Error('not an address this program opens'));
    const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

const EFFORT_NAMES = { none: '없음', minimal: '최소', low: '낮음', medium: '보통', high: '높음', xhigh: '매우 높음', max: '최대', ultra: '울트라' };
/** Stands in when nothing can report models or usage (tests, or a build without that part). */
/** Stands in when nothing keeps profile pictures (tests): every AI shows its drawn face. */
const NO_AVATARS = { all: () => ({}), save: () => { throw new UserError('프로필 사진을 저장할 수 없습니다.'); }, remove: () => {} };
/** Stands in when this PC has no speech program of its own: the window then uses the browser's recognition. */
const NO_SPEECH = { status: () => ({ available: false }), warm: async () => {}, transcribe: async () => { throw new UserError('이 PC에는 음성 인식 프로그램이 없습니다.'); } };
const NO_USAGE = { snapshot: () => ({}), refresh: async () => ({}), models: async () => ({ models: [] }) };

export function createApp({ hub, config, token, rescan, choose = pickFolder, browse = openInBrowser, openLogin = async () => {}, usage = NO_USAGE, avatars = NO_AVATARS, speech = NO_SPEECH, log = () => {} }) {
  const clients = new Set();
  let lastClientAt = Date.now();

  const broadcast = (type, payload) => {
    const frame = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of clients) res.write(frame);
  };
  hub.subscribe(broadcast);

  const sameToken = (value) => {
    const a = Buffer.from(String(value ?? ''));
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const bearerOf = (req) => /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
  const send = (res, status, body, headers = {}) => {
    const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(data);
  };

  async function readBytes(req, limit) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      // Past the limit the rest is read and thrown away, so the sender still gets a proper answer;
      // far past it, the connection is simply cut.
      if (size > limit * 16) { req.destroy(); throw new HttpError(413, '요청이 너무 큽니다.'); }
      if (size <= limit) chunks.push(chunk);
    }
    if (size > limit) throw new HttpError(413, '요청이 너무 큽니다.');
    return Buffer.concat(chunks);
  }
  async function readJson(req) {
    const bytes = await readBytes(req, MAX_BODY);
    if (!bytes.length) return {};
    try {
      const body = JSON.parse(bytes.toString('utf8'));
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
      return body;
    } catch {
      throw new HttpError(400, '요청 형식이 올바르지 않습니다.');
    }
  }

  function serveFile(res, urlPath, launchToken) {
    const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath.slice(1));
    const file = path.resolve(WEB_DIR, rel);
    if (!file.startsWith(WEB_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, '찾을 수 없습니다.');
    // Paint the chosen theme before the first API response, even when the port changes.
    const content = rel === 'index.html' && sameToken(launchToken)
      ? fs.readFileSync(file, 'utf8').replace('data-theme="system"', `data-theme="${hub.theme()}"`)
      : fs.readFileSync(file);
    send(res, 200, content, {
      'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    });
  }

  /** The AI a setup request is about. Its guide comes from the server's own list, never from the page. */
  const agentFor = (id) => {
    const agent = hub.agents().find((a) => a.id === id);
    if (!agent?.setup) throw new HttpError(404, '그런 AI를 찾지 못했습니다.');
    return agent;
  };

  const routes = [
    ['GET', /^\/api\/state$/, () => ({ app: APP_NAME, theme: hub.theme(), avatars: avatars.all(), agents: hub.agents(), rooms: hub.rooms(), manualRoomOrder: hub.manualRoomOrder(), speech: speech.status(), dataDir: config.dataDir, maxAutoTurns: config.maxAutoTurns })],
    ['PATCH', /^\/api\/room-order$/, (_, body) => hub.setRoomOrder(body?.ids)],
    // The user is about to speak: the speech program can load its model meanwhile. Nothing waits for it here.
    ['POST', /^\/api\/speech\/warm$/, () => { Promise.resolve(speech.warm()).catch((e) => log(`speech warm-up failed: ${e?.message ?? e}`)); return {}; }],
    ['PATCH', /^\/api\/theme$/, (_, { theme }) => {
      hub.setTheme(theme);
      return { theme };
    }],
    ['POST', /^\/api\/agents\/rescan$/, async () => ({ agents: await rescan() })],
    ['POST', /^\/api\/agents\/([\w-]+)\/install-page$/, async (m) => {
      const { url } = agentFor(m[1]).setup.install;
      try { await browse(url); } catch (e) {
        log(`open ${url} failed: ${e?.message ?? e}`);
        throw new UserError(`브라우저를 열지 못했습니다. 브라우저 주소창에 직접 입력해 주세요: ${url}`);
      }
      return {};
    }],
    ['POST', /^\/api\/agents\/([\w-]+)\/login$/, async (m) => {
      const agent = agentFor(m[1]);
      if (!agent.installed || !agent.setup.login.canOpen) throw new UserError(`${agent.name}의 로그인 창을 열 수 없습니다. 안내에 적힌 방법으로 로그인해 주세요.`);
      // openLogin explains its own failures in the person's words; pass them on instead of a generic error.
      try { await openLogin(agent); } catch (e) {
        log(`login window for ${agent.id} failed: ${e?.cause?.message ?? e?.message ?? e}`);
        throw new UserError(e?.message || '로그인 창을 열지 못했습니다.');
      }
      return {};
    }],
    ['GET', /^\/api\/agents\/([\w-]+)\/models$/, async (m) => {
      if (!hub.agents().some((a) => a.id === m[1])) throw new HttpError(404, '그런 AI를 찾지 못했습니다.');
      return usage.models(m[1]);
    }],
    // A profile picture is one per AI for the whole program. The window sends a small picture it has already cut
    // square; the store checks it again, because what a page sends is never taken on trust.
    ['PUT', /^\/api\/agents\/([\w-]+)\/avatar$/, async (m, body) => {
      if (!hub.agents().some((a) => a.id === m[1])) throw new UserError('알 수 없는 AI입니다.');
      if (typeof body.image !== 'string' || !body.image) throw new UserError('그림을 골라 주세요.');
      await avatars.save(m[1], body.image);
      broadcast('avatars', { avatars: avatars.all() });
      return { avatars: avatars.all() };
    }],
    ['DELETE', /^\/api\/agents\/([\w-]+)\/avatar$/, async (m) => {
      await avatars.remove(m[1]);
      broadcast('avatars', { avatars: avatars.all() });
      return { avatars: avatars.all() };
    }],
    ['GET', /^\/api\/usage$/, () => ({ usage: usage.snapshot() })],
    ['POST', /^\/api\/usage\/refresh$/, async () => ({ usage: await usage.refresh(undefined, { force: true }) })],
    ['PATCH', /^\/api\/rooms\/([\w-]+)\/members\/([\w-]+)$/, async (m, body) => {
      // Only values from the AI's own list are accepted, so a room can never be left asking for a model that does not exist.
      const model = body.model || null;
      const effort = body.effort || null;
      let modelName;
      if (model || effort) {
        const { models } = await usage.models(m[2]);
        if (!models?.length) throw new UserError('모델 목록을 불러오지 못해 지금은 바꿀 수 없습니다. 잠시 뒤 다시 시도해 주세요.');
        const picked = model ? models.find((x) => x.id === model) : models.find((x) => x.isDefault);
        if (model && !picked) throw new UserError('이 AI에서 고를 수 없는 모델입니다.');
        modelName = picked?.name;
        // With no model chosen the AI's usual one applies; if we cannot tell which that is, any effort some model offers is allowed.
        const offered = picked ? picked.efforts : models.flatMap((x) => x.efforts);
        if (effort && !offered.some((e) => e.id === effort)) throw new UserError('이 모델에서 고를 수 없는 추론 강도입니다.');
      }
      hub.setMemberModel(m[1], m[2], { model, effort }, { modelName, effortName: EFFORT_NAMES[effort] });
      return { room: hub.room(m[1]) };
    }],
    ['POST', /^\/api\/pick-folder$/, async () => ({ path: await choose() })],
    ['POST', /^\/api\/rooms$/, (m, body) => ({ room: hub.createRoom(body) })],
    ['PATCH', /^\/api\/rooms\/([\w-]+)$/, (m, body) => ({ room: hub.updateRoom(m[1], body) })],
    ['DELETE', /^\/api\/rooms\/([\w-]+)$/, async (m) => { await hub.deleteRoom(m[1]); return {}; }],
    ['GET', /^\/api\/rooms\/([\w-]+)\/messages$/, (m, body, url) => {
      const before = Number(url.searchParams.get('before')) || undefined;
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 80, 1), 300);
      return { messages: hub.messages(m[1], { before, limit }) };
    }],
    ['POST', /^\/api\/rooms\/([\w-]+)\/messages$/, (m, body) => ({ message: hub.postMessage(m[1], body.text) })],
    ['POST', /^\/api\/rooms\/([\w-]+)\/read$/, (m) => { hub.markRead(m[1]); return {}; }],
    // The user started typing: the room's AIs start up now, so the message does not wait for them.
    ['POST', /^\/api\/rooms\/([\w-]+)\/warm$/, (m) => { hub.warm(m[1]); return {}; }],
    ['POST', /^\/api\/rooms\/([\w-]+)\/stop$/, async (m) => ({ stopped: await hub.stop(m[1]) })],
    ['POST', /^\/api\/rooms\/([\w-]+)\/members$/, (m, body) => { hub.invite(m[1], String(body.agentId ?? '')); return {}; }],
    ['DELETE', /^\/api\/rooms\/([\w-]+)\/members\/([\w-]+)$/, async (m) => { await hub.kick(m[1], m[2]); return {}; }],
    ['POST', /^\/api\/rooms\/([\w-]+)\/cards\/([\w:.-]+)$/, (m, body) => { hub.answerCard(m[1], m[2], body.answer); return {}; }],
    ['POST', /^\/api\/rooms\/([\w-]+)\/open-folder$/, (m) => {
      const { cwd } = hub.room(m[1]);
      if (process.platform === 'win32' && fs.existsSync(cwd)) spawn('explorer.exe', [cwd], { detached: true, stdio: 'ignore' }).unref();
      return {};
    }],
  ];

  async function handle(req, res) {
    const port = req.socket.localPort;
    const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    // A page on another site may not reach this server, even through a DNS trick or a hidden form.
    if (!allowedHosts.includes(req.headers.host)) throw new HttpError(403, '허용되지 않은 주소입니다.');
    if (req.headers.origin && !allowedHosts.some((h) => req.headers.origin === `http://${h}`)) throw new HttpError(403, '허용되지 않은 출처입니다.');
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === 'GET' && url.pathname === '/api/ping') return send(res, 200, { app: 'moyeotalk', pid: process.pid });
    if (!url.pathname.startsWith('/api/')) {
      // The page itself holds no secrets; everything it can do goes through the API below.
      if (req.method !== 'GET') throw new HttpError(405, '허용되지 않은 요청입니다.');
      return serveFile(res, url.pathname, url.searchParams.get('t'));
    }
    // The launch token travels in a header (in the address for the event stream, which cannot set headers),
    // never in a cookie: a cookie for 127.0.0.1 would also be sent to other programs' local servers.
    const given = url.pathname === '/api/events' ? url.searchParams.get('t') : bearerOf(req);
    if (!sameToken(given)) throw new HttpError(401, '모여톡을 시작 메뉴나 바탕화면 바로가기로 다시 실행해 주세요.');

    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 1500\n\n');
      clients.add(res);
      const beat = setInterval(() => res.write(': ping\n\n'), 20_000);
      req.on('close', () => { clearInterval(beat); clients.delete(res); lastClientAt = Date.now(); });
      return;
    }
    // One stretch of recorded speech, as sound and not JSON. It goes to the speech program on this PC and nowhere else.
    if (req.method === 'POST' && url.pathname === '/api/speech') {
      if (!/^audio\/(wav|x-wav)$/.test(req.headers['content-type'] ?? '')) throw new HttpError(415, '소리 형식이 올바르지 않습니다.');
      const { text } = await speech.transcribe(await readBytes(req, MAX_SPEECH));
      return send(res, 200, { text: String(text ?? '') });
    }
    for (const [method, pattern, fn] of routes) {
      const m = method === req.method && pattern.exec(url.pathname);
      if (!m) continue;
      const body = method === 'GET' || method === 'DELETE' ? {} : await readJson(req);
      return send(res, 200, await fn(m, body, url));
    }
    throw new HttpError(404, '찾을 수 없습니다.');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      const status = e instanceof HttpError ? e.status : e instanceof UserError ? 400 : 500;
      if (status === 500) log(`${req.method} ${req.url} failed: ${e?.stack ?? e}`);
      if (res.headersSent) return res.end();
      const message = status === 500 ? '프로그램 안에서 문제가 생겼습니다. 다시 시도해 주세요.' : e.message;
      if (req.url.startsWith('/api/')) send(res, status, { error: message });
      else send(res, status, `<!doctype html><meta charset="utf-8"><title>${APP_NAME}</title><body style="font-family:sans-serif;padding:40px"><h2>${APP_NAME}</h2><p>${message}</p>`, { 'Content-Type': TYPES['.html'] });
    });
  });

  return {
    server,
    broadcast,
    clientCount: () => clients.size,
    lastClientAt: () => lastClientAt,
    close() {
      for (const res of clients) res.end();
      return new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    },
  };
}

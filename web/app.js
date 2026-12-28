// 모여톡 chat window. The server holds the truth; this file draws it and sends what the user does.
import { renderMarkdown } from './markdown.js';
import { HELP } from './help.js';
import { bindRoomOrder } from './room-order.js';
import { createDictation, QUIET_MS, MAX_LISTEN_MS } from './dictation.js';
import { createWhisperRecognition } from './whisper-recognition.js';

// ---------- small helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}
/** Replaces an element's children, skipping the empty slots that conditional pieces leave behind. */
const fill = (el, ...kids) => el.replaceChildren(...kids.flat().filter((c) => c != null && c !== false));
const ICONS = {
  people: '<path d="M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM2.5 18.5c0-2.6 2.5-4.5 5.5-4.5s5.5 1.9 5.5 4.5M14.5 14.2c.5-.1 1-.2 1.5-.2 3 0 5.5 1.9 5.5 4.5"/>',
  folder: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.6l2 2h7.4A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5z"/>',
  send: '<path d="M12 19V6m0 0-5.5 5.5M12 6l5.5 5.5"/>',
  mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4m-3 0h6"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2.5" fill="currentColor" stroke="none"/>',
  pointer: '<path d="M19 19 6 6M6 6v9M6 6h9"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  back: '<path d="m14 6-6 6 6 6"/>',
  arrowLeft: '<path d="M20 12H4m7-7-7 7 7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  camera: '<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.2"/>',
  yes: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  some: '<path d="M12 7v6.5M12 17v.2"/>',
  no: '<path d="m7 7 10 10M17 7 7 17"/>',
};
const icon = (name, size = 20) => h('span', { style: 'display:grid', html: `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>` });

// The pictures AIs wear until the user gives them one: white on the AI's own colour, drawn for this program.
// Each borrows a mood (a warm sun, a six-sided badge, twins, flight) and none is anyone's logo.
const FACES = {
  claude: '<circle cx="20" cy="20" r="6" class="solid"/><path stroke-width="3" d="M30.5 20h5M9.5 20h-5M20 30.5v5M20 9.5v-5M27.4 27.4l2.5 2.5M12.6 27.4l-2.5 2.5M12.6 12.6l-2.5-2.5M27.4 12.6l2.5-2.5"/>',
  codex: '<path d="M20 6.5 31.7 13.25v13.5L20 33.5 8.3 26.75v-13.5z"/><path d="m14.5 16 4.5 4-4.5 4M21.5 24.5h5"/>',
  gemini: '<circle cx="15.5" cy="20" r="7.5"/><circle cx="24.5" cy="20" r="7.5"/>',
  copilot: '<path d="M7.5 19.5 32 8.5l-8 23-5-9.5z"/><path d="M19 22 32 8.5"/>',
  fake: '<rect x="10.5" y="14.5" width="6" height="6" rx="1.5" class="solid"/><rect x="23.5" y="14.5" width="6" height="6" rx="1.5" class="solid"/><path d="M14 27.5h12"/>',
};
const LOOKS = { claude: ['#E36F3D', 'Cl'], codex: ['#12A583', 'Cx'], gemini: ['#4C7DF0', 'Ge'], copilot: ['#8B5CF6', 'Cp'], fake: ['#E2508E', '봇'] };
const SPARE = ['#C98A00', '#0E8FB8', '#B0489A', '#5B7A2E'];
function look(id) {
  if (LOOKS[id]) return LOOKS[id];
  const n = [...id].reduce((a, c) => a + c.charCodeAt(0), 0);
  return [SPARE[n % SPARE.length], (agentName(id) || id).slice(0, 2)];
}
const MODES = {
  readonly: ['읽기만', 'AI가 파일을 보고 답만 합니다. 파일 수정과 명령 실행은 하지 않습니다.'],
  ask: ['물어보고 실행', '파일을 고치거나 명령을 실행하기 전에, 이 방에서 내 승인을 받습니다. 작업 폴더를 읽는 일은 바로 합니다.'],
  auto: ['알아서 실행', '작업 폴더 안에서는 승인 없이 파일을 고치고, AI에 따라 명령도 실행합니다. 폴더 밖의 일은 승인을 받습니다.'],
};
/** Where an AI stands on the way to being usable: 'install', then 'login', then 'ready'. */
const stepOf = (a) => a.setup?.step ?? (a.installed ? 'ready' : 'install');
const isReady = (a) => stepOf(a) === 'ready';
/** One line under an AI's name: whether it can be invited, and what the user should know first. */
function agentNote(a) {
  if (!a.installed) return '이 PC에 설치되어 있지 않습니다';
  if (a.loggedIn === false) return '로그인이 필요합니다';
  if (a.capabilities && !a.capabilities.approvals) return '승인 카드 없이 자체 설정대로 동작합니다';
  return a.version ? `버전 ${a.version}` : '사용할 수 있습니다';
}
/** A name with the Korean particle that fits it. Latin names are judged by their last letter. */
function josa(name, afterConsonant, afterVowel) {
  const last = name.trim().at(-1) ?? '';
  const code = last.charCodeAt(0);
  const closed = code >= 0xac00 && code <= 0xd7a3 ? (code - 0xac00) % 28 !== 0 : /[bcdfgklmnpqrtvz]/i.test(last);
  return name + (closed ? afterConsonant : afterVowel);
}
const STATUS_TEXT = { working: '답하는 중', waiting: '내 응답을 기다리는 중', queued: '차례를 기다리는 중' };

// The launch token arrives once in the address; it is kept for this window only and taken out of the address bar.
const TOKEN = (() => {
  const url = new URL(location.href);
  const given = url.searchParams.get('t');
  if (given) { sessionStorage.setItem('moyeotalk-token', given); history.replaceState(null, '', url.pathname); }
  return sessionStorage.getItem('moyeotalk-token') ?? '';
})();

async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, { method, headers: { Authorization: `Bearer ${TOKEN}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error('모여톡과 연결이 끊겼습니다. 프로그램을 다시 실행해 주세요.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '요청을 처리하지 못했습니다.');
  return data;
}
/** One stretch of recorded speech goes to the speech program on this PC; what comes back is what it heard. */
async function hear(wav) {
  const res = await fetch('/api/speech', { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'audio/wav' }, body: wav });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '받아 적지 못했습니다.');
  return data.text ?? '';
}
function toast(text, kind = '') {
  const el = h('div', { class: `toast ${kind}` }, text);
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 5000 : 2600);
}
const guard = (fn) => async (...args) => { try { return await fn(...args); } catch (e) { toast(e.message, 'error'); } };

// Theme changes leave the draft, scroll position and open approval forms untouched.
const themeSwitch = $('#theme-switch');
let savedTheme = document.documentElement.dataset.theme;
let writingTheme = false;
function showTheme(theme) {
  document.documentElement.dataset.theme = theme;
  for (const radio of themeSwitch.elements) radio.checked = radio.value === theme;
}
function syncTheme(theme) {
  savedTheme = theme ?? 'system';
  if (!writingTheme) showTheme(savedTheme);
}
showTheme(savedTheme);
themeSwitch.addEventListener('change', async (event) => {
  showTheme(event.target.value);
  if (writingTheme) return;
  writingTheme = true;
  try {
    // Keyboard navigation can move through all three choices before a save completes.
    while (savedTheme !== document.documentElement.dataset.theme) {
      const theme = document.documentElement.dataset.theme;
      await api('PATCH', '/api/theme', { theme });
      savedTheme = theme;
    }
  } catch {
    showTheme(savedTheme);
    toast('테마를 저장하지 못했습니다. 모여톡을 다시 열고 시도해 주세요.', 'error');
  } finally { writingTheme = false; }
});

const timeOf = (ms) => new Date(ms).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
const dayOf = (ms) => new Date(ms).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const shortTime = (ms) => (sameDay(ms, Date.now()) ? timeOf(ms) : new Date(ms).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' }));

// ---------- state ----------
const state = {
  agents: [],
  rooms: [],
  manualRoomOrder: false,
  speech: { available: false }, // true where this PC has its own speech program, so no sound leaves it
  current: null, // room id
  messages: [], // of the current room, oldest first
  hasMore: false,
  drawer: false,
  setup: null, // the "get your AIs ready" screen: null = show it only while no AI is ready, true = shown, false = put away
  help: false, // the "how to use" screen
  guideHistory: [], // Return points for AI readiness and help, cleared on entering a room.
  moreAi: false, // whether the optional AIs are unfolded on that screen
  usage: {}, // agent id -> how much of its plan is used, as the server last read it
  avatars: {}, // agent id -> the picture the user chose for it (a data: address); none means its drawn face
  models: {}, // agent id -> the models it offers, or 'loading'; fetched the first time a room's settings are opened
};
const agentOf = (id) => state.agents.find((a) => a.id === id);
const agentName = (id) => (id === 'user' ? '나' : agentOf(id)?.name ?? id);
const room = () => state.rooms.find((r) => r.id === state.current);
const memberNames = (r) => r.members.map(agentName);

/** What is inside an AI's profile square: the picture the user chose, else its drawn picture, else two letters. */
function face(id) {
  const photo = state.avatars[id];
  if (photo) return h('img', { src: photo, alt: '' });
  if (FACES[id]) return h('span', { class: 'face', html: `<svg viewBox="0 0 40 40" aria-hidden="true">${FACES[id]}</svg>` });
  return look(id)[1];
}
function avatar(id, { size = '', status = '', off = false } = {}) {
  return h('span', { class: `avatar ${size} ${off ? 'off' : ''}`, style: `--c:${look(id)[0]}`, dataset: { agent: id, ...(status ? { status } : {}) }, title: agentName(id) }, face(id));
}
/** A picture was changed or removed: every profile square on screen is redrawn in place, so nothing being typed is lost. */
function showAvatars(avatars) {
  state.avatars = avatars ?? {};
  for (const el of document.querySelectorAll('.avatar[data-agent]')) fill(el, face(el.dataset.agent));
}
/** Cuts the middle square out of a picture file and shrinks it, so what is stored is small and always the same shape. */
async function squarePicture(file) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('PNG, JPG, WebP 그림을 골라 주세요.');
  if (file.size > 30 * 1024 * 1024) throw new Error('그림 파일이 너무 큽니다. 30MB보다 작은 그림을 골라 주세요.');
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error('이 파일은 그림으로 열 수 없습니다. 다른 그림을 골라 주세요.'); }
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
  canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256);
  bitmap.close?.();
  // WebP keeps transparency and stays small; a browser that cannot write it falls back to PNG, then JPEG.
  for (const [type, quality] of [['image/webp', 0.9], ['image/png'], ['image/jpeg', 0.85]]) {
    const data = canvas.toDataURL(type, quality);
    if (data.startsWith(`data:${type};`) && data.length < 330_000) return data;
  }
  throw new Error('그림을 줄이지 못했습니다. 다른 그림을 골라 주세요.');
}
function openPhoto(id) {
  modal((close) => {
    const error = h('div', { class: 'form-error', role: 'alert' });
    const picker = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true });
    const choose = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => picker.click() }, '사진 고르기');
    const reset = h('button', { class: 'btn btn-line', type: 'button' }, '기본 그림으로');
    const busy = (on) => { choose.disabled = reset.disabled = on; };
    const run = async (work) => {
      error.textContent = '';
      busy(true);
      try { showAvatars((await work()).avatars); reset.hidden = !state.avatars[id]; } catch (e) { error.textContent = e.message; } finally { busy(false); }
    };
    picker.addEventListener('change', () => {
      const file = picker.files[0];
      picker.value = ''; // so choosing the same file again still counts as a change
      if (file) run(async () => api('PUT', `/api/agents/${id}/avatar`, { image: await squarePicture(file) }));
    });
    reset.addEventListener('click', () => run(() => api('DELETE', `/api/agents/${id}/avatar`)));
    reset.hidden = !state.avatars[id];
    return h('div', { class: 'modal modal-narrow', role: 'dialog', 'aria-modal': 'true', 'aria-label': `${agentName(id)} 프로필 사진` },
      h('div', { class: 'modal-head' }, h('h3', {}, `${agentName(id)} 프로필 사진`), h('p', {}, '고른 그림의 가운데를 정사각형으로 잘라 씁니다. 그림은 이 PC에만 저장되고, 모든 대화방에 똑같이 보입니다.')),
      h('div', { class: 'photo-preview' }, avatar(id, { size: 'huge' }), error, picker),
      h('div', { class: 'modal-foot' }, reset, h('span', { style: 'flex:1' }), h('button', { class: 'btn btn-line', type: 'button', onclick: close }, '닫기'), choose));
  });
}
function cluster(r) {
  const ids = r.members.slice(0, 4);
  return h('span', { class: 'cluster', dataset: { n: ids.length > 2 ? 'many' : String(ids.length) } }, ids.map((id) => avatar(id, { status: r.status[id] })));
}

// ---------- how much of each AI's plan is left ----------
const leftOf = (w) => Math.max(0, Math.min(100, 100 - w.usedPercent));
/** The window closest to running out is the one that will stop the AI first. */
const tightest = (usage) => (usage?.available && usage.windows.length ? usage.windows.reduce((a, b) => (leftOf(b) < leftOf(a) ? b : a)) : null);
const lowText = (left) => (left <= 10 ? '거의 다 썼습니다' : left <= 25 ? '얼마 남지 않았습니다' : '');
function resetText(ms) {
  if (!ms) return '';
  const when = new Date(ms);
  const time = when.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  return `${sameDay(ms, Date.now()) ? time : `${when.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })} ${time}`}에 다시 채워집니다`;
}
/** A thin bar showing what is left. It takes the AI's own colour; a low amount is also said in words, never by colour alone. */
function meter(agentId, w) {
  const left = leftOf(w);
  return h('span', { class: 'meter', style: `--c:${look(agentId)[0]}`, role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(left)), 'aria-label': `${agentName(agentId)} ${w.label} 남은 양` },
    h('span', { class: 'meter-fill', style: `width:${left}%` }));
}
function renderUsageList() {
  const rows = state.agents.filter(isReady).map((a) => [a, tightest(state.usage[a.id])]).filter(([, w]) => w);
  const list = $('#usage-list');
  list.hidden = !rows.length;
  fill(list, rows.map(([a, w]) => {
    const left = Math.round(leftOf(w));
    const all = state.usage[a.id].windows.map((x) => `${x.label}: ${Math.round(leftOf(x))}% 남음${x.resetsAt ? `, ${resetText(x.resetsAt)}` : ''}`).join('\n');
    return h('button', { class: 'usage-row', type: 'button', title: all, onclick: openSetup },
      h('span', { class: 'usage-name' }, a.name), meter(a.id, w),
      h('span', { class: `usage-left ${left <= 25 ? 'low' : ''}` }, `${left}% 남음`));
  }));
}
function usageBlock(a) {
  const usage = state.usage[a.id];
  if (!a.capabilities?.usage || !usage) return null;
  if (!usage.available) return h('p', { class: 'setup-note' }, `남은 사용량: ${usage.reason || '확인할 수 없습니다'}`);
  return h('div', { class: 'usage-block' },
    h('h4', {}, '남은 사용량'),
    usage.windows.map((w) => {
      const left = Math.round(leftOf(w));
      return h('div', { class: 'usage-line' },
        h('span', { class: 'usage-label' }, w.label), meter(a.id, w),
        h('span', { class: 'usage-figure' }, h('strong', {}, `${left}%`), ' 남음', lowText(left) && h('span', { class: 'low' }, ` (${lowText(left)})`)),
        w.resetsAt && h('span', { class: 'usage-reset' }, resetText(w.resetsAt)));
    }));
}

// ---------- models and reasoning effort, per AI in a room ----------
const EFFORT_NAMES = { none: '없음', minimal: '최소', low: '낮음', medium: '보통', high: '높음', xhigh: '매우 높음', max: '최대', ultra: '울트라' };
/** The models an AI offers; asked once, the first time they are needed. Returns null while the answer is on its way. */
function modelsOf(agentId) {
  const known = state.models[agentId];
  if (Array.isArray(known) || known === 'failed') return known;
  if (!known) {
    state.models[agentId] = 'loading';
    // An empty list is an answer too ("could not be read"), kept as a failure so the person can ask again instead of the page asking in a loop.
    api('GET', `/api/agents/${agentId}/models`).then(({ models }) => { state.models[agentId] = models?.length ? models : 'failed'; }, () => { state.models[agentId] = 'failed'; }).finally(renderDrawer);
  }
  return null;
}
function modelPicker(r, agentId) {
  if (!agentOf(agentId)?.capabilities?.models) return null;
  const models = modelsOf(agentId);
  if (!models) return h('div', { class: 'member-settings' }, h('span', { class: 'person-note' }, '모델 목록을 불러오는 중…'));
  if (models === 'failed') {
    return h('div', { class: 'member-settings' },
      h('span', { class: 'person-note' }, '모델 목록을 불러오지 못했습니다.'),
      h('button', { class: 'btn btn-quiet btn-small', type: 'button', onclick: () => { delete state.models[agentId]; renderDrawer(); } }, '다시 시도'));
  }
  const chosen = r.settings?.[agentId] ?? { model: null, effort: null };
  const usual = models.find((m) => m.isDefault);
  const efforts = (models.find((m) => m.id === chosen.model) ?? usual)?.efforts ?? [];
  // The choice is made: let go of the list, so the redraw that follows the save is not held back for it.
  const save = async (body, picker) => {
    document.activeElement?.blur?.();
    for (const list of picker.querySelectorAll('select')) list.disabled = true; // one change at a time
    try {
      upsertRoom((await api('PATCH', `/api/rooms/${r.id}/members/${agentId}`, body)).room);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      renderDrawer(); // on failure this puts the lists back to what is actually saved
    }
  };
  const option = (value, text, current) => h('option', { value, selected: (current ?? '') === value }, text);
  return h('div', { class: 'member-settings' },
    h('label', {}, h('span', {}, '모델'),
      h('select', { class: 'select', onchange: (e) => {
        const model = e.target.value || null;
        const offered = (models.find((m) => m.id === model) ?? usual)?.efforts ?? [];
        // An effort the newly chosen model does not offer goes back to that model's own default.
        save({ model, effort: offered.some((x) => x.id === chosen.effort) ? chosen.effort : null }, e.target.closest('.member-settings'));
      } },
        option('', usual ? `AI 기본 설정 (${usual.name})` : 'AI 기본 설정', chosen.model),
        models.map((m) => option(m.id, m.name, chosen.model)))),
    efforts.length ? h('label', {}, h('span', {}, '추론 강도'),
      h('select', { class: 'select', onchange: (e) => save({ model: chosen.model, effort: e.target.value || null }, e.target.closest('.member-settings')) },
        option('', 'AI 기본 설정', chosen.effort),
        efforts.map((x) => option(x.id, EFFORT_NAMES[x.id] ?? x.id, chosen.effort)))) : null);
}

// ---------- sidebar ----------
const roomList = $('#room-list');
function applyRoomOrder({ ids, manual }) {
  const rank = new Map(ids.map((id, i) => [id, i]));
  state.manualRoomOrder = manual;
  state.rooms.sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1));
  renderRooms();
}
const saveRoomOrder = guard(async ids => {
  const order = await api('PATCH', '/api/room-order', { ids });
  applyRoomOrder(order);
});
const draggingRoom = bindRoomOrder(roomList, { save: saveRoomOrder, redraw: renderRooms });
$('#room-sort-reset').addEventListener('click', () => saveRoomOrder(null));

function renderRooms() {
  if (draggingRoom()) return;
  const list = roomList;
  const focused = document.activeElement?.dataset.roomId;
  const sortable = state.rooms.length > 1;
  $('#room-sort').hidden = !sortable;
  $('#room-sort-mode').textContent = state.manualRoomOrder ? '직접 정한 순서' : '최근 대화순';
  $('#room-sort-hint').hidden = state.manualRoomOrder;
  $('#room-sort-reset').hidden = !state.manualRoomOrder;
  if (!state.rooms.length) {
    fill(list, h('p', { class: 'list-empty' }, '아직 대화방이 없습니다.'));
  } else {
    fill(list, ...state.rooms.map((r) => {
      const busy = Object.entries(r.status).find(([, s]) => s === 'waiting') ?? Object.entries(r.status).find(([, s]) => s === 'working');
      let preview = h('span', { class: 'room-preview' }, r.last ? `${r.last.sender === 'user' ? '' : `${agentName(r.last.sender)}: `}${r.last.text}` : '대화를 시작해 보세요');
      if (busy) preview = h('span', { class: `room-preview ${busy[1] === 'waiting' ? 'needs-you' : 'live'}` }, busy[1] === 'waiting' ? `${josa(agentName(busy[0]), '이', '가')} 내 응답을 기다려요` : `${josa(agentName(busy[0]), '이', '가')} 답하는 중…`);
      return h('button', { class: 'room-item', type: 'button', dataset: { roomId: r.id },
        'aria-keyshortcuts': sortable ? 'Alt+ArrowUp Alt+ArrowDown' : null,
        'aria-current': r.id === state.current ? 'true' : null, onclick: () => openRoom(r.id) },
        cluster(r),
        h('span', { class: 'room-text' },
          h('span', { class: 'room-top' }, h('span', { class: 'room-name' }, r.name), r.last && h('span', { class: 'room-time' }, shortTime(r.last.at))),
          h('span', { class: 'room-bottom' }, preview, r.unread > 0 && r.id !== state.current && h('span', { class: 'badge' }, r.unread > 99 ? '99+' : r.unread))),
        sortable && h('span', { class: 'room-grip', 'aria-hidden': 'true', title: '끌어서 순서 변경 · Alt + ↑ 또는 ↓' }));
    }));
    if (focused) list.querySelector('[data-room-id="' + CSS.escape(focused) + '"]')?.focus({ preventScroll: true });
  }
  const ready = state.agents.filter(isReady);
  fill($('#agent-summary'), ...ready.slice(0, 5).map((a) => avatar(a.id, { size: 'small' })), h('span', {}, ready.length ? `AI ${ready.length}개 준비됨` : '준비된 AI 없음'));
  $('#setup-open').dataset.attention = String(state.agents.some((a) => !a.setup?.optional && !isReady(a)));
  renderUsageList();
  const unread = state.rooms.reduce((n, r) => n + (r.id === state.current ? 0 : r.unread), 0);
  document.title = unread ? `(${unread}) 모여톡` : '모여톡';
}

// ---------- chat: skeleton ----------
function renderMain() {
  releaseMicrophone();
  dictation = null;
  const r = room();
  const main = $('#main');
  if (r) { state.setup = false; state.help = false; }
  else if (state.setup === null && state.agents.length && !state.agents.some(isReady)) state.setup = true; // first run: lead with the guide
  $('#app').dataset.view = r || state.setup || state.help ? 'chat' : 'list';
  $('#help-open').setAttribute('aria-current', String(!r && state.help));
  $('#setup-open').setAttribute('aria-current', String(!r && state.setup));
  if (!r && state.help) {
    renderHelp(main);
    renderDrawer();
    return;
  }
  if (!r && state.setup) {
    renderSetup(main);
    renderDrawer();
    return;
  }
  if (!r) {
    const ready = state.agents.filter(isReady);
    fill(main, h('div', { class: 'welcome' }, h('div', { class: 'welcome-box' },
      h('div', { class: 'table-scene', dataset: { n: String(Math.min((ready.length ? ready : state.agents).length, 3)) } }, (ready.length ? ready : state.agents).slice(0, 3).map((a) => avatar(a.id)), h('span', { class: 'avatar seat-you' }, '나')),
      h('h2', {}, ready.length ? 'AI들을 한자리에 모아 보세요' : '이 PC에서 AI 프로그램을 찾지 못했습니다'),
      h('p', {}, ready.length
        ? `${josa(ready.map((a) => a.name).join(', '), '을', '를')} 초대할 수 있습니다. 방을 만들어 일을 맡기고, 승인도 그 방에서 처리하세요.`
        : '모여톡은 이 PC에 설치된 AI 프로그램과 대화합니다. 무엇을 설치하고 어떻게 로그인하는지 차례대로 알려 드립니다.'),
      h('div', { class: 'row', style: 'justify-content:center' },
        ready.length ? h('button', { class: 'btn btn-primary', type: 'button', onclick: openNewRoom }, '새 대화방 만들기')
          : h('button', { class: 'btn btn-primary', type: 'button', onclick: openSetup }, 'AI 준비하기'),
        h('button', { class: 'btn btn-line', type: 'button', onclick: openHelp }, '무엇을 맡길 수 있나요?')))));
    renderDrawer();
    return;
  }
  const input = h('textarea', { id: 'input', rows: 1, placeholder: '메시지 입력 (이름을 부르면 그 AI만 답변, Shift+Enter로 줄바꿈)', 'aria-label': '메시지', oninput: onInput, onkeydown: onKey });
  const voice = voiceControls(input);
  dictation = voice.controller;
  fill(main, 
    h('header', { class: 'chat-head', id: 'chat-head' }),
    h('div', { class: 'scroll-wrap' },
      h('div', { class: 'messages', id: 'messages', onscroll: onScroll }),
      h('button', { class: 'jump', id: 'jump', type: 'button', hidden: true, onclick: () => scrollDown(true) }, '새 메시지 보기')),
    h('div', { class: 'typing', id: 'typing' }),
    voice.status,
    h('form', { class: 'composer', onsubmit: (e) => { e.preventDefault(); sendMessage(); } },
      h('div', { class: 'mention-menu', id: 'mention-menu', hidden: true }),
      input, voice.button,
      h('button', { class: 'btn btn-primary', id: 'send', type: 'submit', disabled: true, 'aria-label': '보내기', style: 'width:40px;padding:0;border-radius:12px' }, icon('send'))));
  renderHead();
  renderMessages();
  renderTyping();
  renderDrawer();
  input.value = drafts.get(r.id) ?? '';
  if (input.value) onInput({ target: input });
  input.focus();
}

// ---------- getting the AIs ready ----------
const STEPS = [['install', '설치'], ['login', '로그인'], ['ready', '준비 완료']];
const STEP_PILL = { install: '설치가 필요합니다', login: '로그인이 필요합니다', ready: '준비 완료' };
/** Stepping out of a room to another screen keeps what was being typed there. */
function leaveRoom() {
  const typed = $('#input');
  if (typed && state.current) drafts.set(state.current, typed.value);
  state.current = null;
  state.drawer = false;
}
// A usage row, the AI readiness button and an installation link all open the same page.
// Refreshing it or selecting another AI there must not replace the way back.
function openGuide(page, newRoom) {
  if (state[page] && !newRoom) return;
  const from = { newRoom, roomId: state.current, drawer: state.drawer, drawerTop: $('#drawer').scrollTop,
    setup: Boolean(state.setup), help: state.help, top: $('.setup')?.scrollTop ?? 0 };
  const input = $('#input');
  if (input) {
    from.selection = [input.selectionStart, input.selectionEnd, input.selectionDirection];
    const messages = $('#messages');
    if (messages.scrollHeight - messages.scrollTop - messages.clientHeight > 1) {
      const top = messages.getBoundingClientRect().top;
      const first = [...messages.querySelectorAll('[data-seq]')].find(el => el.getBoundingClientRect().bottom > top);
      if (first) from.anchor = { seq: Number(first.dataset.seq), offset: first.getBoundingClientRect().top - top };
    }
  }
  state.guideHistory.push(from);
  leaveRoom();
  state.help = page === 'help';
  state.setup = page === 'setup';
  renderRooms();
  renderMain();
  $('.guide-back')?.focus({ preventScroll: true });
}
function closeGuide() {
  const opener = state.help ? $('#help-open') : $('#setup-open');
  const from = state.guideHistory.pop();
  state.help = from?.help ?? false;
  state.setup = from?.setup ?? false;
  if (from?.roomId && state.rooms.some(r => r.id === from.roomId)) {
    openRoom(from.roomId, from);
  } else {
    renderRooms();
    renderMain();
    const guide = $('.setup');
    if (guide) guide.scrollTop = from?.top ?? 0;
    ($('.guide-back') ?? opener).focus({ preventScroll: true });
  }
  if (from?.newRoom) showNewRoom(from.newRoom);
}
function openSetup({ newRoom } = {}) {
  openGuide('setup', newRoom);
  recheck({ quiet: true });
}
let checking = false;
let checkedAt = 0;
/** Looks again for installed AIs. Says so when one has just become ready, which is the moment the person is waiting for. */
async function recheck({ quiet = false } = {}) {
  if (checking) return;
  checking = true;
  checkedAt = Date.now();
  if (!state.current && state.setup) renderMain(); // show "checking" on the button right away
  const before = new Set(state.agents.filter(isReady).map((a) => a.id));
  try {
    const { agents } = await api('POST', '/api/agents/rescan');
    state.agents = agents;
    const fresh = agents.filter((a) => isReady(a) && !before.has(a.id));
    if (fresh.length) toast(`${josa(fresh.map((a) => a.name).join(', '), '이', '가')} 준비됐습니다`);
    else if (!quiet) toast(agents.some(isReady) ? '달라진 것이 없습니다' : '아직 준비된 AI가 없습니다');
  } catch (e) {
    if (!quiet) toast(e.message, 'error');
  } finally {
    checking = false;
    renderRooms();
    if (!state.current) renderMain();
  }
}
function setupCard(a) {
  const step = stepOf(a);
  const guide = a.setup;
  const at = STEPS.findIndex(([key]) => key === step);
  const list = (lines) => (lines?.length ? h('ol', { class: 'guide' }, lines.map((line) => h('li', {}, line))) : null);
  const signIn = (kind) => h('button', { class: `btn ${kind}`, type: 'button', onclick: guard(async () => { await api('POST', `/api/agents/${a.id}/login`); toast('로그인 창을 열었습니다. 로그인을 마치고 돌아와 주세요'); }) }, '로그인 창 열기');
  let body;
  if (step === 'install' && guide) {
    body = [
      list(guide.install.steps),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-primary', type: 'button', onclick: guard(async () => { await api('POST', `/api/agents/${a.id}/install-page`); toast('브라우저에서 설치 페이지를 열었습니다'); }) }, guide.install.label || '공식 설치 페이지 열기'),
        h('span', { class: 'site' }, new URL(guide.install.url).hostname)),
      guide.account && h('p', { class: 'setup-note' }, guide.account),
    ];
  } else if (step === 'login' && guide) {
    body = [
      list(guide.login.steps),
      guide.login.canOpen && h('div', { class: 'row' }, signIn('btn-primary')),
      guide.account && h('p', { class: 'setup-note' }, guide.account),
    ];
  } else {
    const facts = [a.version && `버전 ${a.version}`, step === 'ready' ? '대화방에 초대할 수 있습니다' : a.note].filter(Boolean).join(' · ');
    body = [
      h('p', { class: 'setup-note' }, facts),
      guide?.loginUnknown && h('p', { class: 'setup-note' }, '로그인되어 있는지는 확인하지 못했습니다. 초대했는데 답이 오지 않으면 로그인이 필요한 것일 수 있습니다.'),
      guide?.loginUnknown && guide.login.canOpen && h('div', { class: 'row' }, signIn('btn-line btn-small')),
      a.capabilities && !a.capabilities.approvals && a.kind !== 'fake' && h('p', { class: 'setup-note' }, '이 AI는 승인 카드 없이 자체 설정대로 동작합니다.'),
      step === 'ready' && usageBlock(a),
    ];
  }
  return h('section', { class: 'setup-card', style: `--c:${look(a.id)[0]}`, dataset: { step } },
    h('div', { class: 'setup-top' },
      avatar(a.id, { off: step !== 'ready' }),
      h('h3', {}, a.name),
      h('span', { class: 'pill' }, STEP_PILL[step])),
    h('ol', { class: 'steps', 'aria-label': `${a.name} 준비 단계` }, STEPS.map(([key, label], i) =>
      h('li', { class: step === 'ready' || i < at ? 'done' : i === at ? 'now' : '', 'aria-current': i === at && step !== 'ready' ? 'step' : null }, label))),
    h('div', { class: 'setup-body' }, body));
}
// Both guides keep the same way back in view, even after a status refresh.
function renderGuide(main, page, title, intro, ...content) {
  const top = main.querySelector(`.setup.${page}`)?.scrollTop ?? 0;
  const refocus = document.activeElement?.classList.contains('guide-back');
  const back = h('button', { id: page === 'help' ? 'help-back' : 'setup-back', class: 'btn btn-line guide-back',
    type: 'button', 'aria-label': '뒤로 가기', 'aria-keyshortcuts': 'Escape', title: '뒤로 가기 (Esc)', onclick: closeGuide },
    icon('arrowLeft'), h('span', {}, '뒤로'));
  const view = h('div', { class: `setup ${page}` }, h('div', { class: 'setup-inner' },
    h('header', { class: 'setup-bar' }, back, h('h2', {}, title)),
    h('p', { class: 'setup-lead' }, intro), ...content));
  fill(main, view);
  view.scrollTop = top;
  if (refocus) back.focus({ preventScroll: true });
}
function renderSetup(main) {
  const anyReady = state.agents.some(isReady);
  // The AIs people usually start with come first; the rest stay folded unless one of them is already here.
  const lead = state.agents.filter((a) => !a.setup?.optional || a.installed);
  const more = state.agents.filter((a) => a.setup?.optional && !a.installed);
  const waiting = state.agents.some((a) => !a.setup?.optional && !isReady(a));
  renderGuide(main, 'readiness', anyReady ? 'AI 준비 상태' : '먼저 AI를 준비해 주세요',
    anyReady
      ? '준비된 AI는 바로 대화방에 초대할 수 있습니다. 다른 AI를 더 쓰려면 아래 안내를 따라 주세요.'
      : '모여톡은 이 PC에 설치된 AI 프로그램과 대화합니다. 아래에서 하나만 준비해도 시작할 수 있습니다.',
    lead.map(setupCard),
    more.length ? h('details', { class: 'more-ai', open: state.moreAi, ontoggle: (e) => { state.moreAi = e.target.open; } },
      h('summary', {}, `다른 AI도 초대할 수 있습니다 (${more.map((a) => a.name).join(', ')})`),
      more.map(setupCard)) : null,
    h('footer', { class: 'setup-foot' },
      h('div', { class: 'row' },
        anyReady && h('button', { class: 'btn btn-primary', type: 'button', onclick: openNewRoom }, state.rooms.length ? '새 대화방 만들기' : '첫 대화방 만들기'),
        h('button', { class: `btn ${anyReady ? 'btn-line' : 'btn-primary'}`, type: 'button', disabled: checking, onclick: () => recheck() }, checking ? '확인하는 중…' : '다시 확인'),
        anyReady && h('button', { class: 'btn btn-quiet', type: 'button', onclick: guard(async (e) => {
          e.target.disabled = true;
          try { state.usage = (await api('POST', '/api/usage/refresh')).usage; toast('남은 사용량을 다시 읽었습니다'); } finally { renderRooms(); if (!state.current && state.setup) renderMain(); }
        }) }, '사용량 새로 읽기')),
      waiting && h('p', { class: 'setup-note' }, '설치나 로그인을 마치고 이 창으로 돌아오면 자동으로 다시 확인합니다. 그래도 바뀌지 않으면 모여톡을 닫았다가 다시 실행해 주세요.')));
}

// ---------- how to use: what a room can do, and what each part of the screen is for ----------
function openHelp() {
  openGuide('help');
}
const MARKS = { yes: '됩니다', some: '조건이 있습니다', no: '안 됩니다' };
/** One piece of the guide. The words live in help.js; this only decides how each kind of piece looks. */
function helpBlock(b) {
  if (b.p) return h('p', { class: 'help-p' }, b.p);
  if (b.note) return h('p', { class: 'help-note' }, b.note);
  if (b.say) return h('figure', { class: 'help-say' }, h('figcaption', {}, b.label ?? '이렇게 말해 보세요'), b.say.map((line) => h('blockquote', {}, line)));
  if (b.steps) return h('ol', { class: 'help-steps' }, b.steps.map((line) => h('li', {}, line)));
  if (b.terms) return h('dl', { class: 'help-terms' }, b.terms.flatMap(([name, text]) => [h('dt', {}, name), h('dd', {}, text)]));
  if (b.list) return h('ul', { class: 'help-list' }, b.list.map((line) => h('li', {}, line)));
  if (b.group) {
    return h('section', { class: 'help-group', dataset: { mark: b.mark } },
      h('h4', {}, h('span', { class: 'help-mark', title: MARKS[b.mark] }, icon(b.mark, 14)), b.group, h('span', { class: 'help-when' }, b.when)),
      h('ul', {}, b.items.map(([what, more]) => h('li', {}, h('strong', {}, what), more ? h('span', {}, more) : null))));
  }
  return null;
}
function renderHelp(main) {
  renderGuide(main, 'help', HELP.title, HELP.lead,
    h('nav', { class: 'help-nav', 'aria-label': '안내 목차' }, HELP.sections.map((s) =>
      h('button', { type: 'button', onclick: () => $(`#help-${s.id}`)?.scrollIntoView({ block: 'start' }) }, s.title))),
    HELP.sections.map((s) => h('section', { class: 'help-section', id: `help-${s.id}` }, h('h3', {}, s.title), s.blocks.map(helpBlock))));
}

function renderHead() {
  const r = room();
  const head = $('#chat-head');
  if (!r || !head) return;
  fill(head, 
    h('button', { class: 'icon-btn back', type: 'button', 'aria-label': '대화방 목록', onclick: () => { leaveRoom(); renderRooms(); renderMain(); } }, icon('back')),
    h('div', { class: 'seats' }, r.members.map((id) => avatar(id, { status: r.status[id] }))),
    h('div', { class: 'chat-title' },
      h('h2', {}, r.name),
      h('div', { class: 'chat-sub' }, `${r.members.length ? memberNames(r).join(', ') : '멤버 없음'} · ${MODES[r.permissionMode][0]}`)),
    h('button', { class: 'icon-btn', type: 'button', title: '작업 폴더 열기', 'aria-label': '작업 폴더 열기', onclick: guard(() => api('POST', `/api/rooms/${r.id}/open-folder`)) }, icon('folder')),
    h('button', { class: 'icon-btn', type: 'button', title: '멤버와 설정', 'aria-label': '멤버와 설정', 'aria-pressed': String(state.drawer), onclick: () => { state.drawer = !state.drawer; renderHead(); renderDrawer(); } }, icon('people')));
}

function renderTyping() {
  const r = room();
  const el = $('#typing');
  if (!r || !el) return;
  const active = r.members.filter((id) => r.status[id] && r.status[id] !== 'idle');
  if (!active.length) return fill(el, );
  const lead = active.find((id) => r.status[id] === 'waiting') ?? active.find((id) => r.status[id] === 'working') ?? active[0];
  const others = active.filter((id) => id !== lead && r.status[id] === 'queued');
  fill(el, 
    r.status[lead] === 'working' ? h('span', { class: 'dots', style: `--c:${look(lead)[0]}` }, h('i'), h('i'), h('i')) : null,
    h('span', {}, `${josa(agentName(lead), '이', '가')} ${STATUS_TEXT[r.status[lead]]}${others.length ? ` · 다음 차례 ${others.map(agentName).join(', ')}` : ''}`),
    h('button', { class: 'btn btn-line btn-small', type: 'button', style: 'margin-left:auto', onclick: guard(() => api('POST', `/api/rooms/${r.id}/stop`)) }, '멈추기'));
}

// ---------- chat: messages ----------
const isRow = (m) => m.kind !== 'system';
function groupFlags(i) {
  const m = state.messages[i];
  const prev = state.messages[i - 1];
  const next = state.messages[i + 1];
  const joins = (a, b) => a && b && isRow(a) && isRow(b) && a.sender === b.sender && sameDay(a.createdAt, b.createdAt);
  return { first: !joins(prev, m), last: !joins(m, next) };
}

function bubbleHtml(m) {
  const names = [...(room()?.members.map(agentName) ?? []), '모두', '전체'];
  return renderMarkdown(m.text, names);
}

function workView(m, open) {
  const items = m.meta.items ?? [];
  const running = items.filter((i) => i.status === 'started').length;
  const label = running ? `${items.find((i) => i.status === 'started').title}` : `작업 ${items.length}개 완료`;
  return h('details', { class: 'work', open },
    h('summary', {}, label, items.length > 1 && running ? ` 외 ${items.length - 1}개` : ''),
    h('ul', {}, items.map((i) => h('li', { dataset: { status: i.status } }, h('span', { class: 'dot' }),
      h('div', { style: 'min-width:0;flex:1' }, i.title + (i.status === 'failed' ? ' (실패)' : ''), i.detail ? h('pre', {}, i.detail) : null)))));
}

const RESULT = { allow: ['허용했습니다', 'yes'], allowSession: ['이번 세션 동안 허용했습니다', 'yes'], deny: ['거절했습니다', 'no'], expired: ['응답하기 전에 작업이 끝났습니다', ''], answered: ['답을 보냈습니다', 'yes'] };

function approvalView(m) {
  const { cardId, title, detail, canAllowSession, state: st, by } = m.meta;
  const answer = (value) => guard(() => api('POST', `/api/rooms/${m.roomId}/cards/${encodeURIComponent(cardId)}`, { answer: value }));
  return h('div', { class: 'card', dataset: { state: st } },
    h('div', { class: 'card-head' }, st === 'pending' ? `${josa(agentName(m.sender), '이', '가')} 승인을 요청했습니다` : '승인 요청'),
    h('div', { class: 'card-body' }, h('div', { class: 'card-title' }, title),
      // Once answered, the long detail folds away so the conversation stays readable.
      !detail ? null : st === 'pending' ? h('pre', { class: 'card-detail' }, detail) : h('details', { class: 'card-more' }, h('summary', {}, '요청 내용 보기'), h('pre', { class: 'card-detail' }, detail))),
    st === 'pending'
      ? h('div', { class: 'card-actions' },
        h('button', { class: 'btn btn-ok btn-small', type: 'button', onclick: answer('allow') }, '허용'),
        canAllowSession ? h('button', { class: 'btn btn-line btn-small', type: 'button', onclick: answer('allowSession') }, '이번 세션 동안 허용') : null,
        h('button', { class: 'btn btn-danger btn-small', type: 'button', onclick: answer('deny') }, '거절'))
      : h('div', { class: `card-result ${RESULT[st]?.[1] ?? ''}` }, by === 'auto' ? '방 권한 설정에 따라 자동으로 거절했습니다' : by === 'agent' && st === 'deny' ? '요청이 취소되었습니다' : RESULT[st]?.[0] ?? st));
}

function questionView(m) {
  const { cardId, questions, state: st, answers } = m.meta;
  if (st !== 'pending') {
    return h('div', { class: 'card', dataset: { state: st } },
      h('div', { class: 'card-head' }, '질문'),
      h('div', { class: 'card-body' }, questions.map((q) => h('div', { class: 'q-block' }, h('div', { class: 'card-title' }, q.text),
        answers?.[q.id] ? h('div', { class: 'card-result yes', style: 'padding:4px 0 0' }, [].concat(answers[q.id]).join(', ')) : null))),
      st === 'expired' ? h('div', { class: 'card-result' }, RESULT.expired[0]) : null);
  }
  const form = h('form', { class: 'card', dataset: { state: st }, onsubmit: guard(async (e) => {
    e.preventDefault();
    const result = {};
    for (const q of questions) {
      const picked = [...form.querySelectorAll(`[name="${CSS.escape(q.id)}"]:checked`)].map((i) => i.value);
      const free = form.querySelector(`[data-free="${CSS.escape(q.id)}"]`).value.trim();
      // One answer per single-choice question: what the user typed wins over a picked option.
      const all = !free ? picked : q.multiSelect ? [...picked, free] : [free];
      if (!all.length) throw new Error('모든 질문에 답을 고르거나 적어 주세요.');
      result[q.id] = all;
    }
    await api('POST', `/api/rooms/${m.roomId}/cards/${encodeURIComponent(cardId)}`, { answer: result });
  }) },
  h('div', { class: 'card-head' }, `${josa(agentName(m.sender), '이', '가')} 물어봅니다`),
  h('div', { class: 'card-body' }, questions.map((q) => h('div', { class: 'q-block' },
    h('div', { class: 'card-title' }, q.text),
    h('div', { class: 'q-options' }, (q.options ?? []).map((o) => h('label', { class: 'q-option' },
      h('input', { type: q.multiSelect ? 'checkbox' : 'radio', name: q.id, value: o.label, onchange: () => { if (!q.multiSelect) form.querySelector(`[data-free="${CSS.escape(q.id)}"]`).value = ''; } }),
      h('span', {}, o.label, o.description ? h('small', {}, o.description) : null)))),
    h('input', { class: 'q-free', type: 'text', placeholder: q.options?.length ? '다른 답 직접 입력' : '답 입력', dataset: { free: q.id }, oninput: (e) => { if (!q.multiSelect && e.target.value.trim()) form.querySelectorAll(`[name="${CSS.escape(q.id)}"]`).forEach((i) => { i.checked = false; }); } })))),
  h('div', { class: 'card-actions' }, h('button', { class: 'btn btn-primary btn-small', type: 'submit' }, '답 보내기')));
  return form;
}

function messageNode(m, i, old) {
  if (m.kind === 'system') return h('div', { class: 'notice', dataset: { seq: m.seq } }, h('span', {}, m.text));
  const { first, last } = groupFlags(i);
  const mine = m.sender === 'user';
  let content;
  if (m.kind === 'activity') content = workView(m, old?.querySelector('details')?.open ?? false);
  else if (m.kind === 'approval') content = approvalView(m);
  else if (m.kind === 'question') content = questionView(m);
  else {
    content = h('div', { class: `bubble md ${m.status === 'interrupted' || m.status === 'failed' ? 'stopped' : ''} ${m.status === 'streaming' ? 'caret' : ''}`, html: bubbleHtml(m) || (m.status === 'streaming' ? '' : '&nbsp;') });
  }
  return h('div', { class: `msg ${mine ? 'mine' : ''} ${first ? 'first' : ''} ${last ? 'last' : ''}`, dataset: { seq: m.seq } },
    mine ? null : avatar(m.sender),
    h('div', { class: 'msg-body' },
      mine ? null : h('div', { class: 'msg-name', style: `--c:${look(m.sender)[0]}` }, agentName(m.sender)),
      h('div', { class: 'msg-row' }, content, h('span', { class: 'msg-time' }, timeOf(m.createdAt))),
      m.status === 'interrupted' ? h('div', { class: 'bubble-note' }, '중간에 멈췄습니다') : null));
}

const nodeOf = (seq) => $(`#messages [data-seq="${seq}"]`);
const nearBottom = () => { const el = $('#messages'); return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 90; };
function scrollDown(force) {
  const el = $('#messages');
  if (!el) return;
  if (force || nearBottom()) { el.scrollTop = el.scrollHeight; $('#jump').hidden = true; }
}

function renderMessages() {
  const el = $('#messages');
  if (!el) return;
  const nodes = [];
  state.messages.forEach((m, i) => {
    if (i === 0 || !sameDay(state.messages[i - 1].createdAt, m.createdAt)) nodes.push(h('div', { class: 'day' }, h('span', {}, dayOf(m.createdAt))));
    nodes.push(messageNode(m, i));
  });
  fill(el, ...nodes);
  el.scrollTop = el.scrollHeight;
}
/** Redraws one message (and its neighbours' grouping) without touching the rest of the list. */
/** Updates only a message's place in its group. Rebuilding it would wipe a form the user is filling in. */
function regroup(i, node = state.messages[i] && nodeOf(state.messages[i].seq)) {
  if (!node?.classList.contains('msg')) return;
  const { first, last } = groupFlags(i);
  node.classList.toggle('first', first);
  node.classList.toggle('last', last);
}
function refresh(i) {
  for (const j of [i - 1, i, i + 1]) {
    const m = state.messages[j];
    const old = m && nodeOf(m.seq);
    if (!old) continue;
    if (j === i) old.replaceWith(messageNode(m, j, old));
    else regroup(j, old);
  }
}

function onMessageNew(m) {
  const r = state.rooms.find((x) => x.id === m.roomId);
  if (m.roomId !== state.current) return;
  if (state.messages.some((x) => x.seq === m.seq)) return;
  const stick = nearBottom() || m.sender === 'user';
  const prev = state.messages.at(-1);
  state.messages.push(m);
  const el = $('#messages');
  if (!prev || !sameDay(prev.createdAt, m.createdAt)) el.append(h('div', { class: 'day' }, h('span', {}, dayOf(m.createdAt))));
  el.append(messageNode(m, state.messages.length - 1));
  regroup(state.messages.length - 2);
  if (stick) scrollDown(true); else $('#jump').hidden = false;
  if (r && m.sender !== 'user') markRead();
}
function onMessageUpdate(m) {
  if (m.roomId !== state.current) return;
  const i = state.messages.findIndex((x) => x.seq === m.seq);
  if (i < 0) return;
  const stick = nearBottom();
  state.messages[i] = m;
  refresh(i);
  if (stick) scrollDown(true);
}
function onMessageDelete({ roomId, seq }) {
  if (roomId !== state.current) return;
  const i = state.messages.findIndex((x) => x.seq === seq);
  if (i < 0) return;
  nodeOf(seq)?.remove();
  state.messages.splice(i, 1);
  regroup(i - 1);
  regroup(i);
}
const pendingPaint = new Set();
function onMessageDelta({ roomId, seq, text }) {
  if (roomId !== state.current) return;
  const m = state.messages.find((x) => x.seq === seq);
  if (!m) return;
  m.text += text;
  if (pendingPaint.has(seq)) return;
  pendingPaint.add(seq);
  setTimeout(() => {
    pendingPaint.delete(seq);
    // Look the message up again: the finished text may have replaced it while this was waiting.
    const now = state.messages.find((x) => x.seq === seq);
    const bubble = nodeOf(seq)?.querySelector('.bubble');
    if (!bubble || now?.status !== 'streaming') return;
    const stick = nearBottom();
    bubble.innerHTML = bubbleHtml(now);
    if (stick) scrollDown(true);
  }, 70);
}

let loadingOlder = false;
async function onScroll(event) {
  const el = event.currentTarget;
  if (el !== $('#messages')) return;
  if (nearBottom()) $('#jump').hidden = true;
  if (el.scrollTop > 80 || !state.hasMore || loadingOlder || !state.messages.length) return;
  loadingOlder = true;
  try {
    const roomId = state.current;
    const { messages } = await api('GET', `/api/rooms/${roomId}/messages?before=${state.messages[0].seq}&limit=80`);
    if (el !== $('#messages')) return;
    state.hasMore = messages.length === 80;
    const before = el.scrollHeight;
    state.messages = [...messages, ...state.messages];
    renderMessages();
    el.scrollTop = el.scrollHeight - before;
  } catch (e) { toast(e.message, 'error'); } finally { loadingOlder = false; }
}

let readTimer = null;
function markRead() {
  if (!state.current || document.hidden) return;
  clearTimeout(readTimer);
  const id = state.current;
  readTimer = setTimeout(() => api('POST', `/api/rooms/${id}/read`).catch(() => {}), 400);
}

const drafts = new Map(); // room id -> text typed but not sent
async function loadMessages(id, anchor) {
  const el = $('#messages');
  const { messages } = await api('GET', `/api/rooms/${id}/messages?limit=80`);
  if (el !== $('#messages')) return;
  // A reader may have paged back past the latest 80 messages before opening the guide.
  let hasMore = messages.length === 80;
  while (anchor && hasMore && messages[0].seq > anchor.seq) {
    const older = await api('GET', `/api/rooms/${id}/messages?before=${messages[0].seq}&limit=80`);
    if (el !== $('#messages')) return;
    messages.unshift(...older.messages);
    hasMore = older.messages.length === 80;
  }
  // Anything that arrived while loading is already on screen; the loaded history goes in front of it.
  const loaded = new Set(messages.map((m) => m.seq));
  state.messages = [...messages, ...state.messages.filter((m) => !loaded.has(m.seq))];
  state.hasMore = hasMore;
  renderMessages();
  const first = anchor && nodeOf(anchor.seq);
  if (first) {
    el.scrollTop += first.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset;
    $('#jump').hidden = nearBottom();
  }
  markRead();
}
const openRoom = guard(async (id, from) => {
  const typed = $('#input');
  if (typed && state.current) drafts.set(state.current, typed.value);
  state.guideHistory.length = 0;
  if (from) state.drawer = from.drawer;
  state.current = id;
  state.messages = [];
  state.hasMore = false;
  renderRooms();
  renderMain(); // the message box belongs to the new room from this moment, so nothing typed can go to the wrong one
  if (from?.selection) $('#input').setSelectionRange(...from.selection);
  if (from?.drawer) $('#drawer').scrollTop = from.drawerTop;
  await loadMessages(id, from?.anchor);
});

// ---------- composer ----------
let mention = null; // { start, items, index }
let dictation = null;
let voiceIntroduced = false;

// Also release the microphone before any future spoken playback. Never restart it automatically.
function releaseMicrophone(options) {
  dictation?.release(options);
}

// The browser asks "may this window use the microphone?" in a small box of its own at the top left of the window,
// where it is easy to miss. While that question is open, the middle of the window says where to look.
let micGuide = null;
function hideMicGuide() {
  clearTimeout(micGuide?.timer);
  micGuide?.el?.remove();
  micGuide = null;
}
function showMicGuide(onCancel) {
  hideMicGuide();
  const guide = micGuide = {};
  const show = () => {
    if (micGuide !== guide) return;
    guide.el = h('div', { class: 'overlay mic-guide' },
      h('div', { class: 'modal modal-narrow', role: 'alertdialog', 'aria-label': '마이크 허용' },
        h('div', { class: 'modal-head' },
          h('div', { class: 'mic-guide-arrow', 'aria-hidden': 'true' }, icon('pointer', 44)),
          h('h3', {}, '창 왼쪽 위에서 "허용"을 눌러 주세요'),
          h('p', {}, '이 창의 왼쪽 위에 마이크를 써도 되는지 묻는 작은 창이 떠 있습니다. 거기서 "허용"을 누르면 바로 듣기 시작합니다.'),
          h('p', {}, '계속 허용하는 쪽을 고르면 다음부터는 묻지 않습니다.')),
        h('div', { class: 'modal-foot' }, h('button', { class: 'btn btn-line', type: 'button', onclick: onCancel }, '음성 입력 취소'))));
    $('#modal-root').append(guide.el);
  };
  // Already allowed: listening starts within a moment and there is nothing to point at.
  const late = () => { guide.timer = setTimeout(show, 700); };
  const asked = navigator.permissions?.query?.({ name: 'microphone' });
  if (asked) asked.then((p) => { if (p.state === 'prompt') show(); else if (p.state !== 'granted') late(); }, late); else late();
}

function voiceControls(input) {
  const label = h('span', { role: 'status' });
  const cancel = h('button', { type: 'button', onclick: () => {
    controller.cancel();
    status.hidden = true;
    input.focus();
  } }, '취소');
  const status = h('div', { id: 'voice-status', class: 'voice-status', hidden: true }, label, cancel);
  const button = h('button', { type: 'button', class: 'icon-btn voice-button', id: 'mic', title: '음성 입력',
    'aria-label': '음성 입력', 'aria-pressed': 'false', onclick: toggle }, icon('mic', 22));
  const messages = {
    starting: '마이크 연결 중… 창 왼쪽 위에 허용할지 묻는 창이 뜨면 "허용"을 눌러 주세요.',
    listening: `듣는 중 · 틀린 글은 바로 고쳐도 돼요. 완료를 누르거나 ${QUIET_MS / 1000}초간 말이 없으면 꺼져요.`,
    stopping: '마이크를 끄고 마지막 말을 정리하고 있어요…',
  };
  // With a speech program on this PC, the sound is written down here; otherwise the browser's own recognition is used.
  const local = state.speech.available;
  const controller = createDictation(input, (phase, error) => {
    if (phase === 'starting') showMicGuide(() => { controller.cancel(); status.hidden = true; input.focus(); });
    else hideMicGuide();
    resizeInput(input);
    $('#send').disabled = controller.active || !input.value.trim();
    if (controller.active) input.scrollTop = input.scrollHeight;
    if (status.dataset.phase === phase && !error) return;
    status.dataset.phase = phase;
    status.hidden = !controller.active && !error;
    label.textContent = error ? error + ' 입력창에서 Windows 키와 H를 함께 눌러도 받아쓸 수 있어요.' : messages[phase] ?? '';
    cancel.textContent = error ? '닫기' : '취소';
    button.disabled = phase === 'stopping';
    button.title = controller.active ? '음성 입력 완료' : '음성 입력';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', String(controller.active));
    fill(button, ...(controller.active ? [icon('stop', 16), '완료'] : [icon('mic', 22)]));
  }, local ? createWhisperRecognition({ transcribe: hear }) : undefined);
  function begin() {
    if (!input.isConnected || dictation !== controller) return;
    closeMention();
    input.focus();
    if (local) api('POST', '/api/speech/warm').catch(() => {}); // the model loads while the user takes a breath
    controller.start();
  }
  function toggle() {
    if (controller.active) {
      controller.stop();
      input.focus();
    } else if (voiceIntroduced || !controller.supported) begin();
    else modal(close => h('div', { class: 'modal modal-narrow', role: 'dialog', 'aria-modal': 'true', 'aria-label': '음성 입력' },
      h('div', { class: 'modal-head' }, h('h3', {}, '마이크로 입력하기'),
        h('p', {}, '기본 마이크로 한국어를 받아씁니다. 스피커에서 나오는 다른 목소리도 들어갈 수 있으니 글을 확인한 뒤 직접 보내세요.'),
        h('p', {}, '처음에는 창 왼쪽 위에 마이크를 허용할지 묻는 작은 창이 뜹니다. 거기서 "허용"을 눌러야 시작됩니다.'),
        h('p', {}, `완료를 누르거나 ${QUIET_MS / 1000}초 동안 말이 없으면 꺼집니다. 한 번에 최대 ${MAX_LISTEN_MS / 60000}분까지 들을 수 있습니다.`),
        h('p', {}, local
          ? '말한 소리는 이 PC에 설치된 음성 인식 프로그램이 받아 적습니다. 인터넷으로 보내지 않고, 저장하지도 않습니다.'
          : 'Edge에서는 음성이 Microsoft의 온라인 음성 인식 서비스로 전송됩니다. 다른 브라우저도 온라인 서비스를 쓸 수 있습니다. 모여톡은 음성 파일을 저장하지 않습니다.')),
      h('div', { class: 'modal-foot' },
        h('button', { class: 'btn btn-line', type: 'button', onclick: close }, '취소'),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { close(); voiceIntroduced = true; begin(); } }, icon('mic', 18), '음성 입력 시작'))));
  }
  return { controller, button, status };
}

const warmed = new Map(); // room id -> when its AIs were last told to start up
/** Typing means a message is coming: the room's AIs start up meanwhile, so the answer does not wait for that. */
function warmUp() {
  const id = state.current;
  if (!id || Date.now() - (warmed.get(id) ?? 0) < 60_000) return;
  warmed.set(id, Date.now());
  api('POST', `/api/rooms/${id}/warm`).catch(() => {}); // only a head start; the message works without it
}
function resizeInput(el) {
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
}
function onInput(e) {
  const el = e.target;
  resizeInput(el);
  if (dictation?.active) return;
  $('#voice-status').hidden = true;
  $('#send').disabled = !el.value.trim();
  // Restoring a draft (including dictated text) is not a new typing gesture.
  if (e.type === 'input' && el.value.trim()) warmUp();
  const m = /(^|\s)@([^\s@]*)$/.exec(el.value.slice(0, el.selectionStart));
  const r = room();
  if (!m || !r) return closeMention();
  const q = m[2].toLowerCase();
  const items = [...r.members.map((id) => ({ id, name: agentName(id) })), ...(r.members.length > 1 ? [{ id: null, name: '모두' }] : [])].filter((x) => x.name.toLowerCase().startsWith(q));
  if (!items.length) return closeMention();
  mention = { start: el.selectionStart - m[2].length, items, index: 0 };
  drawMention();
}
function drawMention() {
  const menu = $('#mention-menu');
  menu.hidden = false;
  fill(menu, ...mention.items.map((x, i) => h('button', { type: 'button', role: 'option', 'aria-selected': String(i === mention.index), onmousedown: (e) => { e.preventDefault(); pickMention(i); } },
    x.id ? avatar(x.id, { size: 'small' }) : h('span', { class: 'avatar small', style: '--c:var(--mine)' }, '모두'), x.name)));
}
function closeMention() { mention = null; const menu = $('#mention-menu'); if (menu) menu.hidden = true; }
function pickMention(i) {
  const el = $('#input');
  const name = mention.items[i].name;
  el.value = `${el.value.slice(0, mention.start)}${name} ${el.value.slice(el.selectionStart)}`;
  const pos = mention.start + name.length + 1;
  el.setSelectionRange(pos, pos);
  closeMention();
  el.focus();
}
function onKey(e) {
  // Holding Enter to finish dictation must not also send the resulting draft.
  if (e.key === 'Enter' && e.repeat && !e.shiftKey) { e.preventDefault(); return; }
  if (dictation?.active) {
    if (e.key === 'Enter') { e.preventDefault(); dictation.stop(); }
    return;
  }
  if (mention) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); mention.index = (mention.index + (e.key === 'ArrowDown' ? 1 : -1) + mention.items.length) % mention.items.length; return drawMention(); }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return pickMention(mention.index); }
    if (e.key === 'Escape') { e.preventDefault(); return closeMention(); }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(); }
}
const sendMessage = guard(async () => {
  if (dictation?.active) return;
  const el = $('#input');
  const text = el.value.trim();
  const roomId = state.current;
  if (!text || !roomId) return;
  el.value = '';
  drafts.delete(roomId);
  el.style.height = 'auto';
  $('#send').disabled = true;
  closeMention();
  try {
    await api('POST', `/api/rooms/${roomId}/messages`, { text });
  } catch (e) {
    // Nothing is lost when sending fails: the text goes back in front of whatever was typed since,
    // or into the room's saved draft when the person has stepped out of the room meanwhile.
    const box = state.current === roomId ? $('#input') : null;
    const rest = box ? box.value : drafts.get(roomId);
    const back = [text, rest].filter(Boolean).join('\n');
    if (box) { releaseMicrophone(); box.value = back; onInput({ target: box }); } else drafts.set(roomId, back);
    throw e;
  }
});

// ---------- drawer: members and room settings ----------
function renderDrawer() {
  const r = room();
  const drawer = $('#drawer');
  drawer.hidden = !r || !state.drawer;
  if (drawer.hidden) return;
  // Redrawing would snap shut a list the person is choosing from; the next update draws the settled state.
  if (drawer.contains(document.activeElement) && document.activeElement.tagName === 'SELECT') { drawer.dataset.stale = 'true'; return; }
  delete drawer.dataset.stale;
  const others = state.agents.filter((a) => !r.members.includes(a.id));
  const change = (body) => guard(() => api('PATCH', `/api/rooms/${r.id}`, body));
  const nameInput = h('input', { class: 'input', value: r.name, maxlength: 60, 'aria-label': '대화방 이름', onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); }, onblur: (e) => { const v = e.target.value.trim(); if (v && v !== r.name) change({ name: v })(); else e.target.value = r.name; } });

  fill(drawer, 
    h('div', { class: 'drawer-head' }, h('h3', {}, '대화방 정보'), h('button', { class: 'icon-btn', type: 'button', 'aria-label': '닫기', onclick: () => { state.drawer = false; renderHead(); renderDrawer(); } }, icon('close'))),
    h('div', { class: 'section' },
      h('h4', {}, `멤버 ${r.members.length + 1}명`),
      h('div', { class: 'person' }, h('span', { class: 'avatar', style: '--c:var(--mine)' }, '나'), h('div', { class: 'person-text' }, h('div', { class: 'person-name' }, '나'), h('div', { class: 'person-note' }, '방장'))),
      r.members.flatMap((id) => [h('div', { class: 'person' },
        h('button', { class: 'avatar-btn', type: 'button', title: '프로필 사진 바꾸기', 'aria-label': `${agentName(id)} 프로필 사진 바꾸기`, onclick: () => openPhoto(id) }, avatar(id, { status: r.status[id] }), h('span', { class: 'avatar-edit' }, icon('camera', 11))),
        h('div', { class: 'person-text' }, h('div', { class: 'person-name' }, agentName(id)), h('div', { class: 'person-note' }, STATUS_TEXT[r.status[id]] ?? (agentOf(id)?.version ? `버전 ${agentOf(id).version}` : ''))),
        h('button', { class: 'btn btn-quiet btn-small', type: 'button', onclick: guard(() => api('DELETE', `/api/rooms/${r.id}/members/${id}`)) }, '내보내기')),
      modelPicker(r, id)])),
    others.length ? h('div', { class: 'section' },
      h('h4', {}, '초대할 수 있는 AI'),
      others.map((a) => h('div', { class: 'person' }, avatar(a.id, { off: !isReady(a) }),
        h('div', { class: 'person-text' }, h('div', { class: 'person-name' }, a.name), h('div', { class: 'person-note' }, agentNote(a))),
        isReady(a) ? h('button', { class: 'btn btn-line btn-small', type: 'button', onclick: guard(() => api('POST', `/api/rooms/${r.id}/members`, { agentId: a.id })) }, '초대') : h('button', { class: 'btn btn-quiet btn-small', type: 'button', onclick: openSetup }, a.installed ? '로그인 안내' : '설치 안내')))) : null,
    h('div', { class: 'section' },
      h('h4', {}, '대화방 이름'), nameInput),
    h('div', { class: 'section' },
      h('h4', {}, '작업 폴더'),
      h('div', { class: 'path' }, r.cwd),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-line btn-small', type: 'button', onclick: guard(() => api('POST', `/api/rooms/${r.id}/open-folder`)) }, '폴더 열기'),
        h('button', { class: 'btn btn-line btn-small', type: 'button', onclick: guard(async () => { const { path } = await api('POST', '/api/pick-folder'); if (path) await api('PATCH', `/api/rooms/${r.id}`, { cwd: path }); }) }, '다른 폴더로 바꾸기'))),
    h('div', { class: 'section' },
      h('h4', {}, 'AI가 할 수 있는 일'),
      Object.entries(MODES).map(([mode, [title, text]]) => h('label', { class: 'choice' },
        h('input', { type: 'radio', name: 'mode', value: mode, checked: r.permissionMode === mode, onchange: change({ permissionMode: mode }) }),
        h('span', {}, h('strong', {}, title), h('small', {}, text))))),
    h('div', { class: 'section' },
      h('button', { class: 'btn btn-danger', type: 'button', style: 'width:100%', onclick: () => confirmDelete(r) }, '대화방 삭제')));
}

// ---------- modals ----------
function modal(build) {
  releaseMicrophone();
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onEsc); };
  const onEsc = (e) => { if (e.key === 'Escape') close(); };
  const overlay = h('div', { class: 'overlay', onmousedown: (e) => { if (e.target === overlay) close(); } });
  overlay.append(build(close));
  document.addEventListener('keydown', onEsc);
  $('#modal-root').append(overlay);
  overlay.querySelector('input, button')?.focus();
  return close;
}

function confirmDelete(r) {
  modal((close) => h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'modal-head' }, h('h3', {}, `"${r.name}" 대화방을 삭제할까요?`), h('p', {}, '대화 내용이 지워지고 되돌릴 수 없습니다. 작업 폴더의 파일은 그대로 남습니다.')),
    h('div', { class: 'modal-foot' },
      h('button', { class: 'btn btn-line', type: 'button', onclick: close }, '취소'),
      h('button', { class: 'btn btn-danger', type: 'button', onclick: guard(async () => { await api('DELETE', `/api/rooms/${r.id}`); close(); }) }, '대화방 삭제'))));
}

function openNewRoom() {
  showNewRoom();
}
function showNewRoom(draft) {
  let cwd = draft?.cwd ?? null;
  modal((close) => {
    const error = h('div', { class: 'form-error', role: 'alert' });
    const name = h('input', { class: 'input', name: 'name', value: draft?.name, maxlength: 60, placeholder: '예: 가계부 앱 만들기' });
    const folderText = h('div', { class: 'path', style: cwd ? null : 'font-family:inherit;font-size:14px' }, cwd ?? '방 전용 새 폴더를 자동으로 만듭니다');
    const chosen = a => draft ? draft.members.includes(a.id) : a.kind !== 'cli' && a.kind !== 'fake';
    function seeGuide() {
      const data = new FormData(form);
      close();
      openSetup({ newRoom: { cwd, name: name.value, members: data.getAll('member'), mode: data.get('newmode') } });
    }
    const form = h('form', { class: 'modal', role: 'dialog', 'aria-modal': 'true', onsubmit: async (e) => {
      e.preventDefault();
      const memberIds = [...form.querySelectorAll('[name="member"]:checked')].map((i) => i.value);
      if (!memberIds.length) { error.textContent = '초대할 AI를 한 명 이상 골라 주세요.'; return; }
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = true;
      try {
        const { room: made } = await api('POST', '/api/rooms', {
          name: name.value.trim() || `${josa(memberIds.map(agentName).join(', '), '과', '와')} 대화`,
          memberIds, cwd, permissionMode: form.querySelector('[name="newmode"]:checked').value,
        });
        close();
        upsertRoom(made);
        openRoom(made.id);
      } catch (err) { error.textContent = err.message; submit.disabled = false; }
    } },
    h('div', { class: 'modal-head' }, h('h3', {}, '새 대화방'), h('p', {}, '함께 일할 AI를 고르세요. 멤버는 나중에 초대하거나 내보낼 수 있습니다.')),
    h('div', { class: 'modal-body' },
      h('div', { class: 'field' }, h('span', {}, '초대할 AI'),
        h('div', { class: 'pick-grid' }, state.agents.map((a) => h('label', { class: `pick ${isReady(a) ? '' : 'off'}` },
          h('input', { type: 'checkbox', name: 'member', value: a.id, disabled: !isReady(a), checked: isReady(a) && chosen(a) }),
          avatar(a.id, { off: !isReady(a) }),
          h('span', { style: 'min-width:0' }, h('div', { class: 'person-name' }, a.name), h('div', { class: 'person-note' }, agentNote(a))),
          isReady(a) ? h('span', { class: 'check' }) : h('button', { class: 'btn btn-line btn-small', style: 'margin-left:auto', type: 'button', onclick: seeGuide }, a.installed ? '로그인 안내' : '설치 안내'))))),
      h('label', { class: 'field' }, h('span', {}, '대화방 이름'), name),
      h('div', { class: 'field' }, h('span', {}, '작업 폴더'), folderText,
        h('div', { class: 'row' }, h('button', { class: 'btn btn-line btn-small', type: 'button', onclick: guard(async () => { const { path } = await api('POST', '/api/pick-folder'); if (path) { cwd = path; folderText.textContent = path; folderText.style.cssText = ''; } }) }, '기존 폴더 고르기'))),
      h('div', { class: 'field' }, h('span', {}, 'AI가 할 수 있는 일'),
        Object.entries(MODES).map(([mode, [title, text]]) => h('label', { class: 'choice' },
          h('input', { type: 'radio', name: 'newmode', value: mode, checked: mode === (draft?.mode ?? 'ask') }),
          h('span', {}, h('strong', {}, title), h('small', {}, text))))),
      error),
    h('div', { class: 'modal-foot' },
      h('button', { class: 'btn btn-line', type: 'button', onclick: close }, '취소'),
      h('button', { class: 'btn btn-primary', type: 'submit' }, '대화방 만들기')));
    return form;
  });
}

// ---------- live updates ----------
function upsertRoom(r) {
  const i = state.rooms.findIndex((x) => x.id === r.id);
  if (i >= 0) state.rooms[i] = r; else state.rooms.unshift(r);
  if (!state.manualRoomOrder) state.rooms.sort((a, b) => (b.last?.at ?? b.createdAt) - (a.last?.at ?? a.createdAt));
}
async function loadState() {
  const data = await api('GET', '/api/state');
  syncTheme(data.theme);
  state.avatars = data.avatars ?? {};
  state.agents = data.agents;
  state.rooms = data.rooms;
  state.manualRoomOrder = data.manualRoomOrder;
  state.speech = data.speech ?? { available: false };
  api('GET', '/api/usage').then(({ usage }) => { state.usage = usage ?? {}; renderRooms(); if (!state.current && state.setup) renderMain(); }, () => {});
  if (state.current && !room()) { state.current = null; renderMain(); }
  renderRooms();
}

function connect() {
  const es = new EventSource(`/api/events?t=${encodeURIComponent(TOKEN)}`);
  let opened = false;
  let failures = 0;
  es.onopen = async () => {
    failures = 0;
    if (opened) { await loadState().catch(() => {}); if (state.current) await loadMessages(state.current).catch(() => {}); } // caught up after a break
    opened = true;
  };
  es.onerror = () => { if (++failures === 4) toast('모여톡과 연결이 끊겼습니다. 프로그램을 다시 실행해 주세요.', 'error'); };
  const on = (type, fn) => es.addEventListener(type, (e) => fn(JSON.parse(e.data)));
  on('theme', ({ theme }) => syncTheme(theme));
  on('room.order', applyRoomOrder);
  on('avatars', ({ avatars }) => showAvatars(avatars));
  // Looking for the AIs again may have changed what they can offer (one was just signed in), so their model lists are asked for afresh.
  on('agents', ({ agents }) => { state.agents = agents; state.models = {}; renderRooms(); if (!state.current) renderMain(); else renderDrawer(); });
  on('usage', ({ usage }) => { state.usage = usage ?? {}; renderRooms(); if (!state.current && state.setup) renderMain(); });
  on('room.update', ({ room: r }) => {
    const before = room();
    upsertRoom(r);
    renderRooms();
    if (r.id === state.current) { renderHead(); renderTyping(); renderDrawer(); if (before && before.members.join() !== r.members.join()) renderMessages(); }
  });
  on('room.status', ({ roomId, status }) => {
    const r = state.rooms.find((x) => x.id === roomId);
    if (!r) return;
    r.status = status;
    renderRooms();
    if (roomId === state.current) { renderHead(); renderTyping(); renderDrawer(); }
  });
  on('room.delete', ({ roomId }) => {
    state.rooms = state.rooms.filter((x) => x.id !== roomId);
    if (state.current === roomId) { state.current = null; state.drawer = false; renderMain(); }
    renderRooms();
  });
  on('message.new', ({ message }) => onMessageNew(message));
  on('message.update', ({ message }) => onMessageUpdate(message));
  on('message.delta', onMessageDelta);
  on('message.delete', onMessageDelete);
}

// ---------- start ----------
$('#new-room').addEventListener('click', openNewRoom);
$('#setup-open').addEventListener('click', openSetup);
$('#help-open').addEventListener('click', openHelp);
document.addEventListener('visibilitychange', () => { if (document.hidden) releaseMicrophone(); else markRead(); });
// Losing focus while the browser asks for the microphone is not the user leaving: the prompt itself takes the focus.
window.addEventListener('blur', () => releaseMicrophone({ pending: false }));
window.addEventListener('pagehide', releaseMicrophone);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && dictation?.active) { dictation.cancel(); $('#input')?.focus(); }
  if (e.key === 'Escape' && !e.repeat && !e.isComposing && (state.setup || state.help) && !$('#modal-root .overlay')) closeGuide();
});
// A settings list that was left open held back a redraw; catch up when it closes.
$('#drawer').addEventListener('focusout', () => setTimeout(() => { if ($('#drawer').dataset.stale) renderDrawer(); }, 0));
// Coming back from the browser or a sign-in window is the cue to look again; nobody should have to restart for it.
window.addEventListener('focus', () => {
  if (!state.current && state.setup && Date.now() - checkedAt > 4000 && state.agents.some((a) => !isReady(a))) recheck({ quiet: true });
});

try {
  await loadState();
  renderMain();
  connect();
} catch (e) {
  fill($('#main'), h('div', { class: 'welcome' }, h('div', { class: 'welcome-box' }, h('h2', {}, '모여톡을 시작하지 못했습니다'), h('p', {}, e.message))));
}

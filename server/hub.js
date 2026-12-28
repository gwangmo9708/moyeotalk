// The chat rooms: who is in them, whose turn it is, and what each AI gets to see.
// Adapters (docs/adapter-contract.md) talk to the AI programs; this file decides when they speak.
import fs from 'node:fs';
import path from 'node:path';
import { addressees } from './addressing.js';

export { addressees };

export const PERMISSION_MODES = ['readonly', 'ask', 'auto'];
const THEMES = ['system', 'light', 'dark'];
const MODE_TEXT = {
  readonly: '읽기 전용입니다. 파일을 고치거나 명령을 실행할 수 없으니, 필요한 변경은 말로 제안하세요.',
  ask: '파일 수정과 명령 실행은 사용자가 승인 카드에서 허용해야 진행됩니다.',
  auto: '작업 폴더 안의 파일 수정은 바로 할 수 있고, 그 밖의 작업은 사용자 승인이 필요할 수 있습니다.',
};
const CATCH_UP_MESSAGES = 80;
const CATCH_UP_CHARS = 60_000;
const PASS = /^\[\s*패스\s*\]$/;
const HANDOFF = /^@(\S+?)\s*전달\s*[:：]\s*(\S[\s\S]*)$/;

export class UserError extends Error {}

/** A name with the Korean particle that fits it (이/가, 을/를, 은/는). Latin names are judged by their last letter. */
export function josa(name, afterConsonant, afterVowel) {
  const last = name.trim().at(-1) ?? '';
  const code = last.charCodeAt(0);
  const closed = code >= 0xac00 && code <= 0xd7a3 ? (code - 0xac00) % 28 !== 0 : /[bcdfgklmnpqrtvz]/i.test(last);
  return name + (closed ? afterConsonant : afterVowel);
}

/** The folder name for a room's default workspace: readable, and safe on Windows. */
export function workspaceName(name, id) {
  const safe = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 40);
  return `${safe || '대화방'}-${id.slice(0, 6)}`;
}

/** A hand-off counts only as the last line of a reply, written "@이름 전달: 내용". */
export function parseHandoff(text, members, selfId) {
  const last = text.trimEnd().split('\n').at(-1).trim();
  const m = HANDOFF.exec(last);
  if (!m) return null;
  const target = members.find((x) => x.name.toLowerCase() === m[1].toLowerCase() || x.id.toLowerCase() === m[1].toLowerCase());
  return target && target.id !== selfId ? target.id : null;
}

export function createHub({ db, config, adapters, log = () => {}, onTurnEnd = () => {} }) {
  const byId = new Map(adapters.map((a) => [a.id, a]));
  const listeners = new Set();
  // roomId -> { queue: [{ agentId, by: 'user' | 'ai' }], current, sessions, turnsSinceUser, pumping }
  const runtimes = new Map();
  const deleting = new Set(); // rooms on their way out: nothing new may start in them
  let agents = []; // detection results, refreshed by rescan()

  const emit = (type, payload) => { for (const fn of listeners) fn(type, payload); };
  const nameOf = (id) => (id === 'user' ? '사용자' : byId.get(id)?.name ?? id);
  const rt = (roomId) => {
    if (!runtimes.has(roomId)) runtimes.set(roomId, { queue: [], current: null, sessions: new Map(), turnsSinceUser: 0, pumping: false });
    return runtimes.get(roomId);
  };
  const needRoom = (roomId) => {
    const room = db.getRoom(roomId);
    if (!room || deleting.has(roomId)) throw new UserError('대화방을 찾을 수 없습니다.');
    return room;
  };
  const memberInfos = (roomId) => db.activeMembers(roomId).map((m) => ({ id: m.agentId, name: nameOf(m.agentId) }));

  function statuses(roomId) {
    const r = runtimes.get(roomId);
    return Object.fromEntries(db.activeMembers(roomId).map((m) => {
      const cur = r?.current?.agentId === m.agentId ? r.current : null;
      return [m.agentId, cur ? (cur.waiting.size ? 'waiting' : 'working') : r?.queue.some((q) => q.agentId === m.agentId) ? 'queued' : 'idle'];
    }));
  }
  function roomView(room) {
    const last = db.lastMessage(room.id);
    return {
      ...room,
      members: db.activeMembers(room.id).map((m) => m.agentId),
      // Per AI in this room: the chosen model and reasoning effort, null where the AI's own setting applies.
      settings: Object.fromEntries(db.activeMembers(room.id).map((m) => [m.agentId, { model: m.model, effort: m.effort }])),
      status: statuses(room.id),
      last: last && { sender: last.sender, kind: last.kind, text: last.kind === 'text' ? last.text.slice(0, 120) : last.meta.title ?? '질문이 있습니다', at: last.createdAt },
      unread: db.unreadCount(room.id, room.lastReadSeq),
    };
  }
  const pushRoom = (roomId) => { const room = db.getRoom(roomId); if (room) emit('room.update', { room: roomView(room) }); };
  const pushStatus = (roomId) => emit('room.status', { roomId, status: statuses(roomId) });
  function say(roomId, message) {
    const saved = db.addMessage({ roomId, ...message });
    emit('message.new', { message: saved });
    return saved;
  }
  const notice = (roomId, text) => say(roomId, { sender: 'system', kind: 'system', text });
  function patch(seq, changes) {
    const saved = db.updateMessage(seq, changes);
    if (saved) emit('message.update', { message: saved });
    return saved;
  }

  // ---- what an AI is told ----

  function instructionsFor(room, agentId) {
    return [
      `당신은 "모여톡"이라는 그룹 채팅 프로그램의 대화방 "${room.name}"에 초대된 AI 멤버 "${nameOf(agentId)}"입니다.`,
      '- 방에는 사용자(방장)와 다른 AI 멤버들이 있습니다. 새 메시지는 "이름: 내용" 형태로 묶여 전달되고, 참여자 목록도 함께 옵니다.',
      '- 당신의 답은 방 전체에 그대로 보입니다. 답 앞에 자기 이름을 붙이지 마세요.',
      '- 채팅방답게 짧고 분명하게, 사용자가 쓰는 언어로 답하세요. 긴 결과물은 작업 폴더에 파일로 만들고 경로를 알려 주세요.',
      `- 작업 폴더: ${room.cwd}`,
      `- 권한: ${MODE_TEXT[room.permissionMode]}`,
      '- 사용자가 정해야 할 일은 추측하지 말고 물어보세요.',
      '- 다른 AI에게 일을 넘길 때만, 답의 맨 마지막 줄에 정확히 "@이름 전달: 넘길 내용" 형식으로 쓰세요. 이 형식일 때만 그 AI가 호출됩니다.',
      '- 사용자가 이름을 불러 지목한 AI만 차례를 받습니다. 차례가 왔는데 사용자가 분명히 다른 AI에게만 한 말이면 "[패스]"라고만 답하세요.',
      '- 다른 AI가 이미 충분히 답했고 덧붙일 말이 없을 때도 "[패스]"라고만 답하세요.',
      '- 다른 AI의 의견에 무조건 동의하지 말고, 문제가 보이면 근거와 함께 말하세요.',
    ].join('\n');
  }

  /** Everything said since this member last listened, plus the highest message number included. */
  function promptFor(room, member) {
    const fresh = db.messagesAfter(room.id, member.deliveredSeq)
      .filter((m) => m.sender !== member.agentId && (m.kind === 'system' || (m.kind === 'text' && m.status !== 'streaming' && m.text.trim())));
    if (!fresh.some((m) => m.kind === 'text')) return null;
    // Someone invited late, or back after a long absence, gets the recent part of the room, not all of it.
    let recent = fresh.slice(-CATCH_UP_MESSAGES);
    let size = 0;
    for (let i = recent.length - 1; i >= 0; i--) {
      size += recent[i].text.length;
      if (size > CATCH_UP_CHARS && i < recent.length - 1) { recent = recent.slice(i + 1); break; }
    }
    const lines = recent.map((m) => (m.kind === 'system' ? `(안내) ${m.text}` : `${nameOf(m.sender)}: ${m.text}`));
    if (recent.length < fresh.length) lines.unshift(`(안내) 이전 메시지 ${fresh.length - recent.length}개는 생략했습니다.`);
    const who = ['사용자', ...memberInfos(room.id).map((m) => m.name)].join(', ');
    return {
      upTo: fresh.at(-1).seq,
      text: `[모여톡 "${room.name}" 대화방 · 참여자: ${who}]\n\n${lines.join('\n\n')}\n\n(${nameOf(member.agentId)}님 차례입니다.)`,
    };
  }

  // ---- turns ----

  function sessionFor(room, member) {
    const r = rt(room.id);
    const cached = r.sessions.get(member.agentId);
    // A session is made for one folder, one permission mode, one model and one effort; a change to any of them takes
    // effect here, at the start of the AI's next turn, by resuming its conversation in a fresh session.
    if (cached && cached.mode === room.permissionMode && cached.cwd === room.cwd && cached.model === member.model && cached.effort === member.effort) return cached;
    const entry = { mode: room.permissionMode, cwd: room.cwd, model: member.model, effort: member.effort, onEvent: () => {} };
    // The old session must let go of the conversation before the new one resumes it; a session that will not stop is not waited on forever.
    // Settings changed twice in a row: the newest session also waits for whatever the one before it was still waiting for.
    if (cached) entry.handover = Promise.all([cached.handover, Promise.race([cached.session.stop().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 5000).unref?.())])]);
    entry.session = byId.get(member.agentId).createSession({
      roomId: room.id,
      cwd: room.cwd,
      permissionMode: room.permissionMode,
      resumeId: member.resumeId ?? undefined,
      model: member.model ?? undefined,
      effort: member.effort ?? undefined,
      instructions: instructionsFor(room, member.agentId),
      onEvent: (ev) => entry.onEvent(ev),
    });
    r.sessions.set(member.agentId, entry);
    return entry;
  }

  /**
   * Gets AIs ready to answer before it is their turn: the program started, the conversation open, nothing said.
   * Starting up is the slowest part of a first answer, and it can happen while the user types or another AI talks.
   */
  function getReady(room, agentIds) {
    if (!fs.existsSync(room.cwd)) return;
    const speaking = runtimes.get(room.id)?.current?.agentId;
    for (const member of db.activeMembers(room.id)) {
      // Whoever is answering right now is left alone: if its settings were just changed, getting the new session
      // ready would end the one that is talking.
      if (member.agentId === speaking) continue;
      if (!agentIds.includes(member.agentId) || !byId.has(member.agentId)) continue;
      if (!agents.find((a) => a.id === member.agentId)?.installed) continue;
      const entry = sessionFor(room, member);
      if (typeof entry.session.prepare !== 'function') continue;
      // A head start that fails is not a failure: the turn itself starts whatever is missing and reports what goes wrong.
      Promise.resolve(entry.handover).then(() => entry.session.prepare()).catch(() => {});
    }
  }

  async function runTurn(roomId, agentId) {
    const room = db.getRoom(roomId);
    const member = room && db.activeMembers(roomId).find((m) => m.agentId === agentId);
    const adapter = byId.get(agentId);
    if (!room || !member || !adapter) return;
    if (!fs.existsSync(room.cwd)) {
      // A room's own folder is simply made again; a folder the user picked is theirs to restore or replace.
      if (path.resolve(room.cwd).startsWith(path.resolve(config.rooms) + path.sep)) fs.mkdirSync(room.cwd, { recursive: true });
      else return void notice(roomId, `작업 폴더를 찾을 수 없어 ${josa(adapter.name, '을', '를')} 부르지 못했습니다: ${room.cwd}\n"멤버와 설정"에서 다른 폴더로 바꿔 주세요.`);
    }
    const prompt = promptFor(room, member);
    if (!prompt) return;

    const r = rt(roomId);
    // bubble: the reply being typed; work: the current list of tool activity; waiting: open approval/question cards.
    const turn = { agentId, bubble: null, bubbleText: '', work: null, acts: new Map(), waiting: new Map(), texts: [], done: null, lastFlush: 0 };
    r.current = turn;
    r.turnsSinceUser += 1;
    pushStatus(roomId);

    const closeBubble = (status, text) => {
      if (text != null) turn.bubbleText = text;
      if (!turn.bubble) {
        if (text == null) return;
        turn.bubble = say(roomId, { sender: agentId, text, status });
      } else {
        patch(turn.bubble.seq, { text: turn.bubbleText, status });
      }
      if (status === 'done') turn.texts.push({ seq: turn.bubble.seq, text: turn.bubbleText });
      turn.bubble = null;
      turn.bubbleText = '';
    };

    const entry = sessionFor(room, member);
    entry.onEvent = (ev) => {
      if (r.current !== turn) return; // a late event from a turn that was stopped
      switch (ev.type) {
        case 'session':
          db.setMemberSession(roomId, agentId, ev.resumeId);
          break;
        case 'delta':
          if (!turn.bubble) { turn.bubble = say(roomId, { sender: agentId, text: '', status: 'streaming' }); turn.work = null; }
          turn.bubbleText += ev.text;
          emit('message.delta', { roomId, seq: turn.bubble.seq, text: ev.text });
          if (Date.now() - turn.lastFlush > 1500) { db.updateMessage(turn.bubble.seq, { text: turn.bubbleText }); turn.lastFlush = Date.now(); }
          break;
        case 'message':
          closeBubble('done', ev.text);
          turn.work = null;
          break;
        case 'activity': {
          // An activity keeps its place in the timeline: a later status change updates the list it started in.
          const known = turn.acts.get(ev.id);
          if (known == null && !turn.work) turn.work = say(roomId, { sender: agentId, kind: 'activity', meta: { items: [] } });
          const seq = known ?? turn.work.seq;
          turn.acts.set(ev.id, seq);
          const items = [...(db.getMessage(seq)?.meta.items ?? [])];
          const i = items.findIndex((x) => x.id === ev.id);
          // A result event may carry only the new status; keep the original title.
          if (i >= 0) items[i] = { ...items[i], status: ev.status, ...(ev.status === 'started' ? { title: ev.title, detail: ev.detail } : {}) };
          else items.push({ id: ev.id, kind: ev.kind, title: ev.title, detail: ev.detail, status: ev.status });
          const saved = patch(seq, { meta: { items } });
          if (saved && turn.work?.seq === seq) turn.work = saved;
          break;
        }
        case 'approval': {
          const card = say(roomId, { sender: agentId, kind: 'approval', meta: { cardId: ev.id, kind: ev.kind, title: ev.title, detail: ev.detail, canAllowSession: ev.canAllowSession, state: 'pending' } });
          turn.waiting.set(ev.id, card.seq);
          turn.work = null;
          pushStatus(roomId);
          pushRoom(roomId);
          break;
        }
        case 'approvalResolved': {
          if (ev.decision === 'deny' && ev.by === 'user') turn.denied = true;
          const seq = turn.waiting.get(ev.id);
          if (seq == null) break;
          turn.waiting.delete(ev.id);
          const card = db.getMessage(seq);
          if (card) patch(seq, { meta: { ...card.meta, state: ev.decision, by: ev.by } });
          pushStatus(roomId);
          break;
        }
        case 'question': {
          const card = say(roomId, { sender: agentId, kind: 'question', meta: { cardId: ev.id, questions: ev.questions, state: 'pending' } });
          turn.waiting.set(ev.id, card.seq);
          turn.work = null;
          pushStatus(roomId);
          pushRoom(roomId);
          break;
        }
        case 'error':
          log(`[${room.name}] ${adapter.name}: ${ev.message}`);
          break;
        case 'done':
          turn.done = ev;
          break;
      }
    };

    try {
      if (entry.handover) { await entry.handover; entry.handover = null; }
      // Stopped while the earlier session was still letting go: the message is not sent after all.
      if (!turn.cancelled) await entry.session.send(prompt.text);
    } catch (e) {
      turn.done = { type: 'done', status: 'failed', error: String(e?.message ?? e) };
    }
    let done = turn.done ?? { type: 'done', status: 'failed', error: '응답이 끝났다는 신호를 받지 못했습니다.' };
    // A turn the user called off stays called off, even if the AI finished a moment later.
    if (turn.cancelled) done = { type: 'done', status: 'interrupted' };
    if (!db.getRoom(roomId)) { r.current = null; return; } // the room was deleted meanwhile

    if (turn.bubble) closeBubble(done.status === 'completed' ? 'done' : done.status);
    for (const seq of turn.waiting.values()) {
      const card = db.getMessage(seq);
      if (card?.meta.state === 'pending') patch(seq, { meta: { ...card.meta, state: 'expired' } });
    }
    r.current = null;
    try { onTurnEnd(agentId); } catch { /* a listener must not break the room */ }

    if (done.status === 'failed') {
      notice(roomId, `${adapter.name}의 응답이 실패했습니다: ${done.error || '알 수 없는 오류'}`);
    } else {
      db.setMemberDelivered(roomId, agentId, prompt.upTo);
      // Some AIs simply stop when a request is refused. Silence would look like a hang, so say what happened.
      if (!turn.cancelled && !turn.texts.length) {
        notice(roomId, turn.denied
          ? `${josa(adapter.name, '이', '가')} 거절된 작업에서 멈췄습니다. 어떻게 할지 메시지로 알려 주세요.`
          : `${josa(adapter.name, '이', '가')} 답 없이 차례를 마쳤습니다.`);
      }
    }
    if (done.status === 'completed') {
      const final = turn.texts.at(-1);
      if (final && PASS.test(final.text.trim()) && turn.texts.length === 1) {
        db.deleteMessage(final.seq);
        emit('message.delete', { roomId, seq: final.seq });
      } else if (final) {
        const target = parseHandoff(final.text, memberInfos(roomId), agentId);
        if (target && !r.queue.some((q) => q.agentId === target)) r.queue.push({ agentId: target, by: 'ai' });
      }
    }
    pushStatus(roomId);
    pushRoom(roomId);
  }

  async function pump(roomId) {
    const r = rt(roomId);
    if (r.pumping) return;
    r.pumping = true;
    try {
      while (r.queue.length) {
        const next = r.queue.shift();
        // AI-to-AI hand-offs stop at the limit; turns the user asked for always run.
        if (next.by === 'ai' && r.turnsSinceUser >= config.maxAutoTurns) {
          r.queue = r.queue.filter((q) => q.by === 'user');
          notice(roomId, `AI끼리 ${config.maxAutoTurns}번 연속으로 이야기해서 잠시 멈췄습니다. 계속하려면 메시지를 보내 주세요.`);
          continue;
        }
        try { await runTurn(roomId, next.agentId); } catch (e) { log(`turn failed: ${e?.stack ?? e}`); r.current = null; }
      }
    } finally {
      r.pumping = false;
      if (runtimes.has(roomId)) pushStatus(roomId);
    }
  }

  /** Calls off a running turn at once: its open cards can no longer be answered and its hand-off will not count. */
  function cancel(turn) {
    turn.cancelled = true;
    for (const seq of turn.waiting.values()) {
      const card = db.getMessage(seq);
      if (card?.meta.state === 'pending') patch(seq, { meta: { ...card.meta, state: 'expired' } });
    }
    turn.waiting.clear();
  }
  /** Stops everything in a room. Returns null if nothing was going on, else a promise for the AI having stopped. */
  function halt(roomId) {
    const r = runtimes.get(roomId);
    if (!r || (!r.current && !r.queue.length)) return null;
    r.queue = [];
    if (!r.current) return Promise.resolve();
    const entry = r.sessions.get(r.current.agentId);
    cancel(r.current);
    return entry ? entry.session.interrupt().catch(() => {}) : Promise.resolve();
  }

  async function dropSession(roomId, agentId) {
    const r = runtimes.get(roomId);
    if (!r) return;
    r.queue = r.queue.filter((q) => q.agentId !== agentId);
    if (r.current?.agentId === agentId) cancel(r.current);
    const entry = r.sessions.get(agentId);
    r.sessions.delete(agentId);
    await entry?.session.stop().catch(() => {});
  }

  function resolveCwd(cwd) {
    const dir = path.resolve(String(cwd));
    if (!path.isAbsolute(String(cwd)) || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new UserError('작업 폴더를 찾을 수 없습니다.');
    if (path.parse(dir).root === dir) throw new UserError('드라이브 전체는 작업 폴더로 쓸 수 없습니다. 하위 폴더를 골라 주세요.');
    return dir;
  }
  function needAgent(agentId) {
    const agent = agents.find((a) => a.id === agentId);
    if (!agent || !byId.has(agentId)) throw new UserError('알 수 없는 AI입니다.');
    if (!agent.installed) throw new UserError(`${josa(agent.name, '은', '는')} 이 PC에 설치되어 있지 않습니다.`);
    return agent;
  }

  // ---- public API ----

  // A null order keeps the original most-recent-first behavior until the first move.
  const roomOrder = () => db.getSetting('roomOrder', null);
  function orderedRooms() {
    const rooms = db.listRooms();
    const ids = roomOrder();
    if (ids) {
      const rank = new Map(ids.map((id, i) => [id, i]));
      rooms.sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1));
    }
    return rooms;
  }

  return {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    theme() {
      const theme = db.getSetting('theme', 'system');
      return THEMES.includes(theme) ? theme : 'system';
    },
    setTheme(theme) {
      if (!THEMES.includes(theme)) throw new UserError('화면 테마를 다시 선택해 주세요.');
      db.setSetting('theme', theme);
      emit('theme', { theme });
    },
    agents: () => agents,
    setAgents(list) { agents = list; emit('agents', { agents }); },
    rooms: () => orderedRooms().map(roomView),
    manualRoomOrder: () => roomOrder() !== null,
    setRoomOrder(ids) {
      const recent = db.listRooms().map(r => r.id);
      if (ids !== null) {
        const remaining = new Set(recent);
        if (!Array.isArray(ids) || ids.length !== recent.length || !ids.every(id => remaining.delete(id))) {
          throw new UserError('대화방 목록이 바뀌었습니다. 순서를 다시 정해 주세요.');
        }
      }
      db.setSetting('roomOrder', ids);
      const order = { ids: ids ?? recent, manual: ids !== null };
      emit('room.order', order);
      return order;
    },
    room: (id) => roomView(needRoom(id)),
    messages: (roomId, opts) => { needRoom(roomId); return db.listMessages(roomId, opts); },
    /** True while any AI is working or waiting on the user, in any room. */
    busy: () => [...runtimes.values()].some((r) => r.current || r.queue.length),

    createRoom({ name, memberIds = [], cwd, permissionMode = 'ask' }) {
      name = String(name ?? '').trim().slice(0, 60);
      if (!name) throw new UserError('대화방 이름을 입력해 주세요.');
      if (!PERMISSION_MODES.includes(permissionMode)) throw new UserError('알 수 없는 권한 설정입니다.');
      const ids = [...new Set(memberIds)];
      if (!ids.length) throw new UserError('초대할 AI를 한 명 이상 골라 주세요.');
      ids.forEach(needAgent);
      const room = db.createRoom({ name, cwd: cwd ? resolveCwd(cwd) : '', permissionMode });
      if (!cwd) {
        const dir = path.join(config.rooms, workspaceName(name, room.id));
        fs.mkdirSync(dir, { recursive: true });
        db.updateRoom(room.id, { cwd: dir });
      }
      for (const id of ids) db.joinMember(room.id, id);
      const order = roomOrder();
      if (order) db.setSetting('roomOrder', [room.id, ...order]);
      notice(room.id, `대화방을 만들고 ${ids.map(nameOf).join(', ')}님을 초대했습니다.`);
      pushRoom(room.id);
      return roomView(db.getRoom(room.id));
    },

    updateRoom(roomId, { name, cwd, permissionMode }) {
      const room = needRoom(roomId);
      const next = {};
      if (name != null) {
        next.name = String(name).trim().slice(0, 60);
        if (!next.name) throw new UserError('대화방 이름을 입력해 주세요.');
      }
      if (cwd != null) next.cwd = resolveCwd(cwd);
      if (permissionMode != null) {
        if (!PERMISSION_MODES.includes(permissionMode)) throw new UserError('알 수 없는 권한 설정입니다.');
        next.permissionMode = permissionMode;
      }
      db.updateRoom(roomId, next);
      if (next.name && next.name !== room.name) notice(roomId, `대화방 이름을 "${next.name}"(으)로 바꿨습니다.`);
      if (next.cwd && next.cwd !== room.cwd) notice(roomId, `작업 폴더를 ${next.cwd}(으)로 바꿨습니다.`);
      if (next.permissionMode && next.permissionMode !== room.permissionMode) {
        notice(roomId, `권한을 바꿨습니다: ${MODE_TEXT[next.permissionMode]}`);
      }
      // Work started under the old rules must not finish under them: stop it, and close its approval cards.
      const rulesChanged = (next.cwd && next.cwd !== room.cwd) || (next.permissionMode && next.permissionMode !== room.permissionMode);
      if (rulesChanged && halt(roomId)) notice(roomId, '설정이 바뀌어 진행 중이던 작업을 멈췄습니다. 이어서 하려면 메시지를 보내 주세요.');
      pushRoom(roomId);
      return roomView(db.getRoom(roomId));
    },

    async deleteRoom(roomId) {
      needRoom(roomId);
      deleting.add(roomId); // from here on the room takes no messages, so nothing new can start in it
      try {
        const r = runtimes.get(roomId);
        if (r) {
          halt(roomId);
          await Promise.all([...r.sessions.values()].map((e) => e.session.stop().catch(() => {})));
          for (let i = 0; i < 100 && r.pumping; i++) await new Promise((done) => setTimeout(done, 30));
          runtimes.delete(roomId);
        }
        db.deleteRoom(roomId);
        const order = roomOrder();
        if (order) db.setSetting('roomOrder', order.filter(id => id !== roomId));
      } finally {
        deleting.delete(roomId);
      }
      emit('room.delete', { roomId });
    },

    markRead(roomId) {
      needRoom(roomId);
      db.updateRoom(roomId, { lastReadSeq: db.maxSeq(roomId) });
      pushRoom(roomId);
    },

    invite(roomId, agentId) {
      needRoom(roomId);
      const agent = needAgent(agentId);
      if (!db.joinMember(roomId, agentId)) throw new UserError(`${agent.name}님은 이미 이 방에 있습니다.`);
      notice(roomId, `${agent.name}님을 초대했습니다. 최근 대화를 읽고 참여합니다.`);
      pushRoom(roomId);
    },

    /**
     * Chooses the model and reasoning effort one AI uses in one room; null means the AI's own setting.
     * The caller has already checked the values against that AI's own list and passes the names to show.
     */
    setMemberModel(roomId, agentId, { model = null, effort = null } = {}, { modelName, effortName } = {}) {
      needRoom(roomId);
      const member = db.activeMembers(roomId).find((m) => m.agentId === agentId);
      if (!member) throw new UserError('이 방의 멤버가 아닙니다.');
      for (const value of [model, effort]) {
        if (value !== null && (typeof value !== 'string' || !/^[\w.:\-[\]/]{1,80}$/.test(value))) throw new UserError('고를 수 없는 값입니다.');
      }
      if (member.model === model && member.effort === effort) return;
      db.setMemberModel(roomId, agentId, { model, effort });
      notice(roomId, `${nameOf(agentId)}의 설정을 바꿨습니다. 모델은 ${model ? modelName || model : 'AI 기본 설정'}, 추론 강도는 ${effort ? effortName || effort : 'AI 기본 설정'}입니다. 다음 답부터 적용됩니다.`);
      pushRoom(roomId);
    },

    async kick(roomId, agentId) {
      needRoom(roomId);
      if (!db.leaveMember(roomId, agentId)) throw new UserError('이 방의 멤버가 아닙니다.');
      await dropSession(roomId, agentId);
      notice(roomId, `${nameOf(agentId)}님을 내보냈습니다.`);
      pushRoom(roomId);
    },

    postMessage(roomId, text) {
      needRoom(roomId);
      text = String(text ?? '').trim();
      if (!text) throw new UserError('메시지를 입력해 주세요.');
      if (text.length > 20000) throw new UserError('메시지가 너무 깁니다. 긴 내용은 파일로 저장한 뒤 경로를 알려 주세요.');
      const members = memberInfos(roomId);
      const message = say(roomId, { sender: 'user', text });
      db.updateRoom(roomId, { lastReadSeq: message.seq });
      const r = rt(roomId);
      // The user's word comes first: pending AI-to-AI hand-offs give way, but earlier requests of the user stay queued.
      r.queue = r.queue.filter((q) => q.by === 'user');
      for (const id of addressees(text, members)) {
        if (agents.find((a) => a.id === id)?.installed && !r.queue.some((q) => q.agentId === id)) r.queue.push({ agentId: id, by: 'user' });
      }
      r.turnsSinceUser = 0;
      if (!members.length) notice(roomId, '이 방에는 AI가 없습니다. 멤버를 초대해 주세요.');
      pushStatus(roomId);
      pushRoom(roomId);
      pump(roomId);
      // Whoever answers second or third can start up while the first one is talking.
      const room = db.getRoom(roomId);
      if (room) getReady(room, r.queue.map((q) => q.agentId));
      return message;
    },

    /** The user has started typing in this room: its AIs can start up now, so the message finds them ready. */
    warm(roomId) {
      const room = db.getRoom(roomId);
      const r = room && rt(roomId);
      if (!room || deleting.has(roomId) || r.current || r.queue.length) return;
      getReady(room, db.activeMembers(roomId).map((m) => m.agentId));
    },

    async stop(roomId) {
      needRoom(roomId);
      const stopping = halt(roomId);
      if (!stopping) return false;
      notice(roomId, '작업을 멈췄습니다.');
      await stopping;
      pushStatus(roomId);
      return true;
    },

    answerCard(roomId, cardId, answer) {
      needRoom(roomId);
      const r = runtimes.get(roomId);
      const turn = r?.current;
      const seq = turn?.waiting.get(cardId);
      const entry = turn && r.sessions.get(turn.agentId);
      const card = seq != null && db.getMessage(seq);
      if (!card || !entry || card.meta.state !== 'pending') throw new UserError('이미 처리되었거나 만료된 요청입니다.');
      if (card.kind === 'approval') {
        if (!['allow', 'allowSession', 'deny'].includes(answer)) throw new UserError('알 수 없는 응답입니다.');
        if (answer === 'allowSession' && !card.meta.canAllowSession) throw new UserError('이 요청은 계속 허용할 수 없습니다.');
        if (!entry.session.respondApproval(cardId, answer)) throw new UserError('이미 처리되었거나 만료된 요청입니다.');
        // The adapter confirms with approvalResolved, which updates the card.
      } else {
        if (!answer || typeof answer !== 'object') throw new UserError('답을 골라 주세요.');
        if (!entry.session.respondQuestion(cardId, answer)) throw new UserError('이미 처리되었거나 만료된 요청입니다.');
        turn.waiting.delete(cardId);
        patch(seq, { meta: { ...card.meta, state: 'answered', answers: answer } });
        pushStatus(roomId);
      }
    },

    async shutdown() {
      const all = [...runtimes.values()].flatMap((r) => { r.queue = []; return [...r.sessions.values()]; });
      await Promise.all(all.map((e) => e.session.stop().catch(() => {})));
    },
  };
}

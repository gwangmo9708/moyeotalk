// Claude member: drives Claude Code through the Agent SDK. One Claude Code per room session, kept running between turns;
// a new one resumes the conversation by session id.
// Contract: docs/adapter-contract.md
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

// Tools that only look at things. When the SDK still asks about one (a path outside the room's folder,
// a web address), the user decides, even in a read-only room.
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'WebSearch', 'WebFetch']);
const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const COMMAND_TOOLS = new Set(['Bash', 'PowerShell']);

const clip = (s, n = 4000) => (s.length > n ? `${s.slice(0, n)}\n… (${s.length - n}자 생략)` : s);
const base = (p) => (typeof p === 'string' && p ? path.basename(p) : '파일');

/** What a tool call is, in the user's words. */
export function describeTool(name, input = {}) {
  if (COMMAND_TOOLS.has(name)) return { kind: 'command', title: '명령 실행', detail: clip(String(input.command ?? '')) };
  if (name === 'Write') return { kind: 'file', title: `파일 쓰기: ${base(input.file_path)}`, detail: clip(`${input.file_path}\n\n${input.content ?? ''}`) };
  if (name === 'Edit' || name === 'MultiEdit') {
    const edits = input.edits ?? [{ old_string: input.old_string, new_string: input.new_string }];
    const diff = edits.map((e) => `- ${String(e.old_string ?? '').split('\n').join('\n- ')}\n+ ${String(e.new_string ?? '').split('\n').join('\n+ ')}`).join('\n\n');
    return { kind: 'file', title: `파일 수정: ${base(input.file_path)}`, detail: clip(`${input.file_path}\n\n${diff}`) };
  }
  if (name === 'NotebookEdit') return { kind: 'file', title: `노트북 수정: ${base(input.notebook_path)}`, detail: String(input.notebook_path ?? '') };
  if (name === 'Read') return { kind: 'tool', title: `파일 읽기: ${base(input.file_path)}`, detail: String(input.file_path ?? '') };
  if (name === 'Glob' || name === 'Grep') return { kind: 'tool', title: `검색: ${input.pattern ?? ''}`, detail: String(input.path ?? '') };
  if (name === 'WebSearch') return { kind: 'tool', title: `웹 검색: ${input.query ?? ''}`, detail: '' };
  if (name === 'WebFetch') return { kind: 'tool', title: '웹 페이지 읽기', detail: String(input.url ?? '') };
  if (name === 'Agent' || name === 'Task') return { kind: 'tool', title: `하위 작업: ${input.description ?? ''}`, detail: '' };
  if (name === 'TodoWrite') return { kind: 'tool', title: '할 일 목록 정리', detail: '' };
  return { kind: 'tool', title: `도구 사용: ${name}`, detail: clip(JSON.stringify(input, null, 2), 1500) };
}

/** Asks Claude Code itself whether someone is signed in. Only the yes/no is read; account details are not kept. */
async function signedIn(file, exec) {
  const read = (text) => { try { const { loggedIn } = JSON.parse(text); return typeof loggedIn === 'boolean' ? loggedIn : null; } catch { return null; } };
  try {
    return read((await exec(file, ['auth', 'status'], { timeout: 8000, windowsHide: true })).stdout);
  } catch (e) {
    return read(e?.stdout ?? ''); // a signed-out answer may arrive with a failing exit code
  }
}

/** Find the installed Claude Code and whether someone is signed in. Never runs a .cmd shim through a shell. */
export async function detectClaude(env = process.env, { home = os.homedir(), exec = run } = {}) {
  const stored = fs.existsSync(path.join(home, '.claude', '.credentials.json')) || Boolean(env.ANTHROPIC_API_KEY) || null;
  const missing = { installed: false, version: null, path: null, loggedIn: stored, note: 'Claude Code가 설치되어 있지 않습니다.' };

  const candidates = [path.join(home, '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude')];
  for (const dir of (env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)) {
    for (const file of process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude']) candidates.push(path.join(dir, file));
  }
  // Places an installer may have just used. This program's own PATH dates from when it started, so it cannot be relied on
  // to show something installed a minute ago.
  if (process.platform === 'win32') {
    if (env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'claude.exe'));
    if (env.APPDATA) candidates.push(path.join(env.APPDATA, 'npm', 'claude.cmd'));
  }
  for (const found of candidates) {
    if (!fs.existsSync(found)) continue;
    let file = found;
    let version = null;
    let loggedIn = stored;
    if (found.endsWith('.cmd')) {
      // An npm shim is a batch file pointing into the package beside it. It can outlive that package, and what it
      // points to has changed over time: newer packages ship a program (bin\claude.exe), older ones a script (cli.js).
      const pkg = path.join(path.dirname(found), 'node_modules', '@anthropic-ai', 'claude-code');
      const program = path.join(pkg, 'bin', 'claude.exe');
      if (fs.existsSync(program)) file = program;
      else if (!fs.existsSync(path.join(pkg, 'cli.js'))) continue;
      try { version = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')).version ?? null; } catch { /* version unknown */ }
    }
    if (!file.endsWith('.cmd')) {
      try { version ??= (await exec(file, ['--version'], { timeout: 8000, windowsHide: true })).stdout.trim().split(/\s+/)[0]; } catch { /* installed, version unknown */ }
      // An API key in the environment works without signing in, so only ask when there is none.
      if (!env.ANTHROPIC_API_KEY) loggedIn = (await signedIn(file, exec)) ?? stored;
    }
    const note = loggedIn ? '' : loggedIn === false ? '로그인이 필요합니다.' : '로그인 상태를 확인하지 못했습니다.';
    return { installed: true, version, path: file, loggedIn, note };
  }
  return missing;
}

class ClaudeSession {
  #opts; #resumeId; #stopped = false; #interrupted = false;
  #approvals = new Map(); // id -> { resolve, input, suggestions }
  #questions = new Map(); // id -> { resolve, input }
  #query; #idleMs;
  #live = null;    // the running Claude Code: { stream, abort, push, end, over }
  #opening = null; // a promise while Claude Code is being started
  #closing = null; // a promise while an earlier Claude Code is still shutting down
  #turn = null;    // the turn in progress: { uuid, live, result, finish }; live is the Claude Code its message went to
  #stamps = false; // this Claude Code names the message each result answers
  #told;           // the session id the room has been told; it only listens while a turn is on
  #idle = null;
  #started = new Set(); // tool calls shown as activity, so their results can be matched

  constructor(opts, queryFn, { idleMs = 600_000 } = {}) {
    this.#opts = opts;
    this.#resumeId = opts.resumeId;
    this.#told = opts.resumeId;
    this.#query = queryFn;
    this.#idleMs = idleMs;
  }

  #emit(ev) {
    try { this.#opts.onEvent(ev); } catch { /* the room must not break the turn */ }
  }

  /**
   * Starts Claude Code and leaves it running. Starting it takes about half a second and shutting it down about as
   * long again, so a room keeps the one it has: each message goes into the same program, and the next AI in line
   * does not wait for this one to exit.
   */
  #open(query) {
    const { permissionMode, cwd, instructions } = this.#opts;
    const inbox = [];
    let wake = null;
    let ended = false;
    // The prompt is a stream that stays open: the SDK reads the next message from it whenever one is sent.
    // An open stream is also what lets the SDK stop a turn at once; an abort signal alone lets Claude keep writing for several seconds.
    const prompt = (async function* () {
      for (;;) {
        while (inbox.length) yield inbox.shift();
        if (ended) return;
        await new Promise((resolve) => { wake = resolve; });
      }
    })();
    const abort = new AbortController();
    const stream = query({
      prompt,
      options: {
        cwd,
        resume: this.#resumeId,
        // Unset means "whatever Claude Code itself is set to", which is how every room starts.
        model: this.#opts.model || undefined,
        effort: this.#opts.effort || undefined,
        abortController: abort,
        includePartialMessages: true,
        // 'auto' lets Claude edit files inside the room's folder; commands still come to the user.
        permissionMode: permissionMode === 'auto' ? 'acceptEdits' : 'default',
        // Project rules (CLAUDE.md) apply; the user's personal plugins and hooks stay out of the chat room.
        settingSources: ['project'],
        // In a read-only room the tools that change things are taken away outright, so that a project's own
        // allow rules (which the SDK checks before asking us) cannot let them through.
        disallowedTools: permissionMode === 'readonly' ? [...FILE_TOOLS, ...COMMAND_TOOLS] : [],
        systemPrompt: { type: 'preset', preset: 'claude_code', append: instructions || undefined },
        canUseTool: (name, input, o) => this.#canUseTool(name, input, o),
      },
    });
    const live = {
      stream,
      abort,
      push: (message) => { inbox.push(message); wake?.(); },
      end: () => { ended = true; wake?.(); },
    };
    live.over = this.#pump(live);
    return live;
  }

  /** Reads everything one Claude Code says, for as long as it runs. */
  async #pump(live) {
    let error = null;
    try {
      for await (const m of live.stream) {
        if (m.user_message_uuid) this.#stamps = true;
        // Only what the Claude Code of the current turn says belongs in the room. One on its way out, or one
        // working on something by itself between turns, has no turn to speak in.
        const turn = this.#turn?.live === live && !this.#turn.result ? this.#turn : null;
        const result = this.#onMessage(m, Boolean(turn));
        if (result && turn && this.#isMine(m)) turn.finish(result);
      }
    } catch (e) {
      error = e;
    }
    live.gone = true;
    if (this.#live === live) this.#live = null;
    const turn = this.#turn;
    // Only the turn whose message went to this Claude Code ends with it: a turn waiting for the next one to start
    // is not this one's to fail. And after the result has arrived, closing down (even with an error) is not news.
    if (turn && turn.live === live && !turn.result) {
      const reason = error ? String(error?.message ?? error) : 'Claude가 응답 없이 종료했습니다.';
      if (error && !this.#interrupted) this.#emit({ type: 'error', message: reason, fatal: false });
      turn.finish({ type: 'done', status: 'failed', error: reason });
    }
    this.#settleAll();
  }

  /**
   * Whether a result ends the turn that is waiting. Claude Code can start a turn by itself (a background command
   * finishing), and its result must not be taken for the answer to the message just sent.
   */
  #isMine(m) {
    if (m.user_message_uuid) return m.user_message_uuid === this.#turn?.uuid;
    return !this.#stamps; // a Claude Code that names nothing runs one turn per message
  }

  /** Tells the room which conversation to resume later. Learned while getting ready, it is told when the turn starts. */
  #tellSession() {
    if (!this.#resumeId || this.#resumeId === this.#told) return;
    this.#told = this.#resumeId;
    this.#emit({ type: 'session', resumeId: this.#resumeId });
  }

  /** The running Claude Code, started if there is none. An earlier one is first allowed to finish writing its record. */
  async #connection() {
    while (this.#closing) await this.#closing;
    if (this.#live) return this.#live;
    if (!this.#opening) {
      const opening = (async () => {
        const query = this.#query ?? (await import('@anthropic-ai/claude-agent-sdk')).query;
        while (this.#closing) await this.#closing;
        if (this.#stopped) throw new Error('종료된 세션입니다.');
        return (this.#live ??= this.#open(query));
      })();
      this.#opening = opening;
      // Cleared only once it has settled, and only if it is still the one in progress.
      const clear = () => { if (this.#opening === opening) this.#opening = null; };
      opening.then(clear, clear);
    }
    return this.#opening;
  }

  /** Lets the running Claude Code go. What comes next waits until it has gone. */
  #close() {
    const live = this.#live;
    if (!live) return this.#closing ?? Promise.resolve();
    this.#live = null;
    live.end();
    const kill = setTimeout(() => live.abort.abort(), 5000); // a program that will not leave is made to
    kill.unref?.();
    const gone = live.over.finally(() => { clearTimeout(kill); if (this.#closing === gone) this.#closing = null; });
    this.#closing = gone;
    return gone;
  }

  #rest() {
    clearTimeout(this.#idle);
    this.#idle = null;
    if (!this.#live || this.#turn || !(this.#idleMs > 0)) return;
    // A room nobody talks in should not keep a program running.
    this.#idle = setTimeout(() => { if (!this.#turn) this.#close(); }, this.#idleMs);
    this.#idle.unref?.();
  }

  /** Starts Claude Code ahead of the first message, so that message does not wait for it. Says nothing to Claude. */
  async prepare() {
    if (this.#stopped || this.#turn) return;
    try {
      await this.#connection();
      this.#rest();
    } catch { /* the next send starts it again and reports what went wrong */ }
  }

  async send(text) {
    if (this.#stopped) return this.#emit({ type: 'done', status: 'failed', error: '종료된 세션입니다.' });
    if (this.#turn) return this.#emit({ type: 'done', status: 'failed', error: '이미 답하는 중입니다.' });
    this.#interrupted = false;
    this.#started.clear();
    clearTimeout(this.#idle);
    let settle;
    const over = new Promise((resolve) => { settle = resolve; });
    const turn = { uuid: randomUUID(), live: null, result: null, finish: (result) => { if (!turn.result) { turn.result = result; settle(result); } } };
    this.#turn = turn;
    try {
      const live = await this.#connection();
      // A message put into a Claude Code that has exited would never be answered.
      if (!turn.result && live.gone) throw new Error('Claude Code가 종료되었습니다. 다시 보내 주세요.');
      // Stopped before the message went out: then it does not go out at all.
      if (!turn.result) {
        turn.live = live;
        this.#tellSession();
        live.push({ type: 'user', uuid: turn.uuid, message: { role: 'user', content: text }, parent_tool_use_id: null });
      }
    } catch (e) {
      if (!turn.result) this.#emit({ type: 'error', message: String(e?.message ?? e), fatal: false });
      turn.finish({ type: 'done', status: 'failed', error: String(e?.message ?? e) });
    }
    let done = await over;
    this.#turn = null;
    this.#settleAll();
    if (this.#interrupted && turn.live) {
      done = { type: 'done', status: 'interrupted' };
      // A stopped turn leaves Claude Code in a state not worth reasoning about; the next message starts a fresh one.
      await this.#close();
    }
    this.#rest();
    this.#emit(done);
  }

  /** Turns one SDK message into room events. Returns the `done` event when the turn's result arrives. */
  #onMessage(m, inTurn) {
    if (m.type === 'system' && m.subtype === 'init' && m.session_id) {
      this.#resumeId = m.session_id;
      if (inTurn) this.#tellSession();
      return null;
    }
    if (!inTurn) return null;
    if (m.type === 'stream_event' && m.parent_tool_use_id == null) {
      const e = m.event;
      if (e.type === 'content_block_delta' && e.delta.type === 'text_delta' && e.delta.text) this.#emit({ type: 'delta', text: e.delta.text });
    } else if (m.type === 'assistant' && m.parent_tool_use_id == null) {
      for (const block of m.message.content) {
        // Text cut short by a stop is left as the unfinished bubble it is, not presented as a finished reply.
        if (block.type === 'text' && block.text.trim() && !this.#interrupted) this.#emit({ type: 'message', text: block.text });
        if (block.type === 'tool_use' && block.name !== 'AskUserQuestion') {
          const d = describeTool(block.name, block.input);
          this.#started.add(block.id);
          this.#emit({ type: 'activity', id: block.id, kind: d.kind, title: d.title, detail: d.detail || undefined, status: 'started' });
        }
      }
    } else if (m.type === 'user' && m.parent_tool_use_id == null && Array.isArray(m.message?.content)) {
      for (const block of m.message.content) {
        if (block.type === 'tool_result' && this.#started.delete(block.tool_use_id)) this.#emit({ type: 'activity', id: block.tool_use_id, kind: 'tool', title: '도구 결과', status: block.is_error ? 'failed' : 'completed' });
      }
    } else if (m.type === 'result') {
      if (m.subtype === 'success' && !m.is_error) return { type: 'done', status: 'completed' };
      return { type: 'done', status: 'failed', error: String(m.result || m.subtype || '알 수 없는 오류') };
    }
    return null;
  }

  async #canUseTool(name, input, o) {
    // Between turns nobody is shown a card, so a request made then (by a background command, say) would wait forever.
    if (!this.#turn?.live || this.#turn.result) return { behavior: 'deny', message: '지금은 사용자에게 물어볼 수 없습니다. 사용자의 다음 메시지를 기다린 뒤 다시 요청하세요.' };
    if (name === 'AskUserQuestion') return this.#ask(input, o);

    const d = describeTool(name, input);
    const id = randomUUID();
    if (this.#opts.permissionMode === 'readonly' && !READ_TOOLS.has(name)) {
      this.#emit({ type: 'approvalResolved', id, decision: 'deny', by: 'auto' });
      return { behavior: 'deny', message: '이 대화방은 읽기 전용이라 파일 수정과 명령 실행을 할 수 없습니다. 필요한 내용을 말로 설명해 주세요.' };
    }
    const kind = READ_TOOLS.has(name) ? 'permission' : FILE_TOOLS.has(name) ? 'file' : COMMAND_TOOLS.has(name) ? 'command' : 'tool';
    const suggestions = Array.isArray(o.suggestions) ? o.suggestions.map((s) => ({ ...s, destination: 'session' })) : [];
    const title = kind === 'permission' ? `작업 폴더 밖 접근: ${d.title}` : d.title;

    const decision = await new Promise((resolve) => {
      this.#approvals.set(id, { resolve });
      o.signal?.addEventListener('abort', () => resolve('aborted'), { once: true });
      this.#emit({ type: 'approval', id, kind, title, detail: d.detail || o.blockedPath || '', canAllowSession: suggestions.length > 0 });
    });
    this.#approvals.delete(id);

    if (decision === 'aborted') {
      this.#emit({ type: 'approvalResolved', id, decision: 'deny', by: 'agent' });
      return { behavior: 'deny', message: '요청이 취소되었습니다.' };
    }
    this.#emit({ type: 'approvalResolved', id, decision, by: 'user' });
    if (decision === 'deny') return { behavior: 'deny', message: '사용자가 거절했습니다. 다른 방법을 제안하거나 이유를 물어보세요.' };
    return { behavior: 'allow', updatedInput: input, ...(decision === 'allowSession' ? { updatedPermissions: suggestions } : {}) };
  }

  async #ask(input, o) {
    const id = randomUUID();
    const questions = (input.questions ?? []).map((q, i) => ({
      id: String(q.question ?? `q${i}`),
      text: String(q.question ?? ''),
      options: (q.options ?? []).map((opt) => ({ label: String(opt.label), description: opt.description ? String(opt.description) : undefined })),
      multiSelect: Boolean(q.multiSelect),
    }));
    if (!questions.length) return { behavior: 'deny', message: '질문 내용이 없습니다.' };

    const answers = await new Promise((resolve) => {
      this.#questions.set(id, { resolve });
      o.signal?.addEventListener('abort', () => resolve(null), { once: true });
      this.#emit({ type: 'question', id, questions });
    });
    this.#questions.delete(id);
    if (!answers) return { behavior: 'deny', message: '사용자가 답하지 않았습니다. 대화 메시지로 다시 물어보세요.' };
    const flat = Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)]));
    return { behavior: 'allow', updatedInput: { ...input, answers: flat } };
  }

  #settleAll() {
    for (const { resolve } of this.#approvals.values()) resolve('aborted');
    for (const { resolve } of this.#questions.values()) resolve(null);
  }

  respondApproval(id, decision) {
    const pending = this.#approvals.get(id);
    if (!pending || !['allow', 'allowSession', 'deny'].includes(decision)) return false;
    this.#approvals.delete(id); // at once, so a second click cannot answer the same card
    pending.resolve(decision);
    return true;
  }

  respondQuestion(id, answers) {
    const pending = this.#questions.get(id);
    if (!pending || !answers || typeof answers !== 'object') return false;
    this.#questions.delete(id);
    pending.resolve(answers);
    return true;
  }

  async interrupt() {
    const turn = this.#turn;
    if (!turn || turn.result) return;
    this.#interrupted = true;
    const live = turn.live;
    // The message has not gone out yet (Claude Code is still starting, or about to be handed it): it never will.
    if (!live) return turn.finish({ type: 'done', status: 'interrupted' });
    const giveUp = setTimeout(() => live.abort.abort(), 5000); // in case the request to stop goes unanswered
    giveUp.unref?.();
    live.over.finally(() => clearTimeout(giveUp));
    await live.stream.interrupt().catch(() => live.abort.abort());
  }

  async stop() {
    this.#stopped = true;
    clearTimeout(this.#idle);
    await this.interrupt();
    // Whoever takes over this conversation must find its record complete, so wait for Claude Code to be gone.
    await this.#close();
  }
}

/**
 * Starts Claude Code without saying anything to it, asks it one thing about itself, and closes it again.
 * Nothing is sent to the model, so this uses none of the plan's allowance.
 */
async function ask(queryFn, question, { timeoutMs = 20_000 } = {}) {
  const query = queryFn ?? (await import('@anthropic-ai/claude-agent-sdk')).query;
  let release;
  const idle = new Promise((resolve) => { release = resolve; });
  const stream = query({ prompt: (async function* () { await idle; })(), options: { cwd: os.homedir(), settingSources: [] } });
  let timer;
  try {
    return await Promise.race([
      question(stream),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Claude Code가 응답하지 않습니다.')), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
    release();
    try { stream.close?.(); } catch { /* already closed */ }
  }
}

/** The models this account can pick, in the shape every adapter shares. "default" is left out: an unset model already means that. */
export function toModelList(infos) {
  const list = Array.isArray(infos) ? infos : [];
  const usual = list.find((m) => m.value === 'default')?.resolvedModel;
  let marked = false;
  return {
    models: list.filter((m) => m?.value && m.value !== 'default').map((m) => {
      const isDefault = !marked && Boolean(usual) && (m.resolvedModel ?? m.value) === usual;
      marked ||= isDefault;
      return {
        id: m.value,
        name: m.displayName || m.value,
        description: m.description ?? '',
        isDefault,
        efforts: (m.supportsEffort === false ? [] : m.supportedEffortLevels ?? []).map((id) => ({ id, description: '' })),
        defaultEffort: null,
      };
    }),
  };
}

const WINDOW_LABELS = { five_hour: '5시간 한도', seven_day: '주간 한도' };
/** Claude Code's own "/usage" answer, reduced to what the chat window shows. Account details are not kept. */
export function toUsage(answer) {
  const plan = typeof answer?.subscription_type === 'string' ? answer.subscription_type : null;
  const limits = answer?.rate_limits;
  if (!answer?.rate_limits_available || !limits) {
    return { available: false, reason: '구독 한도가 없는 연결입니다. API 키로 연결했다면 쓴 만큼 따로 청구됩니다.', plan, windows: [] };
  }
  const when = (text) => { const ms = Date.parse(text ?? ''); return Number.isFinite(ms) ? ms : null; };
  const used = (w) => { const n = w?.utilization_precise ?? w?.utilization; return typeof n === 'number' && Number.isFinite(n) ? Math.min(Math.max(n, 0), 100) : null; };
  const windows = [];
  for (const [id, label] of Object.entries(WINDOW_LABELS)) {
    const usedPercent = used(limits[id]);
    if (usedPercent != null) windows.push({ id, label, usedPercent, resetsAt: when(limits[id].resets_at) });
  }
  // Some plans count certain models against a weekly allowance of their own.
  for (const row of Array.isArray(limits.model_scoped) ? limits.model_scoped : []) {
    const usedPercent = used(row);
    if (usedPercent != null && row.display_name) windows.push({ id: `model:${row.display_name}`, label: `주간 한도 (${row.display_name})`, usedPercent, resetsAt: when(row.resets_at) });
  }
  return windows.length ? { available: true, plan, windows } : { available: false, reason: '한도 정보를 받지 못했습니다.', plan, windows: [] };
}

export function createClaudeAdapter({ query, idleMs } = {}) {
  return {
    id: 'claude',
    name: 'Claude',
    kind: 'claude',
    capabilities: { approvals: true, questions: true, resume: true, streaming: true, models: true, usage: true },
    detect: () => detectClaude(),
    createSession: (opts) => new ClaudeSession(opts, query, { idleMs }),
    listModels: async () => toModelList(await ask(query, (stream) => stream.supportedModels())),
    async readUsage() {
      try {
        return toUsage(await ask(query, (stream) => {
          // Claude Code marks this request experimental and says its name will change; without it there is simply no reading.
          const read = stream.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET ?? stream.usage;
          if (typeof read !== 'function') throw new Error('unsupported');
          return read.call(stream, { skipBehaviors: true });
        }));
      } catch (e) {
        return { available: false, reason: e?.message === 'unsupported' ? '이 버전의 Claude Code는 사용량을 알려 주지 않습니다.' : '사용량을 확인하지 못했습니다.', plan: null, windows: [] };
      }
    },
  };
}

export default createClaudeAdapter();

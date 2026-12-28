import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { detectProgram, findExecutable, launchSpec, terminateTree } from '../detect.js';
import { isAdapterEvent, normalizeAnswers } from './contract.js';

const approvalKinds = new Map([
  ['item/commandExecution/requestApproval','command'],
  ['item/fileChange/requestApproval','file'],
  ['item/permissions/requestApproval','permission'],
]);
const decisions = new Map([['allow','accept'],['allowSession','acceptForSession'],['deny','decline']]);
const json = value => value ? JSON.stringify(value,null,2) : '';
const clip = value => value.length > 16000 ? value.slice(0,16000)+'\n… (일부 생략)' : value;

// Display only. Never evaluate a shell string or remove unfamiliar flags / trailing commands.
function displayCommand(command = '') {
  const match = command.match(/^\s*(?:"([^"]+)"|'([^']+)'|(\S+))\s+(?:(?:-NoProfile|-NonInteractive|-NoLogo)\s+)*-(?:Command|c)\s+([\s\S]+)$/i);
  if (!match) return command;
  const exe = (match[1] ?? match[2] ?? match[3]).replace(/[\\/]+/g,'/');
  if (!/^(?:(?:[a-z]:\/windows\/(?:system32|syswow64)\/windowspowershell\/v1\.0\/)?powershell|(?:[a-z]:\/program files\/powershell\/[\d.]+\/)?pwsh)(?:\.exe)?$/i.test(exe))
    return command;
  const body = match[4];
  // Windows app-server quotes both argv entries, doubling Windows path separators.
  // Only decode this known representation; a raw C:\temp must keep its backslash.
  if (match[1]?.includes('\\\\') && body.startsWith('"')) {
    try { return JSON.parse(body); } catch { return body; }
  }
  // Codex can join shell arguments with POSIX-style single quote boundaries.
  if (/^'(?:[^']|'\\''|'"'"')*'$/.test(body)) return body.slice(1,-1).replace(/'\\''|'"'"'/g,"'");
  if (/^"(?:[^"\\]|\\[\s\S])*"$/.test(body)) return body.slice(1,-1).replace(/\\"/g,'"');
  return body;
}

function describe(item) {
  switch (item.type) {
    case 'commandExecution': return {kind:'command',title:'명령 실행',detail:displayCommand(item.command ?? '')};
    case 'fileChange': return {kind:'file',title:'파일 변경',detail:clip(json(item.changes))};
    case 'mcpToolCall': return {kind:'tool',title:item.server+' · '+item.tool};
    case 'dynamicToolCall': return {kind:'tool',title:item.tool || '도구 호출'};
    case 'webSearch': return {kind:'tool',title:'웹 검색',detail:item.query ?? ''};
    case 'reasoning': return {kind:'thinking',title:'생각 중'};
  }
}

// An empty mcp_servers table merges with inherited settings. Override only servers
// whose effective configuration comes from the user's own file, never project/managed entries.
function personalMcpOverrides(result) {
  const {config,origins} = result ?? {};
  const overrides = {};
  const sources = Object.entries(origins ?? {});
  for (const name of Object.keys(config?.mcp_servers ?? {})) {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) continue;
    const prefix = 'mcp_servers.'+name+'.';
    const fields = sources.filter(([key])=>key.startsWith(prefix));
    if (fields.some(([key])=>key===prefix+'command' || key===prefix+'url') &&
        fields.every(([,source])=>source?.name?.type==='user')) {
      overrides[prefix+'enabled'] = false;
    }
  }
  return overrides;
}

// One transport per member. Provider request IDs are scoped to the connection,
// while room cards use UUIDs and cannot be replayed after a reconnect.
class CodexSession {
  pending = new Map();
  cards = new Map();
  items = new Map();
  seq = 0;
  stopped = false;

  constructor(opts, runtime) {
    this.opts = opts;
    this.runtime = runtime;
    this.thread = opts.resumeId;
    this.emit = event => {
      try { opts.onEvent(event); }
      catch {
        // Never wait indefinitely on a card that the room failed to display.
        if (event.type === 'approval') this.answer(event.id,'deny','agent');
        if (event.type === 'question') {
          const card = this.cards.get(event.id);
          this.cards.delete(event.id);
          if (card) this.rejectRequest(card.rpc,'질문을 대화방에 전달하지 못했습니다.');
        }
      }
    };
  }

  watchIdle() {
    const turn = this.turn;
    clearTimeout(this.idleTimer);
    if (!(this.runtime.idleMs > 0)) return;
    if (!turn && this.child && !this.stopped) {
      const child = this.child;
      this.idleTimer = setTimeout(()=>{
        if (!this.turn && this.child === child) this.disconnect();
      },this.runtime.idleMs);
      this.idleTimer.unref();
      return;
    }
    if (!turn?.id || turn.cancelling || this.cards.size) return;
    this.idleTimer = setTimeout(()=>{
      if (this.turn === turn && !turn.cancelling && !this.cards.size)
        this.emit({type:'error',fatal:false,message:'Codex에서 한동안 응답이 없습니다. 더 기다리거나 멈추기를 눌러 주세요.'});
    },this.runtime.idleMs);
    this.idleTimer.unref();
  }

  warnMalformed() {
    if (this.preparing || !this.turn || this.turn.warned) return;
    this.turn.warned = true;
    this.emit({type:'error',fatal:false,message:'Codex 응답의 일부를 읽지 못했습니다. 다음 응답을 기다립니다.'});
  }

  write(packet) {
    if (!this.child?.stdin.writable) throw Error('Codex 연결이 종료되었습니다.');
    this.child.stdin.write(JSON.stringify(packet)+'\n');
  }

  rpc(method, params, timeout=45000) {
    const id = ++this.seq;
    const job = Promise.withResolvers();
    const timer = setTimeout(()=>job.reject(Error(method+' 응답 시간 초과')),timeout);
    this.pending.set(id,job);
    try { this.write({method,id,params}); }
    catch (error) { job.reject(error); }
    return job.promise.finally(()=>{ clearTimeout(timer); this.pending.delete(id); });
  }

  disconnect(error = Error('Codex 연결이 종료되었습니다.')) {
    clearTimeout(this.idleTimer);
    const child = this.child;
    this.child = null;
    this.openedThread = null;
    for (const job of this.pending.values()) job.reject(error);
    this.pending.clear();
    if (child) this.closing = terminateTree(child).finally(()=>{
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
    }).catch(()=>{}); // Cleanup is best effort even if spawn failed before creating all pipes.
    if (this.turn && (!this.preparing || this.turn.cancelling))
      this.finish(this.turn.cancelling ? 'interrupted' : 'failed', error.message);
    return this.closing;
  }

  async closeLookup() {
    // No thread or tool children. The app-server can exit on EOF without a Windows taskkill.
    const child = this.child;
    if (child?.pid && child.stdin.writable) {
      await new Promise(resolve=>{
        const done = () => { clearTimeout(timer); child.off('close',done); resolve(); };
        const timer = setTimeout(done,500);
        child.once('close',done);
        child.stdin.end();
      });
    }
    await this.disconnect();
  }

  async initialize() {
    const {cwd} = this.opts;
    const file = this.runtime.executable ?? findExecutable('codex');
    const args = ['app-server','--listen','stdio://'];
    // Room processes only: skip lifecycle hooks and plugin startup without editing Codex settings.
    if (this.opts.permissionMode) args.push('--disable','hooks','--disable','plugins');
    const spec = launchSpec(file,args);
    const child = this.runtime.spawn(spec.command,spec.args,{
      cwd, windowsHide:true, shell:false, stdio:['pipe','pipe','pipe'],
    });
    this.child = child;
    let stderr = '';
    const fail = err => { if (this.child === child) this.disconnect(err); };
    child.stderr.setEncoding('utf8').on('data',chunk=>{stderr=(stderr+chunk).slice(-1200);});
    child.on('error',fail);
    child.stdin.on('error',fail);
    child.stdout.on('error',fail);
    child.once('close',code=>fail(Error(stderr.trim() || 'Codex 프로세스 종료 ('+code+')')));
    const lines = createInterface({input:child.stdout, crlfDelay:Infinity});
    lines.on('error',fail);
    lines.on('line',line=>{
      if (this.child !== child || !line.trim()) return;
      let packet;
      try {
        packet = JSON.parse(line);
        if (!packet || typeof packet !== 'object' || Array.isArray(packet)) return this.warnMalformed();
        this.receive(packet);
      } catch {
        this.warnMalformed();
        // A malformed server request needs a reply or the provider may wait forever.
        if (packet?.method && packet.id != null && child.stdin.writable)
          this.rejectRequest(packet.id,'Codex 요청 형식을 확인할 수 없습니다.');
      }
    });
    await this.rpc('initialize',{clientInfo:{name:'moyeotalk',title:'모여톡',version:'0.1.0'}},this.runtime.timeout);
    if (this.child !== child) throw Error('Codex 연결이 종료되었습니다.');
    this.write({method:'initialized'});
    return child;
  }

  async connect() {
    const {cwd,permissionMode,instructions,model} = this.opts;
    const child = await this.initialize();
    if (this.child !== child) return;
    // Use the same project context as the thread. Never forward or log the raw config.
    const mcp = await this.rpc('config/read',{cwd,includeLayers:false},1500)
      .then(personalMcpOverrides,()=>({}));
    if (this.child !== child) return;
    const automatic = permissionMode === 'auto';
    const result = await this.rpc(this.thread ? 'thread/resume' : 'thread/start',{
      threadId:this.thread || undefined, cwd, developerInstructions:instructions || undefined, model:model || undefined,
      sandbox:automatic ? 'workspace-write' : 'read-only',
      approvalPolicy:permissionMode === 'readonly' ? 'untrusted' : 'on-request',
      approvalsReviewer:'user',
      config:{
        ...mcp,
        'sandbox_workspace_write.network_access':false,
        'sandbox_workspace_write.writable_roots':[],
        'sandbox_workspace_write.exclude_tmpdir_env_var':true,
        'sandbox_workspace_write.exclude_slash_tmp':true,
        web_search:'disabled',
      },
    });
    if (this.child !== child) return;
    if (!result?.thread?.id || (this.thread && result.thread.id !== this.thread))
      throw Error('Codex 스레드를 확인하지 못했습니다.');
    // A new thread may have no persisted rollout before its first real input.
    // The hub also installs its event listener only when this member gets a turn.
    this.openedThread = result.thread.id;
  }

  prepare() {
    if (this.preparing) return this.preparing;
    if (this.stopped || this.turn || this.child || !['readonly','ask','auto'].includes(this.opts.permissionMode))
      return Promise.resolve();
    this.preparing = this.warm().finally(()=>{ this.preparing = null; });
    return this.preparing;
  }

  async warm() {
    try {
      if (this.closing) await this.closing;
      if (this.stopped) return;
      await this.connect();
      if (!this.turn) this.watchIdle();
    } catch {
      // A send waiting on this speculative start gets its own normal connection attempt.
      await this.disconnect();
    }
  }

  async send(text) {
    if (this.stopped || this.turn)
      return this.emit({type:'done',status:'failed',error:'세션을 사용할 수 없습니다.'});
    if (!['readonly','ask','auto'].includes(this.opts.permissionMode))
      return this.emit({type:'done',status:'failed',error:'알 수 없는 권한 설정입니다.'});
    clearTimeout(this.idleTimer);
    const turn = this.turn = Promise.withResolvers();
    try {
      if (this.preparing) {
        await this.preparing;
        if (this.turn !== turn) return;
      }
      if (this.closing) {
        await this.closing;
        if (this.turn !== turn) return;
        this.closing = null;
      }
      if (!this.child) await this.connect();
      if (this.turn !== turn) return;
      if (this.openedThread) {
        this.thread = this.openedThread;
        this.openedThread = null;
        this.emit({type:'session',resumeId:this.thread});
        if (this.turn !== turn) return;
      }
      const result = await this.rpc('turn/start',{
        threadId:this.thread,input:[{type:'text',text}],
        model:this.opts.model || undefined, effort:this.opts.effort || undefined,
      });
      if (this.turn !== turn) return;
      if (!result?.turn?.id) throw Error('Codex 턴 ID가 없습니다.');
      turn.id = result.turn.id;
      this.watchIdle();
      await turn.promise;
    } catch (error) {
      if (this.turn === turn) await this.disconnect(error);
    }
  }

  finish(status, error) {
    const turn = this.turn;
    if (!turn) return;
    clearTimeout(this.idleTimer);
    this.turn = null;
    for (const id of this.cards.keys()) this.discard(id);
    this.items.clear();
    this.watchIdle();
    this.emit(status === 'failed' ? {type:'done',status,error:error || 'Codex 작업 실패'} : {type:'done',status});
    turn.resolve();
  }

  receive({method,id,params:p={},result,error}) {
    // Server requests and replies can have the same numeric id.
    if (!method) {
      const rpc = this.pending.get(id);
      if (!rpc || (!error && result === undefined)) return this.warnMalformed();
      if (error) rpc.reject(Error(error.message || 'Codex 요청 실패'));
      else rpc.resolve(result);
      return;
    }
    const turn = this.preparing ? null : this.turn;
    const incomingTurn = p.turnId ?? p.turn?.id;
    const stale = !turn || (p.threadId && p.threadId !== this.thread) ||
      (turn.id && incomingTurn && incomingTurn !== turn.id);
    if (id != null) {
      if (stale || turn.cancelling) return this.rejectRequest(id,'만료된 요청');
      this.request(method,id,p);
      return this.watchIdle();
    }
    if (stale) return;
    switch (method) {
      case 'turn/started':
        if (!p.turn?.id) return this.warnMalformed();
        turn.id = p.turn.id;
        break;
      case 'item/agentMessage/delta':
        if (typeof p.delta !== 'string') return this.warnMalformed();
        this.emit({type:'delta',text:p.delta});
        break;
      case 'item/started': case 'item/completed': {
        const item = p.item;
        if (!item?.id || typeof item.type !== 'string') return this.warnMalformed();
        const start = method === 'item/started';
        if (item.type === 'agentMessage' && !start && typeof item.text === 'string' && item.text)
          this.emit({type:'message',text:item.text});
        const info = describe(item);
        if (!info) break;
        if (start) this.items.set(item.id,item);
        else this.items.delete(item.id);
        const failed = ['failed','declined','cancelled'].includes(item.status) || item.success === false;
        this.emit({type:'activity',id:item.id,...info,status:start ? 'started' : failed ? 'failed' : 'completed'});
        break;
      }
      case 'serverRequest/resolved':
        for (const [key,card] of this.cards) if (card.rpc === p.requestId) this.discard(key);
        break;
      case 'error':
        if (!p.willRetry) turn.error = p.error?.message;
        this.emit({type:'error',message:p.error?.message || 'Codex 오류',fatal:!p.willRetry});
        break;
      case 'turn/completed': {
        const status = p.turn?.status;
        if (!p.turn?.id || !['completed','interrupted','failed'].includes(status)) return this.warnMalformed();
        this.finish(status,p.turn.error?.message ?? turn.error);
        break;
      }
    }
    this.watchIdle();
  }

  rejectRequest(id,message) {
    this.write({id,error:{code:-32601,message}});
  }

  request(method,rpc,p) {
    const id = randomUUID();
    if (method === 'item/tool/requestUserInput') {
      const questions = (p.questions ?? []).map(q=>({
        id:q.id,text:q.question,options:q.options?.map(o=>({label:o.label,description:o.description ?? undefined})),
      }));
      const event = {type:'question',id,questions};
      if (!isAdapterEvent(event) || p.questions.some(q=>q.isSecret))
        return this.rejectRequest(rpc,'지원하지 않는 질문 형식입니다.');
      this.cards.set(id,{rpc,questions});
      return this.emit(event);
    }
    const kind = approvalKinds.get(method);
    if (!kind) return this.rejectRequest(rpc,'지원하지 않는 Codex 요청입니다.');
    const item = this.items.get(p.itemId);
    const network = p.networkApprovalContext;
    const title = network ? '네트워크 접근' :
      {command:'명령 실행',file:'파일 변경',permission:'추가 권한 요청'}[kind];
    const cwd = p.cwd ?? item?.cwd;
    const detail = [p.reason?.trim().replace(/\s*[\r\n]+\s*/g,' '),
      displayCommand(p.command ?? item?.command ?? ''),
      cwd && cwd !== this.opts.cwd && '작업 폴더: '+cwd, p.grantRoot,
      json(network),json(item?.changes),json(p.permissions),json(p.additionalPermissions)].filter(Boolean).join('\n\n');
    const allowed = p.availableDecisions ?? ['accept','acceptForSession','decline'];
    const canAllowSession = p.kind !== 'humanCommand' && allowed.includes('acceptForSession');
    this.cards.set(id,{rpc,kind,canAllowSession,permissions:p.permissions});
    if (this.opts.permissionMode === 'readonly' || !allowed.includes('accept') ||
        (kind === 'permission' && !p.permissions))
      return this.answer(id,'deny','auto');
    this.emit({type:'approval',id,kind,title,detail:detail || title,canAllowSession});
  }

  discard(id) {
    const card = this.cards.get(id);
    this.cards.delete(id);
    if (card.kind) this.emit({type:'approvalResolved',id,decision:'deny',by:'agent'});
  }

  answer(id,decision,by) {
    const card = this.cards.get(id);
    if (!card?.kind || !this.child?.stdin.writable || !decisions.has(decision) ||
        (decision === 'allowSession' && !card.canAllowSession)) return false;
    // Codex 0.172 accepts decline even when availableDecisions omits it.
    // It rejects this tool call and lets the model respond. Cancel aborts the entire turn.
    const result = card.kind === 'permission'
      ? {permissions:decision === 'deny' ? {} : card.permissions,scope:decision === 'allowSession' ? 'session' : 'turn'}
      : {decision:decisions.get(decision)};
    this.cards.delete(id);
    this.write({id:card.rpc,result});
    this.emit({type:'approvalResolved',id,decision,by});
    this.watchIdle();
    return true;
  }

  respondApproval(id,decision) { return this.answer(id,decision,'user'); }

  respondQuestion(id,answers) {
    const card = this.cards.get(id);
    if (!card?.questions || !this.child?.stdin.writable) return false;
    const values = normalizeAnswers(card.questions,answers);
    if (!values) return false;
    this.cards.delete(id);
    const result = {answers:Object.fromEntries(Object.entries(values).map(([k,v])=>[k,{answers:v}]))};
    this.write({id:card.rpc,result});
    this.watchIdle();
    return true;
  }

  async interrupt() {
    const turn = this.turn;
    if (!turn) return;
    if (turn.cancelling) return turn.promise;
    turn.cancelling = true;
    clearTimeout(this.idleTimer);
    for (const id of this.cards.keys()) this.discard(id);
    if (!turn.id) return this.disconnect();
    const fallback = setTimeout(()=>{ if (this.turn === turn) this.disconnect(); },5000);
    try {
      await this.rpc('turn/interrupt',{threadId:this.thread,turnId:turn.id},5000);
      await turn.promise;
    } catch (err) {
      if (this.turn === turn) this.disconnect(err);
    } finally { clearTimeout(fallback); }
  }

  async stop() {
    this.stopped = true;
    await this.interrupt();
    await this.disconnect();
    await this.preparing;
  }
}

const validString = value => typeof value === 'string' && value.trim().length > 0;
const description = value => validString(value) ? value : '';

async function fetchModels(rpc) {
  const models = new Map(), cursors = new Set();
  let cursor;
  do {
    const page = await rpc('model/list',{includeHidden:false,cursor});
    if (!Array.isArray(page?.data)) throw Error('invalid model list');
    for (const m of page.data) {
      const id = validString(m?.model) ? m.model : m?.id;
      if (m?.hidden || !validString(id) || models.has(id)) continue;
      const efforts = (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : [])
        .filter(e=>validString(e?.reasoningEffort))
        .map(e=>({id:e.reasoningEffort,description:description(e.description)}));
      models.set(id,{id,name:description(m.displayName) || id,description:description(m.description),
        isDefault:m.isDefault === true,efforts,
        defaultEffort:efforts.some(e=>e.id===m.defaultReasoningEffort) ? m.defaultReasoningEffort : null});
    }
    cursor = page.nextCursor;
    if (cursor && (cursors.has(cursor) || cursors.size >= 50)) throw Error('invalid model cursor');
    cursors.add(cursor);
  } while (validString(cursor));
  return models.size ? {models:[...models.values()]} : {models:[],reason:'선택할 수 있는 Codex 모델이 없습니다.'};
}

function windowLabel(minutes,key) {
  if (!Number.isFinite(minutes) || minutes<=0) return key==='primary' ? '기본 한도' : '추가 한도';
  if (minutes===10080) return '주간 한도';
  if (minutes===1440) return '일일 한도';
  if (minutes%1440===0) return minutes/1440+'일 한도';
  if (minutes%60===0) return minutes/60+'시간 한도';
  return minutes+'분 한도';
}

function codexUsage(result) {
  const legacy = result?.rateLimits;
  const limits = Object.entries(result?.rateLimitsByLimitId ?? {}).filter(([,l])=>l);
  const primaryId = legacy?.limitId || 'codex';
  const windows = [];
  let plan = description(legacy?.planType) || null;
  function append(bucket,prefix) {
    plan ??= description(bucket?.planType) || null;
    for (const key of ['primary','secondary']) {
      const w = bucket?.[key];
      if (!Number.isFinite(w?.usedPercent)) continue;
      const reset = w.resetsAt;
      const label = windowLabel(w.windowDurationMins,key);
      windows.push({
        id:prefix ? prefix+':'+key : key,
        label:prefix ? label+' ('+(description(bucket.limitName) || prefix)+')' : label,
        usedPercent:Math.max(0,Math.min(100,w.usedPercent)),
        resetsAt:Number.isFinite(reset) && reset>0 && reset<=8640000000000 ? reset*1000 : null,
      });
    }
  }
  // The legacy view normally repeats the default bucket. Do not count it twice.
  const main = limits.find(([id,l])=>id===primaryId || l.limitId===primaryId);
  append(main?.[1]);
  if (!windows.length) append(legacy);
  for (const entry of limits) if (entry!==main) append(entry[1],entry[0]);
  return windows.length ? {available:true,plan,windows}
    : {available:false,reason:'이 계정에서 제공하는 Codex 한도 정보가 없습니다.',windows:[]};
}

function lookupFailure(error,usage) {
  const msg = error?.message ?? '';
  if (usage && /api[ _-]?key/i.test(msg)) return 'API 키로 연결되어 한도 정보를 확인할 수 없습니다.';
  if (/log[ -]?in|logged in|sign[ -]?in|authenticat|unauthorized|401|chatgpt account/i.test(msg))
    return 'Codex 로그인이 필요합니다.';
  if (/시간 초과|timeout/i.test(msg)) return 'Codex 응답이 늦어지고 있습니다. 잠시 후 다시 확인해 주세요.';
  return usage ? 'Codex 사용량을 불러오지 못했습니다.' : 'Codex 모델 목록을 불러오지 못했습니다.';
}

export function createCodexAdapter({executable, spawn:launch=spawn, idleMs=600000, lookupTimeout=15000}={}) {
  // Metadata calls never start a thread or touch a room's running turn.
  async function lookup(usage) {
    const session = new CodexSession({onEvent:()=>{}},{executable,spawn:launch,timeout:lookupTimeout});
    try {
      await session.initialize();
      const rpc = (method,params)=>session.rpc(method,params,lookupTimeout);
      if (usage) return codexUsage(await rpc('account/rateLimits/read',{}));
      return await fetchModels(rpc);
    } catch (error) {
      const reason = lookupFailure(error,usage);
      return usage ? {available:false,windows:[],reason} : {models:[],reason};
    } finally {
      await session.closeLookup();
    }
  }
  return {
    id:'codex',name:'Codex',kind:'codex',
    capabilities:{approvals:true,questions:true,resume:true,streaming:true,models:true,usage:true},
    listModels:()=>lookup(false),
    readUsage:()=>lookup(true),
    detect:()=>detectProgram('codex',executable ?? findExecutable('codex')),
    createSession:opts=>new CodexSession(opts,{executable,spawn:launch,idleMs}),
  };
}

export default createCodexAdapter();

/**
 * @typedef {'readonly'|'ask'|'auto'} PermissionMode
 * @typedef {'allow'|'allowSession'|'deny'} Decision
 * @typedef {{id:string, text:string, options?:{label:string, description?:string}[], multiSelect?:boolean}} Question
 * @typedef {{type:'session', resumeId:string} |
 *   {type:'delta'|'message', text:string} |
 *   {type:'activity', id:string, kind:'command'|'file'|'tool'|'thinking', title:string, detail?:string, status:'started'|'completed'|'failed'} |
 *   {type:'approval', id:string, kind:'command'|'file'|'permission'|'tool', title:string, detail:string, canAllowSession:boolean} |
 *   {type:'approvalResolved', id:string, decision:Decision, by:'user'|'auto'|'agent'} |
 *   {type:'question', id:string, questions:Question[]} |
 *   {type:'done', status:'completed'|'interrupted'|'failed', error?:string} |
 *   {type:'error', message:string, fatal:boolean}} AdapterEvent
 * @typedef {{id:string, description:string}} Effort
 * @typedef {{id:string, name:string, description:string, isDefault:boolean, efforts:Effort[], defaultEffort:string|null}} Model
 * @typedef {{models:Model[], reason?:string}} ModelList
 * @typedef {{id:string, label:string, usedPercent:number, resetsAt:number|null}} UsageWindow
 * @typedef {{available:boolean, reason?:string, plan?:string|null, windows:UsageWindow[]}} Usage
 * @typedef {{roomId:string, cwd:string, permissionMode:PermissionMode, resumeId?:string, instructions?:string,
 *   model?:string, effort?:string, onEvent:(ev:AdapterEvent)=>void}} SessionOptions
 * @typedef {{prepare?:()=>Promise<void>, send:(text:string)=>Promise<void>, respondApproval:(id:string, decision:Decision)=>boolean,
 *   respondQuestion:(id:string, answers:Record<string,string|string[]>)=>boolean,
 *   interrupt:()=>Promise<void>, stop:()=>Promise<void>}} Session
 * @typedef {{installed:boolean, version:string|null, path:string|null, loggedIn:boolean|null, note:string}} Detection
 * @typedef {{id:string, name:string, kind:'claude'|'codex'|'cli'|'fake',
 *   capabilities:{approvals:boolean, questions:boolean, resume:boolean, streaming:boolean, models:boolean, usage:boolean},
 *   listModels?:()=>Promise<ModelList>, readUsage?:()=>Promise<Usage>,
 *   detect:()=>Promise<Detection>, createSession:(opts:SessionOptions)=>Session}} Adapter
 */

const string = value => typeof value === 'string';
const id = value => string(value) && value.trim().length > 0;
const optional = value => value === undefined || string(value);
const bool = value => typeof value === 'boolean';
const question = q => id(q?.id) && id(q.text) &&
  (q.multiSelect === undefined || bool(q.multiSelect)) &&
  (q.options === undefined || (Array.isArray(q.options) &&
    q.options.every(o => id(o?.label) && optional(o.description))));

/** @returns {ev is AdapterEvent} */
export function isAdapterEvent(ev) {
  switch (ev?.type) {
    case 'session': return id(ev.resumeId);
    case 'delta': case 'message': return string(ev.text);
    case 'activity': return id(ev.id) && id(ev.title) && optional(ev.detail) &&
      ['command', 'file', 'tool', 'thinking'].includes(ev.kind) &&
      ['started', 'completed', 'failed'].includes(ev.status);
    case 'approval': return id(ev.id) && id(ev.title) && string(ev.detail) &&
      bool(ev.canAllowSession) && ['command', 'file', 'permission', 'tool'].includes(ev.kind);
    case 'approvalResolved': return id(ev.id) && ['user', 'auto', 'agent'].includes(ev.by) &&
      ['allow', 'allowSession', 'deny'].includes(ev.decision);
    case 'question': return id(ev.id) && Array.isArray(ev.questions) && ev.questions.length > 0 &&
      ev.questions.every(question) && new Set(ev.questions.map(q => q.id)).size === ev.questions.length;
    case 'done': return ['completed', 'interrupted', 'failed'].includes(ev.status) && optional(ev.error);
    case 'error': return string(ev.message) && bool(ev.fatal);
    default: return false;
  }
}

export function assertAdapterEvent(ev) {
  if (!isAdapterEvent(ev)) throw new TypeError('Invalid adapter event: ' + ev?.type);
  return ev;
}

export const validateEvent = isAdapterEvent;

export function normalizeAnswers(questions, answers) {
  const result = Object.create(null);
  for (const q of questions) {
    if (!answers || !Object.hasOwn(answers, q.id)) return null;
    const value = answers[q.id];
    const list = Array.isArray(value) ? value : [value];
    if (!list.length || !list.every(id) || (!q.multiSelect && list.length > 1)) return null;
    result[q.id] = list;
  }
  return result;
}

import { isDeepStrictEqual } from 'node:util';

const TTL = {usage:60_000, models:600_000};
const NOT_READY = 'AI를 설치하고 로그인한 뒤 다시 확인해 주세요.';
const unavailable = (key,reason) => key === 'models' ? {models:[],reason} : {available:false,windows:[],reason};
const text = value => typeof value === 'string' ? value : '';
const list = value => Array.isArray(value) ? value : [];

// Project onto the public contract before caching. Never keep raw account responses.
function normalizeUsage(data) {
  const windows = list(data?.windows).filter(w=>text(w?.id) && Number.isFinite(w.usedPercent))
    .map(w=>({id:w.id,label:text(w.label)||w.id,usedPercent:Math.min(100,Math.max(0,w.usedPercent)),
      resetsAt:Number.isFinite(w.resetsAt) ? w.resetsAt : null}));
  const plan = text(data?.plan) || null;
  if (data?.available === true && windows.length) return {available:true,plan,windows};
  return {...unavailable('usage',text(data?.reason)||'사용량을 확인할 수 없습니다.'),plan};
}

function normalizeModels(data) {
  const models = list(data?.models).filter(m=>text(m?.id)).map(m=>{
    const efforts = list(m.efforts).filter(e=>text(e?.id)).map(e=>({id:e.id,description:text(e.description)}));
    return {id:m.id,name:text(m.name)||m.id,description:text(m.description),isDefault:m.isDefault===true,
      efforts,defaultEffort:efforts.some(e=>e.id===m.defaultEffort) ? m.defaultEffort : null};
  });
  return models.length ? {models} : unavailable('models',text(data?.reason)||'모델 목록을 불러오지 못했습니다.');
}

/** Usage is shared by rooms. One request per agent and operation, including forced refreshes. */
export function createUsageService({adapters,ready=()=>true,onChange=()=>{},log=()=>{},now=Date.now}) {
  const agents = new Map(adapters.map(a=>[a.id,a]));
  const cache = new Map();
  const last = new Map();

  // Replace the entry on sign-out. A response started before sign-out must not repopulate it.
  function state(id) {
    const active = Boolean(ready(id));
    if (cache.get(id)?.active !== active) cache.set(id,{active});
    return cache.get(id);
  }

  function snapshot() {
    return structuredClone(Object.fromEntries(last));
  }

  function publish(id,value,checkedAt) {
    const previous = last.get(id);
    const entry = {...value,checkedAt};
    last.set(id,entry);
    if (previous && isDeepStrictEqual({...previous,checkedAt},entry)) return;
    try { onChange(snapshot()); }
    catch { log('사용량 변경을 알리지 못했습니다.'); }
  }

  function read(id,key,force=false) {
    const agent = agents.get(id);
    if (!agent) return unavailable(key,'등록된 AI가 아닙니다.');
    const entry = state(id);
    const method = key === 'models' ? 'listModels' : 'readUsage';
    const supported = agent.capabilities?.[key] && typeof agent[method] === 'function';
    if (!entry.active || !supported) {
      const value = unavailable(key,!entry.active ? NOT_READY :
        key === 'models' ? '모델 선택을 지원하지 않습니다.' : '사용량 조회를 지원하지 않습니다.');
      if (key === 'usage') publish(id,value,now());
      return value;
    }
    const slot = entry[key] ??= {};
    if (slot.pending) return slot.pending;
    if (!force && slot.value && now()-slot.time < TTL[key]) return slot.value;
    slot.pending = Promise.resolve().then(async ()=>{
      let value;
      try {
        const data = await agent[method]();
        value = key === 'models' ? normalizeModels(data) : normalizeUsage(data);
      } catch {
        log(id+' '+key+' 조회 실패');
        value = unavailable(key,key==='models' ? '모델 목록을 불러오지 못했습니다.' : '사용량을 불러오지 못했습니다.');
      }
      const current = state(id);
      if (entry !== current) {
        if (key==='usage' && !current.active) publish(id,unavailable(key,NOT_READY),now());
        return unavailable(key,NOT_READY);
      }
      slot.time = now();
      if (key === 'usage' || value.models.length) slot.value = value;
      else slot.value = null;
      if (key === 'usage') publish(id,value,slot.time);
      return value;
    }).finally(()=>{ slot.pending = null; });
    return slot.pending;
  }

  return {
    snapshot,
    async refresh(agentId,{force=false}={}) {
      const ids = agentId == null ? [...agents.keys()] : [agentId];
      await Promise.all(ids.map(id=>read(id,'usage',force)));
      return snapshot();
    },
    async models(agentId) {
      return structuredClone(await read(agentId,'models'));
    },
  };
}

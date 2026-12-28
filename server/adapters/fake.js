import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { normalizeAnswers } from './contract.js';

function createSession({onEvent:emit, permissionMode='ask', resumeId, model, effort}) {
  let active, prompt, stopped = false, remembered = false;
  const sessionId = resumeId || randomUUID();
  function respondApproval(id, decision, by='user') {
    if (prompt?.type !== 'approval' || prompt.id !== id ||
        !['allow','allowSession','deny'].includes(decision)) return false;
    const {resolve} = prompt;
    prompt = null;
    if (decision === 'allowSession') remembered = true;
    emit({type:'approvalResolved',id,decision,by});
    resolve(decision === 'deny' ? '요청이 거절되었습니다.' : '작업을 허용했습니다.');
    return true;
  }
  function respondQuestion(id, answers) {
    if (prompt?.type !== 'question' || prompt.id !== id) return false;
    const values = normalizeAnswers(prompt.questions, answers);
    if (!values) return false;
    const {resolve} = prompt;
    prompt = null;
    resolve('선택한 답변은 ' + values.choice.join(', ') + '입니다.');
    return true;
  }
  function ask(type) {
    const id = randomUUID();
    const questions = [{id:'choice',text:'작업을 계속할까요?',options:[{label:'예'},{label:'아니요'}]}];
    return new Promise(resolve=>{
      prompt = {id,type,resolve,questions};
      if (type === 'question') emit({type,id,questions});
      else if (permissionMode !== 'ask' || remembered)
        respondApproval(id,permissionMode === 'readonly' ? 'deny' : 'allow','auto');
      else emit({type,id,kind:'file',title:'데모 파일 작성',detail:'실제 파일은 생성되지 않습니다.',canAllowSession:true});
    });
  }
  async function run(text, signal) {
    let status = 'completed';
    try {
      emit({type:'session',resumeId:sessionId});
      signal.throwIfAborted();
      // The hub includes earlier messages and a turn footer around the user's text.
      if (text.startsWith('[모여톡 ')) {
        const last = [...text.matchAll(/^사용자: (.*)$/gm)].at(-1);
        text = last ? last[1].replace(/^@(?:fake|데모 AI|모두|전체|all|everyone)\s+/i,'') : '메시지를 확인했습니다.';
      }
      const delay = text.match(/^\/delay\s+(\d+)\s*([\s\S]*)$/);
      const handoff = text.match(/^\/handoff\s+@?(\S+)\s+(.+)$/);
      let reply = '모여톡 데모 응답 · ' + text;
      if (text.trim() === '/model') reply = '모델: ' + (model || 'AI 기본 설정') + ' · 추론 강도: ' + (effort || 'AI 기본 설정');
      else if (text.startsWith('/approve')) reply = await ask('approval');
      else if (text.startsWith('/question')) reply = await ask('question');
      else if (handoff) reply = '다음 작업을 부탁합니다.\n@'+handoff[1]+' 전달: '+handoff[2];
      else if (delay) {
        await sleep(Math.min(Number(delay[1]),60000),null,{signal});
        reply = delay[2] || '기다려 주셔서 감사합니다.';
      }
      for (const part of reply.match(/[\s\S]{1,24}/gu)) {
        await sleep(18,null,{signal});
        emit({type:'delta',text:part});
      }
      signal.throwIfAborted();
      emit({type:'message',text:reply});
    } catch (err) {
      if (signal.aborted) status = 'interrupted';
      else { emit({type:'done',status:'failed',error:err.message}); return; }
    } finally { active = null; }
    emit({type:'done',status});
  }
  async function interrupt() {
    if (!active) return;
    active.controller.abort();
    if (prompt?.type === 'approval') respondApproval(prompt.id,'deny','agent');
    else if (prompt) { prompt.resolve(''); prompt = null; }
    await active?.job;
  }
  return {
    async prepare() {},
    async send(text) {
      if (stopped || active) return emit({type:'done',status:'failed',error:'세션을 사용할 수 없습니다.'});
      const controller = new AbortController();
      active = {controller};
      active.job = run(text,controller.signal);
      await active.job;
    },
    respondApproval, respondQuestion, interrupt,
    async stop() { stopped = true; await interrupt(); },
  };
}

export default {
  id:'fake', name:'데모 AI', kind:'fake',
  capabilities:{approvals:true, questions:true, resume:true, streaming:true, models:true, usage:true},
  async listModels() {
    return {models:[
      {id:'demo-fast',name:'데모 빠른 답변',description:'짧은 질문에 답합니다.',isDefault:true,efforts:[],defaultEffort:null},
      {id:'demo-reason',name:'데모 깊은 생각',description:'추론 강도를 선택할 수 있습니다.',isDefault:false,
        efforts:[{id:'low',description:'빠르게 답합니다.'},{id:'medium',description:'균형 있게 검토합니다.'},
          {id:'high',description:'더 자세히 검토합니다.'}],defaultEffort:'medium'},
    ]};
  },
  async readUsage() {
    const hour = 3600000, now = Date.now();
    const reset = hours => (Math.floor(now/(hours*hour))+1)*hours*hour;
    return {available:true,plan:'데모',windows:[
      {id:'primary',label:'5시간 한도',usedPercent:38,resetsAt:reset(5)},
      {id:'secondary',label:'주간 한도',usedPercent:72,resetsAt:reset(168)},
    ]};
  },
  async detect() { return {installed:true, version:'1.0', path:null, loggedIn:null, note:'데모 전용'}; },
  createSession,
};

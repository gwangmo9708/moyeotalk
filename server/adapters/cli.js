import { execFile } from 'node:child_process';
import { detectProgram, findExecutable, launchSpec, terminateTree } from '../detect.js';

// Fixed arguments use UTF-8 stdin. A function is for older, argv-only CLIs.
export function createCliAdapter({id, name, executable, args=[], env={}, timeout=180000}) {
  const locate = () => executable || findExecutable(id);
  return {
    id, name, kind:'cli',
    capabilities:{approvals:false, questions:false, resume:false, streaming:false, models:false, usage:false},
    async detect() {
      const info = await detectProgram(id, locate());
      if (info.installed) info.note = [info.note,'방의 승인·권한 제어 미지원 · CLI 자체 설정 적용'].filter(Boolean).join(' · ');
      return info;
    },
    createSession({cwd, instructions, onEvent}) {
      let active, stopped = false;
      function emit(event) {
        try { onEvent(event); return true; }
        catch { return false; }
      }
      function terminate(job) {
        job.termination ??= terminateTree(job.child).finally(()=>{
          // A descendant may have inherited these pipes if Windows denied taskkill.
          job.child.stdin?.destroy();
          job.child.stdout?.destroy();
          job.child.stderr?.destroy();
        });
        return job.termination;
      }
      async function interrupt() {
        const job = active;
        if (!job) return;
        job.cancelled = true;
        await Promise.all([terminate(job),job.promise]);
      }
      return {
        async send(text) {
          if (active || stopped) {
            emit({type:'done',status:'failed',error:'세션을 사용할 수 없습니다.'});
            return;
          }
          const job = Promise.withResolvers();
          try {
            const stdin = Array.isArray(args);
            let prompt = [instructions,text].filter(Boolean).join('\n\n');
            if (!stdin && process.platform === 'win32' && prompt.length > 15000) {
              // Reserve room for escaped quotes, the executable, and other flags.
              const prefix = (instructions || '').slice(0,3000)+'\n\n[이전 대화 일부 생략]\n';
              prompt = prefix + text.slice(-(15000-prefix.length));
            }
            const spec = launchSpec(locate(),stdin ? args : args(prompt));
            active = job;
            job.child = execFile(spec.command,spec.args,{
              cwd, env:{...process.env,...env}, windowsHide:true, shell:false,
              killSignal:'SIGKILL', maxBuffer:4*1024*1024, encoding:'utf8',
            }, (error, stdout, stderr)=>{
              clearTimeout(job.timer);
              try {
                if (job.cancelled) emit({type:'done',status:'interrupted'});
                else if (job.timedOut || error || job.inputFailed || !stdout.trim()) {
                  // execFile's error.message may include the entire prompt.
                  const reason = job.timedOut || error?.killed ? '실행 시간 또는 출력 한도 초과' :
                    stderr.trim().slice(-1000) || (error ? '실행 오류 '+error.code :
                      job.inputFailed ? '메시지를 전달하지 못했습니다.' : '응답이 없습니다.');
                  emit({type:'done',status:'failed',error:reason});
                } else if (emit({type:'message',text:stdout.trimEnd()})) {
                  emit({type:'done',status:'completed'});
                } else {
                  emit({type:'done',status:'failed',error:'응답을 대화방에 전달하지 못했습니다.'});
                }
              } finally {
                active = null;
                job.resolve();
              }
            });
            if (timeout > 0) job.timer = setTimeout(()=>{
              job.timedOut = true;
              void terminate(job);
            },timeout);
            job.child.stdin?.on('error',()=>{ job.inputFailed = true; });
            job.child.stdin?.end(stdin ? prompt : undefined,'utf8');
            await job.promise;
          } catch (error) {
            clearTimeout(job.timer);
            if (job.child) await terminate(job);
            active = null;
            emit({type:'done',status:'failed',error:'CLI를 실행하지 못했습니다. '+(error.code || '설정 확인이 필요합니다.')});
          }
        },
        respondApproval:()=>false, respondQuestion:()=>false, interrupt,
        async stop(){ stopped = true; await interrupt(); },
      };
    },
  };
}

export const cliAdapters = [
  createCliAdapter({id:'gemini', name:'Gemini', args:['--approval-mode','plan']}),
  createCliAdapter({id:'copilot', name:'GitHub Copilot',
    args:['--deny-tool=write,shell,url'],
    env:{COPILOT_ALLOW_ALL:'false',COPILOT_ASSISTED_APPROVAL:'false'}}),
];
export default cliAdapters[0];

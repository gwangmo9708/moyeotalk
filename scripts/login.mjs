// Runs inside conhost. The server supplies the executable and the fixed argument list.
// Keep the terminal interactive and leave the CLI's original diagnostics on screen.
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';

const [command, ...args] = process.argv.slice(2);
const {error, status, signal} = spawnSync(command, args, {stdio:'inherit', shell:false});
if (error || status !== 0) {
  process.exitCode = 1;
  console.error('\n로그인을 마치지 못했습니다. 오류 코드', error?.code ?? signal ?? status);
  console.log('위 안내를 확인한 뒤 모여톡에서 다시 시도해 주세요. 창을 닫으려면 Enter를 누르세요.');
  const input = createInterface({input:process.stdin});
  for await (const line of input) break;
}

# 모여톡 AI 어댑터 계약

서버 내부 API다. 브라우저에서 실행 파일 경로, 인수, 어댑터 객체를 받지 않는다.
`server/adapters/index.js`는 기본값과 이름 있는 `adapters`로 배열을 내보낸다.
`getAdapter(id)`는 미등록이면 undefined다. `getAdapters({fakeAgents:true})`는 데모 AI를 포함한 배열을 돌려준다.
`cli.js`의 기본값은 Gemini이고, `cliAdapters`는 Gemini와 Copilot 배열이다. 데모용 fake는 직접 import하거나
서버 시작 전에 `MOYEOTALK_FAKE=1`로 목록에 넣는다. Claude 모듈이 존재하면 기본 export를 사용한다.

## 세션

- 어댑터는 `{id, name, kind, capabilities, detect(), createSession(opts)}`다. 종류는 claude, codex, cli, fake다.
- `capabilities`의 approvals, questions, resume, streaming은 각각 boolean이다.
- `detectAll(adapters)`는 등록 순서로 위 메타데이터와 installed, version, path, loggedIn, note를 합친다.
  version, path는 모르면 null이다. loggedIn은 true, false 또는 확인 불가인 null이다. 미설치와 미로그인을 구별한다.
- `createSession({roomId, cwd, permissionMode, resumeId?, instructions?, onEvent})`는 동기다.
  cwd는 서버가 정한 절대 경로다. 세션은 방과 멤버별로 분리한다. 권한이나 작업 폴더가 바뀌면 stop 후 다시 만든다.
- `await session.send(text)`는 턴 단위다. 호출자는 직렬화한다. 실패도 done으로 알리고 resolve한다.
  onEvent는 동기 콜백이며 예외를 던지지 않아야 한다. DB 저장 순서는 호출자가 보장한다.
- `respondApproval(id, 'allow'|'allowSession'|'deny')`, `respondQuestion(id, { [questionId]: string[] })`는
  처리 여부를 boolean으로 반환한다. 단일 답은 문자열도 허용한다. 옵션은 label을 보낸다.
  승인과 질문의 id는 요청마다 새로 발급한 불투명 문자열이다. 이전 요청, 중복 응답, 지원하지 않는 허용 범위는 false다.
- `await interrupt()`는 현재 턴만, `await stop()`은 세션 전체를 종료한다. 둘 다 반복 호출할 수 있다.
  대기열 취소는 오케스트레이터가 담당한다. 턴 종료나 서버 재시작 시 남은 질문 및 승인 카드는 비활성화한다.

## 이벤트

`contract.js`의 `isAdapterEvent(ev)`는 boolean을 반환하고 `assertAdapterEvent(ev)`는 잘못된 입력에 TypeError를 던진다.

| type | 추가 필드 | 처리 |
| --- | --- | --- |
| session | resumeId | 저장할 제공자 스레드 ID |
| delta | text | 임시 말풍선에 추가 |
| message | text | 완성본으로 임시 말풍선을 교체. 턴당 여러 번 가능 |
| activity | id, kind(command/file/tool/thinking), title, detail?, status(started/completed/failed) | 같은 id의 상태 갱신 |
| approval | id, kind(command/file/permission/tool), title, detail, canAllowSession | 작업, 경로, 범위를 확인한 뒤 응답 |
| approvalResolved | id, decision(allow/allowSession/deny), by(user/auto/agent) | 자동 거절은 선행 카드가 없을 수 있음 |
| question | id, questions 배열 | 항목은 {id, text, options?: [{label, description?}], multiSelect?: boolean} |
| done | status(completed/interrupted/failed), error? | send마다 마지막에 한 번. 실패하면 error 문자열 포함 |
| error | message, fatal | 진단용. 턴 종료는 done으로 판별 |

질문은 respondQuestion이 성공하면 닫는다. 메시지 본문으로 승인을 대체하지 않는다.
완료한 턴의 최종 message만 인계 대상으로 삼는다. 진행 중 새 메시지를 놓치지 않도록
전송 시점에 포함한 마지막 메시지 ID를 보관한다. completed와 interrupted에서는 이 ID로
멤버의 전달 위치(deliveredSeq)를 갱신한다. 중단한 지시가 세션에 이미 들어갔을 수 있어
다음 턴에 자동으로 다시 보내지 않는다. failed에서만 전달 위치를 유지하고 다음 턴에 재전달한다.
전달 위치는 제공자의 수신 확인을 뜻하지 않는다. 접속 도중 중단하거나 세션을 지원하지 않는 CLI를
중단했다면 이전 요청이 남지 않을 수 있으므로 필요한 지시는 새 메시지로 보낸다.

Codex가 해석할 수 없는 출력은 건너뛰고 턴당 한 번만 비치명적 error를 보낸다.
진행 중 10분 동안 응답이 없을 때도 비치명적 error를 보내며 턴은 계속 유지한다.
사용자의 승인이나 답변을 기다리는 동안에는 이 시간을 세지 않는다.

## 권한과 한계

Codex는 stdio app-server를 세션별로 실행한다. thread/start 또는 thread/resume 때 동일한 cwd와 정책을 지정한다.
readonly는 read-only와 untrusted 조합에서 올라오는 승인 요청을 자동 거절한다.
ask는 read-only와 on-request로 시작한다. 읽기 전용 샌드박스 안에서 허용되는 명령은 자동 실행하며,
쓰기 등 추가 권한을 Codex가 요청할 때 승인 카드를 표시한다. 모든 명령에 승인을 요구하는 모드는 아니다.
Windows에서 Codex 샌드박스가 비활성화되어 있거나 별도 실행 규칙이 적용되면 읽기 명령에도 승인을 요구할 수 있다.
이때 모여톡은 명령 문자열을 보고 자동 허용하지 않는다.
명령 카드에는 이유와 명령 본문을 표시한다. 표준 PowerShell 래퍼만 화면에서 생략하고
방과 다른 작업 폴더나 추가 권한이 있으면 함께 표시한다. 실제 실행 요청은 변경하지 않는다.
auto는 workspace-write와 on-request로 시작하고 샌드박스 밖의 권한 요청을 카드로 보낸다.
Codex가 안전한 읽기로 분류한 명령은 자체 실행할 수 있다. 모든 프로세스 생성에 대한 사전 심사나
외부 도구의 접근 통제를 보장하지 않는다. 샌드박스가 차단한 작업은 승인 요청 없이 실패할 수도 있다.
allowSession은 해당 제공자 세션의 해당 권한에만 적용한다. 재개 실패 시 새 스레드로 몰래 전환하지 않는다.

범용 CLI는 각 턴을 독립 실행한다. 방의 승인·질문·재개를 지원하지 않으므로 UI에 note를 표시한다.
Gemini와 Copilot은 고정 인수 배열을 쓰고 방 지침과 대화를 UTF-8 표준입력으로 받는다.
인수 함수로 정의한 구형 CLI만 Windows에서 긴 프롬프트를 줄여 최신 대화를 우선 전달한다.
Windows에서 프로세스를 종료할 때 taskkill로 자식 프로세스까지 종료를 시도한다.
운영체제가 이를 거부하면 직접 실행한 프로세스만 종료할 수 있다.
CLI 자체의 권한 정책을 사용하며 모여톡이 격리를 보장하지 않는다. 자동 승인 플래그를 추가하지 않는다.
fake는 /approve, /question, /handoff 이름 내용, /delay 밀리초 내용으로 시연한다.
전체 테스트는 `node --experimental-sqlite --test`로 실행한다. Node 22.11에서는 디렉터리 인수 대신
테스트 파일 경로를 지정하거나 자동 탐색을 쓴다. 실제 모델 테스트는 MOYEOTALK_LIVE=1일 때만 실행하며
로그인과 모델 연결이 필요하다.

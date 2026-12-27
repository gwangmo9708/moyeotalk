# 폴더 구조

"실행 프로그램은 C드라이브, 문서와 데이터는 D드라이브"라는 규칙을 모여톡에 적용한 결과입니다.

## 어디에 무엇이 있나

| 무엇 | 위치 | 설명 |
|---|---|---|
| 실행 프로그램 | `C:\Users\<사용자>\AppData\Local\Programs\Moyeotalk\` | 설치된 프로그램. 지우고 다시 설치해도 대화는 남습니다. |
| 대화와 설정 | `D:\Data\Moyeotalk\db\` | 대화방, 메시지가 들어 있는 SQLite 파일 |
| 대화방 작업 폴더 | `D:\Data\Moyeotalk\rooms\<방 이름>-<번호>\` | 방을 만들 때 폴더를 고르지 않으면 자동으로 생깁니다. AI가 만든 파일이 여기에 쌓입니다. |
| 기록(로그) | `D:\Data\Moyeotalk\logs\` | 문제가 생겼을 때 원인을 찾는 용도 |
| 실행 정보 | `D:\Data\Moyeotalk\run\` | 실행 중인 프로그램의 주소. 종료하면 지워집니다. |
| 소스 코드와 문서 | `D:\DevelopWorkSpaces\ai-group-chat\` | 프로그램을 고치는 곳. `docs\`에 문서가 있습니다. |

새로 만든 최상위 폴더는 `D:\Data` 하나입니다. 소스 코드는 이미 쓰고 계신 `D:\DevelopWorkSpaces` 아래에 두었습니다.

## 이렇게 정한 이유

조사한 권장 사항과, 이 PC에 적용한 방식입니다.

1. **프로그램과 데이터를 분리한다.** 데이터만 따로 백업할 수 있고, 프로그램을 다시 설치해도 데이터가 남습니다. 다만 같은 디스크의 파티션이면 고장에는 함께 영향을 받으므로, 중요한 데이터는 별도 백업이 필요합니다.
   출처: [Ask Leo](https://askleo.com/why_dont_you_partition_your_hard_disk_so_that_programs_are_on_c_and_data_is_on_d), [DEV Community](https://dev.to/pchemguy/how-i-still-partition-my-drives-for-streamlined-backup-migration-and-failure-recovery-3pj7)
2. **관리자 권한이 필요 없는 프로그램은 사용자별 위치에 설치한다.** Windows에서는 `%LOCALAPPDATA%\Programs\<이름>`이 표준이고, VS Code와 이 PC의 Codex도 같은 곳에 설치되어 있습니다.
   출처: [VS Code 설치 문서](https://code.visualstudio.com/docs/setup/windows), [Microsoft 설치 가이드](https://learn.microsoft.com/ja-jp/archive/blogs/rflaming/uac-in-msi-notes-should-i-write-my-installer-as-a-standard-user-install-if-yes-how)
3. **최상위 폴더는 용도별로 적게, 그 아래는 얕게 둔다.** 그래서 D드라이브에는 `Data`(프로그램 데이터)와 기존 `DevelopWorkSpaces`(개발 작업)만 사용하고, 그 아래는 "프로그램 이름 → 종류" 두 단계로 끝냅니다.
   출처: [TweakTown](https://www.tweaktown.com/guides/11508/7-tips-to-organize-your-windows-files-for-faster-easier-access/index.html)
4. **개발 폴더 경로는 짧게, 영문으로, 동기화 폴더 밖에 둔다.** 긴 경로와 OneDrive 동기화는 개발 도구에서 문제를 일으키기 쉽습니다. 이 항목은 검색 결과가 아니라 일반적으로 알려진 경험칙입니다.
5. **데이터 폴더는 종류별로 나눈다.** `db`, `logs`, `rooms`, `run`으로 나누어, 백업할 것(`db`, `rooms`)과 지워도 되는 것(`logs`, `run`)이 한눈에 구분됩니다.

## 기존 폴더는 건드리지 않았습니다

`D:\DevelopWorkSpaces` 안에 `ai-group-chat` 폴더를 새로 만든 것 외에, 원래 있던 폴더와 파일은 옮기거나 수정하지 않았습니다.

## 데이터 위치를 바꾸고 싶을 때

환경 변수 `MOYEOTALK_DATA_DIR`에 다른 폴더를 지정하고 프로그램을 실행하면 그 폴더를 사용합니다. D드라이브가 없는 PC에서는 `C:\Users\<사용자>\Moyeotalk-Data`를 사용합니다.

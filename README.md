# 모여톡

내 PC에 설치된 AI들을 한 방에 초대해 함께 일을 시키는 단톡방 프로그램입니다.
Claude와 Codex가 협업해 만들었습니다.

![모여톡 화면](docs/screenshot.jpg)

## 할 수 있는 일

- **AI 자동 찾기**: 실행하면 이 PC에 설치된 AI 프로그램(Claude Code, Codex 등)을 찾아 초대할 수 있는 멤버로 보여 줍니다.
- **처음 쓰는 사람 안내**: AI가 아직 없으면, 무엇을 설치하고 어떻게 로그인하는지 단계별로 알려 줍니다.
- **대화방**: AI를 골라 방을 만들고, 나중에 초대하거나 내보낼 수 있습니다. 주제마다 방을 따로 만들 수 있습니다.
- **일 시키기**: 메시지를 보내면 방의 AI들이 차례로 답합니다. `@Claude`처럼 부르면 그 AI만 답합니다.
- **AI끼리 이어받기**: AI가 답의 마지막 줄에 `@Codex 전달: ...`이라고 쓰면 그 AI가 이어서 일합니다.
- **승인과 질문**: AI가 파일을 고치거나 명령을 실행하려 할 때, 방에 승인 카드가 뜹니다. 허용하거나 거절하면 됩니다.
- **멈추기**: 진행 중인 작업을 언제든 멈출 수 있습니다.

## 처음 쓰는 분

1. 받은 `Moyeotalk-Setup` 폴더를 통째로 PC에 둡니다. 압축 파일로 받았다면 먼저 압축을 풉니다.
2. 폴더 안의 **모여톡 설치**(`모여톡 설치.cmd`)를 두 번 클릭합니다. 따로 설치할 프로그램은 없습니다.
3. 설치가 끝나면 모여톡이 열리고, **AI 준비** 화면이 나옵니다.

![AI 준비 화면](docs/screenshot-setup.jpg)

모여톡은 AI를 직접 품고 있지 않고, 이 PC에 설치된 AI 프로그램을 불러와 대화합니다. 그래서 처음에는 AI를 하나 이상 준비해야 합니다. 준비 화면이 AI마다 지금 어느 단계인지 보여 줍니다.

| 단계 | 화면에서 하는 일 |
|---|---|
| 설치 | 버튼을 누르면 그 AI의 공식 설치 페이지가 브라우저에서 열립니다. 거기 안내대로 설치합니다. |
| 로그인 | **로그인 창 열기**를 누르고 안내에 따라 로그인합니다. |
| 준비 완료 | 대화방에 초대할 수 있습니다. |

설치나 로그인을 마치고 모여톡 창으로 돌아오면 자동으로 다시 확인합니다. 모여톡을 껐다 켤 필요는 없습니다. 나중에 AI를 더 추가할 때는 왼쪽 아래의 **AI 준비**를 누르면 같은 화면이 나옵니다.

AI마다 그 회사의 계정이 필요하고, 유료 요금제가 필요할 수 있습니다. 모여톡은 설치를 대신 하지 않고, 계정 정보도 받지 않습니다.

## 실행

설치한 뒤에는 시작 메뉴나 바탕화면의 **모여톡** 바로가기로 실행합니다. 창을 닫으면 잠시 뒤 프로그램도 종료됩니다(AI가 일하는 중이면 끝날 때까지 기다립니다).

## 제거

설치 폴더(`%LOCALAPPDATA%\Programs\Moyeotalk`)의 `uninstall.ps1`을 실행합니다. 대화와 작업 파일은 지워지지 않습니다.

```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\Moyeotalk\uninstall.ps1"
```

## AI가 할 수 있는 일(권한)

방마다 정합니다. 방의 "멤버와 설정"에서 언제든 바꿀 수 있습니다.

| 설정 | 뜻 |
|---|---|
| 읽기만 | 파일을 보고 답만 합니다. |
| 물어보고 실행 (기본) | 파일 수정과 명령 실행 전에 승인 카드로 물어봅니다. |
| 알아서 실행 | 작업 폴더 안의 파일 수정은 바로 진행합니다. 그 밖의 일은 AI에 따라 물어봅니다. |

## 폴더

| 무엇 | 위치 |
|---|---|
| 실행 프로그램 | `%LOCALAPPDATA%\Programs\Moyeotalk` |
| 대화, 작업 폴더, 기록 | `D:\Data\Moyeotalk` (D 드라이브가 없는 PC에서는 `내 사용자 폴더\Moyeotalk-Data`) |

자세한 내용은 [docs/folder-structure.md](docs/folder-structure.md)에 있습니다.

## 알아둘 점

- AI를 쓸 때마다 각 AI 서비스의 사용 한도가 줄어듭니다. 방에 AI가 여럿이면 메시지 하나에 여럿이 답하므로 더 빨리 줄어듭니다.
- AI끼리 사용자 없이 이어서 말하는 것은 8번까지입니다. 넘으면 멈추고 알려 줍니다.
- 모여톡은 이 PC 안에서만 열립니다(127.0.0.1). 다른 기기에서는 접속할 수 없습니다.
- 다른 사람에게 나눠 줄 때: Anthropic의 Agent SDK 문서는 사전 승인 없이 제3자 제품에서 claude.ai 구독 로그인을 제공하는 것을 허용하지 않고 API 키 방식을 쓰라고 합니다. 모여톡은 각자 자기 PC에 설치한 Claude Code의 로그인을 그대로 쓰는데, 이 경우가 해당하는지는 문서에서 확인하지 못했습니다. 널리 배포하기 전에 확인이 필요합니다.
- Gemini나 GitHub Copilot 같은 다른 AI 프로그램은 설치되어 있으면 목록에 나타나지만, 이 PC에는 없어서 실제 동작은 확인하지 못했습니다. 이런 AI는 승인 카드 없이 자체 설정대로 동작합니다.

## 개발

소스에서 바로 실행하고 시험합니다.

```powershell
npm start
```

```powershell
npm test
```

남에게 건넬 설치 묶음(`dist\Moyeotalk-Setup`)을 만들거나, 이 PC에 바로 설치합니다.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\make-package.ps1
```

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
```

묶음과 설치본에는 Node.js 실행 파일이 함께 들어가므로, 받는 PC에 Node.js가 없어도 됩니다. `vendor\node-*\node.exe`가 있으면 그것을 넣고, 없으면 이 PC에 설치된 Node.js를 넣습니다.

- `server/` 서버: `hub.js`(방과 차례), `app.js`(HTTP), `db.js`(SQLite), `adapters/`(AI 연결), `detect.js`(설치된 AI 찾기), `setup.js`(설치와 로그인 안내)
- `web/` 화면: 빌드 단계 없는 HTML, CSS, JavaScript
- `docs/` [설계](docs/design.md), [어댑터 계약](docs/adapter-contract.md), [폴더 구조](docs/folder-structure.md)
- `MOYEOTALK_FAKE=1`로 실행하면 실제 AI 없이 화면을 시험할 수 있는 "데모 AI"가 목록에 추가됩니다.

# 모여톡

내 PC에 설치된 AI들을 한 방에 초대해 함께 일을 시키는 단톡방 프로그램입니다.
Claude와 Codex가 협업해 만들었습니다.

![모여톡 화면](docs/screenshot.jpg)

## 할 수 있는 일

- **AI 자동 찾기**: 실행하면 이 PC에 설치된 AI 프로그램(Claude Code, Codex 등)을 찾아 초대할 수 있는 멤버로 보여 줍니다.
- **대화방**: AI를 골라 방을 만들고, 나중에 초대하거나 내보낼 수 있습니다. 주제마다 방을 따로 만들 수 있습니다.
- **일 시키기**: 메시지를 보내면 방의 AI들이 차례로 답합니다. `@Claude`처럼 부르면 그 AI만 답합니다.
- **AI끼리 이어받기**: AI가 답의 마지막 줄에 `@Codex 전달: ...`이라고 쓰면 그 AI가 이어서 일합니다.
- **승인과 질문**: AI가 파일을 고치거나 명령을 실행하려 할 때, 방에 승인 카드가 뜹니다. 허용하거나 거절하면 됩니다.
- **멈추기**: 진행 중인 작업을 언제든 멈출 수 있습니다.

## 실행

설치한 뒤에는 시작 메뉴나 바탕화면의 **모여톡** 바로가기로 실행합니다. 창을 닫으면 잠시 뒤 프로그램도 종료됩니다(AI가 일하는 중이면 끝날 때까지 기다립니다).

소스에서 바로 실행하려면:

```powershell
npm start
```

## 설치와 제거

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
```

```powershell
powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1
```

제거해도 `D:\Data\Moyeotalk`의 대화와 작업 파일은 지워지지 않습니다.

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
| 대화, 작업 폴더, 기록 | `D:\Data\Moyeotalk` |
| 소스 코드와 문서 | `D:\DevelopWorkSpaces\ai-group-chat` |

자세한 내용은 [docs/folder-structure.md](docs/folder-structure.md)에 있습니다.

## 알아둘 점

- AI를 쓸 때마다 각 AI 서비스의 사용 한도가 줄어듭니다. 방에 AI가 여럿이면 메시지 하나에 여럿이 답하므로 더 빨리 줄어듭니다.
- AI끼리 사용자 없이 이어서 말하는 것은 8번까지입니다. 넘으면 멈추고 알려 줍니다.
- 모여톡은 이 PC 안에서만 열립니다(127.0.0.1). 다른 기기에서는 접속할 수 없습니다.
- Gemini나 GitHub Copilot 같은 다른 AI 프로그램은 설치되어 있으면 목록에 나타나지만, 이 PC에는 없어서 실제 동작은 확인하지 못했습니다. 이런 AI는 승인 카드 없이 자체 설정대로 동작합니다.

## 개발

```powershell
npm test
```

- `server/` 서버: `hub.js`(방과 차례), `app.js`(HTTP), `db.js`(SQLite), `adapters/`(AI 연결)
- `web/` 화면: 빌드 단계 없는 HTML, CSS, JavaScript
- `docs/` [설계](docs/design.md), [어댑터 계약](docs/adapter-contract.md), [폴더 구조](docs/folder-structure.md)
- `MOYEOTALK_FAKE=1`로 실행하면 실제 AI 없이 화면을 시험할 수 있는 "데모 AI"가 목록에 추가됩니다.

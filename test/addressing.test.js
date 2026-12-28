import assert from 'node:assert/strict';
import test from 'node:test';
import { addressees } from '../server/addressing.js';

const members = [
  { id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' },
  { id: 'gemini', name: 'Gemini' }, { id: 'copilot', name: 'GitHub Copilot' },
];
const pair = members.slice(0, 2);
const all = members.map(m => m.id);

function check(room, expected, messages) {
  for (const message of messages) assert.deepEqual(addressees(message, room), expected, message);
}

test('두 AI 중 이름으로 지목하거나 다른 AI를 제외한다', () => {
  check(pair, ['claude'], [
    '클로드만 대답해 봐', '클로드야 이거 어떻게 생각해?', '클로드 이거 봐줘', '클로드가 먼저 대답해 봐',
    '코덱스는 가만히 있어', '코덱스가 만든 파일 클로드가 검토해 줘', '클로드야, 코덱스가 한 말 어떻게 생각해?',
  ]);
  check(pair, ['codex'], [
    '코덱스 너는 왜 대답 하려다가 말아. 뭐야?', 'Codex, 테스트 돌려 줘', '이거 좀 봐줘 코덱스',
    '코덱스는 어떻게 생각해?', '이건 코덱스가 해줘', '클로드 빼고 대답해', '@codex 이거 봐줘',
  ]);
});

test('일반적인 대화와 제품명, 방에 없는 이름, 모호한 지목은 전원', () => {
  check(pair, ['claude', 'codex'], [
    '클로드 코덱스 둘이 상의해 봐', '클로드랑 코덱스 둘 다 대답해', '다들 어떻게 생각해?',
    '클로드가 만든 파일 열어 줘', '클로드가 방금 말한 거 맞아?', '클로드가 말해 준 대로 해 줘',
    '클로드 코드 설치 방법 알려줘', 'Claude Code랑 Codex 차이 설명해 줘', '클로드만큼 빨리 답해 줘',
    '코덱스한테 물어봐', '@Claude야, @Codex랑 같이 해', '@모두 확인', '클로드만 말고 코덱스도 대답해',
    '제미나이야 뭐해', '코덱스 앱에서', 'Codex CLI 버전', 'Claude Desktop 설치', 'codexes', 'preclaude',
    '클로드랑 비교해 줘', '코덱스와 비슷한 도구가 있어?', '클로드가 작성한 글을 읽어 줘',
  ]);
});

test('여러 명을 부르면 방 순서를 유지하고 명시적인 멘션을 우선한다', () => {
  check(members, ['claude', 'codex'], [
    '코덱스 클로드 둘이 상의해', '클로드랑 코덱스, 이거 봐', '클로드랑 코덱스 둘 다 대답해',
    '코덱스만, 클로드만 부탁해', '@Codex랑 @클로드야 @codex', '코덱스: 점검\n  Claude야 도와줘',
  ]);
  check(members, ['gemini'], ['제미나이님 부탁해', '제미니!', '@제미니 클로드만 대답해', '코덱스야 제미니만 답해']);
  check(members, ['copilot'], ['코파일럿?', '코파일롯 넌 어때', 'GitHub Copilot, 답해', 'COPILOT야', '@github copilot']);
  check(members, all, ['@all @claude', '@Everyone 코덱스만', '@전체 확인', '클로드만 말고 코덱스도 대답해']);
  check(members, ['codex'], ['코덱스 씨', '이제 코덱스 네가 해', '코덱스는 왜 그래?', '코덱스도 말해 봐',
    '이건 코덱스가 지금 먼저 검토해 줘!', '클로드는 빼고 코덱스도 대답해', '@allison @codex']);
});

test('제외만 있으면 나머지를 부르고 아무도 남지 않으면 전원을 부른다', () => {
  check(members, all.slice(1), ['클로드는 빼고', '클로드 말고', '클로드 제외하고', '클로드는 대답하지 마',
    '클로드는 조용히 해', '클로드는 쉬어', '클로드야, 대답하지 마']);
  check(pair, all.slice(0, 2), ['클로드 빼고 코덱스 빼고', '']);
  check([], [], ['@모두', '안녕']);
  check([members[0]], ['claude'], ['클로드 빼고']);
  check([...pair, { id: 'bot', name: 'C++' }], ['bot'], ['C++, 대답해']);
});

test('붙여 넣은 대화에서 화자 표시와 가운데 줄은 지목으로 세지 않는다', () => {
  check(pair, all.slice(0, 2), [
    'Claude\n네, 저 혼자 답합니다.\n\n이게 무슨 뜻이야?',
    '오후 10:45\nCodex\n“클로드만 대답해 봐”라고 하셔서 제 차례가 왔지만…\n\n이거 왜 이런 거야?',
    'Codex:\n오류가 났어',
    '로그를 봐 줘\nClaude 오후 10:45',
    '로그 시작\n클로드만 답해\n@Codex 확인\n로그 끝',
  ]);
  check(members, ['claude'], [
    '클로드야\n이 로그 좀 봐줘\nCodex\n에러: 실패',
    '\n  클로드야\r\n  @모두 확인\r\n\r\n로그 끝\n',
    'Codex: 오전 9:05\n클로드만 설명해 줘',
    '클로드야 봐줘\nCodex',
    '클로드', '  클로드  \n', '@Claude\n이거 읽어 줘',
  ]);
  check(members, ['codex'], ['코덱스!', '이유가 뭐야?\nClaude:\n\n코덱스가 설명해 봐']);
});

test('따옴표나 백틱 안의 지목과 멘션은 바깥의 요청에 영향을 주지 않는다', () => {
  for (const [left, right] of [['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['`', '`']]) {
    check(members, all, ['아까 내가 ' + left + '클로드만 대답해 봐' + right + '라고 했잖아. 그때 왜 둘 다 움직였어?']);
    check(members, ['codex'], [
      left + '@모두 @클로드' + right + ' 이거 코덱스가 설명해 줘',
      '코덱스야 ' + left + '클로드만 답해' + right + '는 무슨 뜻이야?',
    ]);
  }
  check(members, ['claude'], ['클로드야 이거 봐\n```\n@모두\n@코덱스 확인\n```', '“@Codex\n@모두” 클로드만 답해']);
});

test('이어진 이름은 마지막 이름 뒤의 지목과 제외를 함께 적용한다', () => {
  const three = members.slice(0, 3);
  check(three, ['claude', 'codex'], [
    '이건 클로드랑 코덱스가 해줘', '클로드랑 코덱스만 대답해', '이건 코덱스와 클로드가 검토해 줘',
    '내 생각에는 클로드, 코덱스만 대답해', '이제 클로드랑 코덱스야 대답해 줘',
  ]);
  check(three, ['gemini'], ['클로드랑 코덱스는 빼고', '클로드, 코덱스 제외하고 대답해']);
  check(three, all.slice(0, 3), ['이 문서 클로드, 코덱스 순서로 검토해']);
  check(three, ['claude'], ['클로드, 코덱스가 한 말 어떻게 생각해?']);
  check(members, ['claude', 'codex', 'gemini'], ['이건 제미니, 코덱스랑 클로드만 부탁해']);
});

test('서술과 일반 의문문은 열어 두고 명령과 부탁만 지목으로 본다', () => {
  check(members, all, [
    '클로드가 이상해', '클로드가 필요해', '코덱스가 잘해?', '클로드가 검토해?', '코덱스가 확인해 줘?',
    '클로드가 답을 잘해', '클로드가 만든 파일 열어 줘', '코덱스가 작성한 내용을 수정해 줘',
  ]);
  check(members, ['claude'], [
    '코덱스 대신 클로드가 해', '클로드가 해 줘', '클로드가 해 봐', '클로드가 해 주세요',
    '클로드가 해 줄래?', '클로드가 맡아', '클로드가 정리해', '클로드가 먼저 해 볼래?', '클로드가 검토할래?',
    '코덱스 수고했어. 클로드는 이거 정리해 줘',
  ]);
});

test('마지막 이름의 마침표와 웃음 표시를 허용하고 기존의 분명한 호출을 유지한다', () => {
  check(pair, ['codex'], ['이거 봐줘 코덱스.', '이거 봐줘 코덱스~', '이거 봐줘 코덱스 ㅋㅋ', '다시 해 Codexㅎㅎ',
    '코덱스 응답 속도가 왜 이래?', '클로드 말고 다른 방법 없어?']);
  check(pair, ['claude'], ['클로드는 왜 저렇게 느린지 모르겠네']);
  check(pair, all.slice(0, 2), ['음 클로드 이건 어때']);
});

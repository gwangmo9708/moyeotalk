export const ALIASES = {
  claude: ['클로드'],
  codex: ['코덱스'],
  gemini: ['제미나이', '제미니'],
  copilot: ['코파일럿', '코파일롯', 'copilot'],
};

const everyone = /(?<![\w가-힣@])@(?:모두|전체|all|everyone)(?!\w)/u;
const product = /^\s*(?:code|cli|app|desktop|코드|앱|데스크톱|데스크탑)(?!\w)/u;
const excluded = /^(?:는|은|을|를|도|야|아|님|씨)?\s*(?:[,，]\s*)?(?:빼고|빼줘|말고|제외(?:하고|해|해줘)?|가만히\s*있어|조용히\s*해|쉬어|쉬세요|(?:대답|답변|답|응답|말|참여)\s*하지\s*(?:마|말아|말고|마세요|마라))(?:요|줘|세요)?(?![가-힣\w])/u;
const vocative = /^(?:(?:야|아|님|씨|\s+씨)(?![가-힣\w])|\s*[,，:：?!？！]|\s+(?:너|넌|너는|네가|니가|너도|너가)(?![가-힣\w]))/u;
const question = /^(?:는|은)\s*(?:어떻게|어때|어떤|어떻|왜|무엇|뭐|뭘|어디|언제|누구)/u;
const separator = /^(?:\s+|\s*(?:이?랑|와|과|하고|그리고|[,，、·/&+])\s*)$/u;
const speaker = /^(?:[:：]\s*)?(?:(?:오전|오후)?\s*\d{1,2}:\d{2}(?::\d{2})?)?$/u;
const quoted = /```[\s\S]*?```|`[^`]*`|"(?:[^"\\]|\\.)*"|(?<![a-z])'(?:[^'\\]|\\.)*'|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』/gu;

function addressLines(text) {
  // Preserve line boundaries and keep a quotation from making two names look adjacent.
  const lines = text.toLowerCase().replace(quoted, part => part.replace(/[^\r\n]+/g, '\uFFFC'))
    .split(/[\r\n]+/).map(line => line.trim()).filter(Boolean);
  return lines.length > 2 ? [lines[0], lines.at(-1)] : lines;
}

// Bare "해" can also end a description ("이상해"). Only accept familiar task verbs.
const task = /^(?:(?:대답|답|답변|말|설명|검토|확인|정리|수정|시작|진행|계속|분석|작성|요약|번역|테스트|실행|처리|비교|점검|검증|완성|마무리)?(?:해|하세요|해라)|맡아|봐|줘)요?$/u;
const favor = /^[가-힣]{0,12}[해어아여워와려춰]\s?(?:줘|봐|주세요|보세요|보자|줘봐)요?$/u;
const invitation = /^(?:[가-힣]{0,12}할래|(?:[가-힣]{0,12}[해어아여워와려춰]\s?)?(?:줄래|볼래))요?$/u;

// Limit the words before an imperative so "클로드가 만든 파일 열어 줘" stays a general request.
function request(tail) {
  if (!/^[이가도는은]/.test(tail) || tail.length > 100) return false;
  const words = tail.slice(1).trim().replace(/[.!?~。？！]+$/u, '').split(/\s+/, 7);
  for (let i = 0; i < 2 && /^(?:먼저|직접|한번|다시|지금|바로|빨리|좀|함께|대신|잘|간단히|자세히|각자)$/.test(words[0]); i++) words.shift();
  if (/^(?:이거|그거|저거|테스트|답변|대답|검토|확인|정리|설명|코드|[가-힣]{1,10}[을를])$/u.test(words[0])) words.shift();
  if (words.length > 2) return false;
  const verb = words.join(' ');
  if (invitation.test(verb)) return true;
  return !/[?？]/u.test(tail) && (task.test(verb) || favor.test(verb));
}

// Apply the final particle to a whole run of names, even in the middle of a sentence.
function groups(line, mention, names) {
  const result = [];
  for (const match of line.matchAll(mention)) {
    const [, at, word] = match;
    const previous = result.at(-1);
    const end = match.index + match[0].length;
    const member = { explicit: Boolean(at), ids: names.get(word) };
    if (previous && separator.test(line.slice(previous.end, match.index))) {
      previous.members.push(member);
      previous.end = end;
    } else {
      result.push({ members: [member], start: match.index, firstEnd: end, end });
    }
  }
  return result;
}

function called(tail, leading, lastLine) {
  if (product.test(tail)) return false;
  if (vocative.test(tail) || question.test(tail) || request(tail)) return true;
  if (lastLine && /^[\s.~…。～ㅋㅎ]*$/u.test(tail)) return true;
  if (!leading || !/^\s/u.test(tail)) return false;
  // "코덱스 대신 클로드가 해" and a thank-you before a new request.
  return !/^\s+(?:대신에?(?:\s|$)|(?:수고했어|고생했어|고마워|감사해)요?[.!。！]+\s*\S)/u.test(tail);
}

/** Resolve explicit mentions first. Ambiguous prose keeps the whole room in the conversation. */
export function addressees(text, members) {
  const all = members.map(m => m.id);
  if (members.length < 2) return all;
  const lines = addressLines(text);
  if (lines.some(line => everyone.test(line))) return all;
  const names = new Map();
  for (const { id, name } of members) {
    const key = id.toLowerCase();
    const aliases = Object.hasOwn(ALIASES, key) ? ALIASES[key] : [];
    for (const alias of [name, id, ...aliases]) {
      if (!alias) continue;
      const word = alias.toLowerCase();
      if (!names.has(word)) names.set(word, new Set());
      names.get(word).add(id);
    }
  }
  const pattern = [...names.keys()].sort((a, b) => b.length - a.length)
    .map(s => s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')).join('|');
  const mention = new RegExp('(?<![\\w가-힣@])(@?)(' + pattern + ')(?!\\w)', 'gu');
  const explicit = new Set(), only = new Set(), skip = new Set(), call = new Set();
  let ambiguous = false;
  for (const [i, line] of lines.entries()) {
    for (const group of groups(line, mention, names)) {
      for (const member of group.members) {
        if (member.explicit) for (const id of member.ids) explicit.add(id);
      }
      if (explicit.size) continue;
      const leading = group.start === 0;
      const tail = line.slice(group.end);
      if (lines.length > 1 && leading && group.members.length === 1 && speaker.test(tail.trim())) continue;
      let target;
      if (/^만\s*(?:말고|아니라|아니고|빼고|제외)/u.test(tail)) ambiguous = true;
      else if (/^만(?:이|은|요)?(?![가-힣\w])/u.test(tail)) target = only;
      else if (excluded.test(tail)) target = skip;
      else if (called(tail, leading, i === lines.length - 1)) target = call;
      else if (leading && /^\s*[,，]/u.test(line.slice(group.firstEnd))) {
        // "클로드, 코덱스가 한 말 …" names the listener before the subject.
        for (const id of group.members[0].ids) call.add(id);
      }
      if (target) for (const member of group.members) for (const id of member.ids) target.add(id);
    }
  }
  if (explicit.size) return all.filter(id => explicit.has(id));
  if (ambiguous) return all;
  if (only.size) return all.filter(id => only.has(id));
  const result = all.filter(id => (!call.size || call.has(id)) && !skip.has(id));
  return result.length ? result : all;
}

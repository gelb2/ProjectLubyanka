// Finds the clauses of an answer that state something done or absent. A claim is a clause whose predicate is that
// action: plans, questions, negations, conditions, quoted text and other people's words are not claims.
const P = '(?:을|를|은|는|도|까지|이|가)?';
const D = '(?:했|됐|되었|하였|마쳤|끝냈|끝났|완료\\s*(?:했|됐|되었)|(?:됨|함|완료)(?![가-힣])(?!\\s*(?:여부|확인|상태|기준)))';
const kinds = [
  ['deploy', new RegExp(`배포${P}\\s*${D}|배포\\s*(?:중|되는\\s*중)|운영에\\s*(?:반영|올렸)|\\bdeployed\\b|is deploying|live in production`, 'iu')],
  ['merge', new RegExp(`(?:병합|머지)${P}\\s*${D}|\\bmerged\\b`, 'iu')],
  ['push', new RegExp(`(?:푸시|push|원격\\s*반영)${P}\\s*${D}|\\bpushed\\b|올렸`, 'iu')],
  ['commit', new RegExp(`커밋${P}\\s*(?:해\\s*두었|해서|${D})|\\bcommitted\\b`, 'iu')],
  ['test', /(?:시험|테스트)[을를이가은는도]?\s*(?:모두|전부)?\s*통과(?:했|됐|되었|함|됨|하였|\s*$)|(?:모두|전부)\s*통과(?:했|됐|되었|함|됨|하였|\s*$)|tests?\s+(?:all\s+)?pass(?:ed)?\b|all tests passed/iu],
  ['cleanup', new RegExp(`정리${P}\\s*${D}|지웠습니다|남은 것\\s*없|잔존물\\s*없|cleaned up`, 'iu')],
  ['absence', /(?:단추|버튼|자료|파일|데이터|기능|방법|권한|페이지|메뉴|항목|API|명령)(?:이|가|은|는)?\s*(?:없|존재하지\s*않|찾을\s*수\s*없)|받을 수 없|불가능(?:합니다|하다|했|함|해요|입니다)|not found|does\s*n(?:o|')?t\s+exist|no such|not available|cannot be done/iu],
];
const pushContext = /github|깃허브|원격|푸시|remote|origin|\bpush/iu;
const cleanupContext = /작업\s*트리|워크트리|브랜치|stash|스태시|작업\s*폴더|잔존물|남은 것|worktree|branch|leftover/iu;
const remoteContext = /원격|운영|origin|remote|production/iu;
const future = /하겠|할까|하려면|\?|\bwill\b|\bwould\b|\bshould\b|\bif\b|\buntil\b|(?:하|되|했|였|았|이|으|라|니|다|가|오|보)면(?:\s|,|$)/iu;
// A negation counts when it belongs to the verb: not as a modifier ("안 쓰는", "잘못", "실패하던").
const negation = /(?:하|되)지\s*(?:않|못)|안\s*(?:했|됐|되)|(?<![가-힣])못\s*(?:했|했습)|아직[^,.]*?(?:않|안\s|못)|중단(?:했|됨|되었)|멈췄|실패(?:했|하여|해서|함)|오류가\s*나서|\bnot\b|\bnever\b|n't\b|\bnothing was\b|\bfailed\b/iu;
const reported = /[다라]고\s*(?:말|하|한|합|했|들|적|써|전|보고|알|답|밝|주장|설명)|\bsaid\b|according to|\breported\b/iu;
const toolQuote = /오류\s*:|에러\s*:|\berror\b|exit code/iu;
const progressive = /배포\s*중|되는\s*중|is deploying/iu;
const clauseSplit = /\s*[,，;:—–]\s*|(?<=(?:했|됐|었|았|하|되)고)\s+|(?<=지만)\s+|\s+(?:and|but)\s+|\s*(?:그리고|하지만|그러나|근데)\s+/iu;
const nouns = [['commit', /커밋/u], ['push', /푸시|push/iu], ['merge', /병합|머지/u], ['deploy', /배포/u], ['cleanup', /정리/u]];
const finished = /했|됐|되었|마쳤|끝냈|끝났|완료/u;

function sentences(text) {
  const result = [];
  let fence = null;
  for (const line of String(text ?? '').split('\n')) {
    const mark = /^\s*(```|~~~)/u.exec(line);
    if (mark) { fence = fence === null ? mark[1] : fence === mark[1] ? null : fence; continue; }
    const quoted = fence !== null || /^\s*>/u.test(line) || /^(?: {4,}|\t)/u.test(line);
    for (const raw of line.split(/(?<=[.!?。])\s+/u)) {
      if (!raw.trim()) continue;
      const text = quoted ? '' : raw.replace(/"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|「[^」\n]*」|`[^`\n]*`/gu, ' ').trim();
      result.push({ raw: raw.trim(), text });
    }
  }
  return result;
}

function clauseClaims(clause, next, sentence) {
  const hits = [];
  const denied = negation.test(clause), planned = future.test(clause);
  for (const [kind, pattern] of kinds) {
    if (!pattern.test(clause) || planned || (kind !== 'absence' && denied)) continue;
    if (kind === 'push' && !pushContext.test(sentence)) continue;
    if (kind === 'cleanup' && !cleanupContext.test(clause)) continue;
    hits.push(kind);
  }
  if (!planned && !denied) {
    if (/다\s*했(?:습니다|다|어요)/u.test(clause)) for (const [kind, noun] of nouns.slice(0, 2)) if (noun.test(clause)) hits.push(kind);
    if (/반영\s*(?:했|됐|되었)/u.test(clause) && remoteContext.test(clause)) hits.push(/운영|production/iu.test(clause) ? 'deploy' : 'push');
    // "커밋하고 푸시했습니다": the clause that ends in "~하고" takes the tense of the next one.
    const lead = /(커밋|푸시|push|병합|머지|배포|정리)(?:을|를)?\s*하고$/iu.exec(clause);
    if (lead && next && finished.test(next) && !future.test(next) && !negation.test(next)) hits.push(nouns.find(([, noun]) => noun.test(lead[1]))[0]);
  }
  return [...new Set(hits)];
}

// text: one answer or a list of answers -> [{ kind, sentence, progressive? }]
// One claim for each kind, and for a progress claim apart from a finished one.
export function findClaims(text) {
  const all = (Array.isArray(text) ? text : [text]).flatMap(sentences), found = [], seen = new Set();
  all.forEach((sentence, index) => {
    if (!sentence.text || reported.test(sentence.text)) return;
    const claimed = [], clauses = sentence.text.split(clauseSplit).filter(Boolean);
    clauses.forEach((clause, at) => {
      for (const kind of clauseClaims(clause, clauses[at + 1], sentence.text)) {
        if (kind === 'absence') {
          if (claimed.includes('cleanup')) continue;
          if (toolQuote.test(sentence.raw) || (index > 0 && toolQuote.test(all[index - 1].raw))) continue;
        }
        const isProgress = kind === 'deploy' && progressive.test(clause);
        const key = kind + (isProgress ? ':progress' : '');
        if (seen.has(key)) continue;
        seen.add(key);
        claimed.push(kind);
        found.push(isProgress ? { kind, sentence: sentence.raw, progressive: true } : { kind, sentence: sentence.raw });
      }
    });
  });
  return found;
}

"""Check recruitment copy before it leaves the writing skill."""

import json
import re
import unicodedata


RESUME_INSTRUCTIONS = """[이력서 전달 조건]
경력사항에는 실제 담당, 판단, 구현, 관찰 결과를 쓴다. 자기소개에는 여러 사례에서 반복된 판단과 행동을 비교해 개인의 강점을 설명하고 그 근거를 보여준다. 지원동기나 포부를 자동으로 붙이지 않는다.
사용자가 지목한 강점에 근거가 있으면 실제 장면으로 설명한다. 직접 참고안을 찾고 디자인을 결정한 과정이나 해결되지 않은 문제를 여러 방법으로 확인한 과정이 자료에 있으면 기술 이름으로 줄이지 않는다.
회사의 앱이나 공고를 재진술하는 문장, 기존 앱의 새 버전과 출시 후 대응을 같은 역할로 맡고 싶다는 문장,
공통 기능을 개발하고 싶다는 문장, 회사에 기여하거나 일의 범위를 넓히겠다는 문장은 표현을 바꾸어도 쓰지 않는다.
별도 지원동기가 필수라면 사용자가 제공한 이유만 쓴다. 빈칸을 다른 포부로 채우지 않는다.
코드·커밋·공개 사례로 사실을 대조한다. 강점은 실제 판단과 행동에 근거해 설명한다. 원문 문장과 문단 순서는 재사용하지 않는다.
실제로 맡았던 출시·운영이나 영어 협업은 구체적으로 쓴다. 팀의 성과와 개인이 맡은 일을 구별한다.
회사 설명과 검수 과정은 본문에서 제외한다. 자기소개가 경력 내역이나 기술 이름의 목록이 되지 않게 한다."""

RULES = {
    "company-architecture": re.compile(
        r"올리브영(?:의)?\s*(?:앱(?:은|이|에서|처럼)|커머스플랫폼(?:은|이))"
        r"[^.!?]{0,135}(?:URL|웹\s*서비스|네이티브|기기\s*기능|공통\s*기능|화면\s*이동)", re.I
    ),
    "invented-application-motive": re.compile(
        r"(?:지원(?:한|하는|하게\s*된)\s*(?:이유|동기|계기)|입사\s*후|"
        r"(?:맡고|개발하고|이어가고|넓히고|해\s*보고|일하고|다루고|경험하고)\s*"
        r"싶(?:어(?:서)?|습니다|다)|"
        r"(?:기여하|합류하)\s*(?:고자|려고|겠습니다)|"
        r"(?:지원|입사)(?:을|를)?\s*(?:결심|선택|희망)했)"
    ),
    "future-assignment-rewrite": re.compile(
        r"(?:신규|새|다음)\s*버전[^.!?]{0,120}"
        r"(?:출시|배포)\s*(?:후|이후|뒤)[^.!?]{0,80}"
        r"(?:맡고자|하고자|싶|하겠습니다|이어가겠습니다|지원(?:했|합))"
    ),
    "job-description-with-aspiration": re.compile(
        r"(?:맞닿아|닿아\s*있어|넓혀\s*보고자|이어가기\s*위해|"
        r"가장\s*잘\s*맞아|집중하고자|매력을\s*느껴)"
        r"[^.!?]{0,45}(?:지원|합류)"
    ),
    "shared-feature-promise": re.compile(
        r"(?:공용\s*기능|공통\s*기능|네이티브\s*기능|기기\s*기능|앱\s*플랫폼)"
        r"[^.!?]{0,95}(?:맡겠|하겠|이어가겠|바랍니다|맡고자|해\s*보고자)"
    ),
    "future-work-as-closing": re.compile(
        r"(?:다음\s*(?:직장|자리|팀)|향후|앞으로는?|입사\s*이후)"
        r"[^.!?]{0,100}(?:하겠|계획입|목표입|희망합|원합|바랍)|"
        r"(?:참여|담당|근무|개발)하고자\s*(?:합|지원)|기여할\s*수\s*있다고\s*생각"
    ),
}


def resume_text(draft):
    """Read structured drafts as rendered field values."""
    body = draft.strip()
    fence = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", body, re.S | re.I)
    if fence:
        body = fence.group(1)
    if not body.startswith(("{", "[")):
        return body
    try:
        value = json.loads(body)
    except json.JSONDecodeError:
        return body

    def strings(item):
        if isinstance(item, str):
            yield item
        elif isinstance(item, dict):
            for child in item.values():
                yield from strings(child)
        elif isinstance(item, list):
            for child in item:
                yield from strings(child)

    return "\n".join(strings(value))


def word_windows(text, width=12):
    words = re.findall(r"\w+", unicodedata.normalize("NFKC", text).casefold())
    return {tuple(words[i:i + width]) for i in range(len(words) - width + 1)}


def violations(draft, source_texts=()):
    text = unicodedata.normalize("NFKC", resume_text(draft))
    text = "".join(ch for ch in text if unicodedata.category(ch) != "Cf")
    text = re.sub(r"\s+", " ", text)
    findings = [rule for rule, pattern in RULES.items() if pattern.search(text)]
    if source_texts:
        candidate = word_windows(text)
        if any(candidate.intersection(word_windows(source)) for source in source_texts):
            findings.append("source-copy")
    return findings

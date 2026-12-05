# 강철 껍질과 서식의 관문

베버의 1905년 비유는 자본주의의 기계적 토대를 가리켰고, 관료제와의 연결은 나중에 더해졌다. 루비얀카는 네 계층에서 형식 오류를 무효화해 제품 저장소에 후보와 커밋을 남기지 않으며, 원장에는 반려 사유를 남긴다. (해석) 서식은 형식 준수까지만 보장하므로 내용에는 실재 검사가 필요하며, 서식을 강제하면 추론 성능이 떨어질 수 있다.

## 결론

| 질문 | 판단 | 루비얀카에 주는 것 |
| --- | --- | --- |
| 베버의 비유는 무엇을 말했나 | 1905년의 강철 껍질은 자본주의의 기계적 토대를 가리켰다. 관료제와의 연결은 나중에 더해졌다. | (해석) 규격 외 출력의 무효화는 베버의 관료제 서술과 머튼의 비판을 루비얀카에 적용한 해석이다. |
| 양식 밖 출력은 루비얀카에서 정말 흔적을 못 남기나 | 커밋 `575407f`에서 형식 오류는 네 계층에서 무효화된다. 제품 저장소에는 그 출력의 후보와 커밋이 남지 않고, 원장에는 반려 사유가 남는다. | 제품 저장소의 변경 여부와 원장의 반려 기록을 함께 확인한다. |
| 서식의 관문은 무엇을 놓치고 무엇을 잃나 | (해석) 서식은 내용의 정확성을 판정하지 못한다. 강제 서식은 추론 성능도 떨어뜨릴 수 있다. | 형식 통과 뒤에 실재를 검사한다. 단일 JSON과 판단 후 서식화의 정확도를 비교한다. |

**개발자 지시 원문**

> "막스 베버 - 프로테스탄트 윤리와 자본주의 정신 - 강철처럼 단단한 껍질(아이언케이지) - 규격 외 존재의 무효화. 근대 관료제는 천재를 협박하지 않는다. 대신 정해진 서식(제이슨 스키마 같은)과 절차(스테이트 머신)에 맞지 않는 출력은 아무리 천재적이어도 접수 창구에서 기계적으로 무효화 된다. 감정이 없는 사이코패스, 시대를 바꾸거나 기만하는 천재도 양식 밖으로 벗어나면 시스템에 흔적 조차 만들 수 없다"

## 베버가 쓴 비유와 관료제

『프로테스탄트 윤리와 자본주의 정신』(1905)에서 백스터가 말한 외적 재화에 대한 염려는 언제든 벗을 수 있는 얇은 외투였다. 결말에서 그 외투는 `stahlhartes Gehäuse`가 된다. 파슨스는 1930년 영역에서 이를 `iron cage`로 옮겼다. [파슨스 영역](https://standardebooks.org/ebooks/max-weber/the-protestant-ethic-and-the-spirit-of-capitalism/talcott-parsons/text/single-page), [브륄마이어 2024](https://link.springer.com/content/pdf/10.1007/s11609-024-00518-3.pdf)

브륄마이어는 얇은 외투에서 강철 껍질로 바뀌는 과정까지 읽어야 비유의 뜻이 드러난다고 본다. 1905년 판에서 이 비유는 자본주의의 기계적 토대를 가리켰고, 베버는 뒤에 관료제와의 연결을 덧붙였다. [브륄마이어 2024](https://link.springer.com/content/pdf/10.1007/s11609-024-00518-3.pdf)

배어는 2001년 논문에서 이 표현을 `shell as hard as steel`로 읽는다. 사람이 만든 강철은 단단하면서도 휠 수 있으며, 배어에게 이 껍질은 관료제 자본주의가 사람 자체를 다시 짜는 이미지다. [배어 2001, 153–169쪽](https://psi412.cankaya.edu.tr/uploads/files/Baehr,%20The%20Iron%20Cage%20(2001).pdf)

루비얀카는 매 세션 모델을 폐기한다. (해석) 배어의 독법을 루비얀카에 적용하면 다시 짜이는 대상은 출력이 후보, 반려 기록, 이의 절차로 이어지는 경로다.

베버의 관료제 장은 근대 사무가 원본이나 초안으로 보존하는 문서에 기반한다고 설명한다. (해석) ‘규격 외 존재의 무효화’는 이 문서 중심의 관료제 서술과 머튼의 규칙 준수 비판을 접수 절차에 연결한 해석이다. [베버 관료제 장](https://www.d.umn.edu/cla/faculty/jhamlin/4111/Weber_Lec_Readings/Weber%20-%20Bureaucracy.htm), [머튼 1940](https://www.d.umn.edu/cla/faculty/jhamlin/4111/Merton/Social%20Theory%20and%20Social%20Structure%20Bureaucratic%20Structure%20a.htm)

## 루비얀카의 접수 창구: 형식이 틀린 출력의 처리

커밋 `575407f`의 코드에는 네 계층의 형식 오류 처리가 있다.

| 계층 | 형식 오류의 처리 |
| --- | --- |
| 작업자 | 응답 키가 `status`·`changes`·`dissent`와 다르면 `후보 응답 형식 오류`로 처리하고 후보를 만들지 않는다. [worker.mjs](https://github.com/gelb2/ProjectLubyanka/blob/575407f/packages/lubyanka/src/core/sharashka/worker.mjs#L258) |
| 폴백 | 유효한 후보 없이 끝난 작업자를 `WORKER_NO_VALID_CANDIDATE`로 폐기하고 폐기 횟수에 넣는다. 구조화하지 않은 실행 불가 선언은 `INVALID_ABORT`로 폐기한다. [후보 없는 작업자](https://github.com/gelb2/ProjectLubyanka/blob/575407f/packages/lubyanka/src/core/control/fallback.mjs#L139-L145), [실행 불가 선언](https://github.com/gelb2/ProjectLubyanka/blob/575407f/packages/lubyanka/src/core/control/fallback.mjs#L135-L137) |
| 감찰 | 형식이 틀린 감찰 응답은 `INVALID_REVIEW` 단계의 `REJECT`가 된다. [politruk.mjs](https://github.com/gelb2/ProjectLubyanka/blob/575407f/packages/lubyanka/src/core/politruk/politruk.mjs#L123) |
| 라즈보르 | 검증기가 형식이 틀린 변경안을 `INVALID_RAZBOR`로 거부한다. [ecn.mjs](https://github.com/gelb2/ProjectLubyanka/blob/575407f/packages/lubyanka/src/core/razbor/ecn.mjs#L10) |

‘흔적조차 못 남긴다’는 판단은 제품 저장소에 한해 맞다. 형식 오류 출력은 그곳에 후보나 커밋을 남기지 못하고, 원장에는 `failures`와 폐기 기록으로 반려 사유가 남는다. (해석) 원장의 반려 기록은 베버가 말한 문서 보존에 해당한다. [작업자 실패 기록](https://github.com/gelb2/ProjectLubyanka/blob/575407f/packages/lubyanka/src/core/sharashka/worker.mjs#L269), [폐기 기록](https://github.com/gelb2/ProjectLubyanka/blob/575407f/packages/lubyanka/src/core/control/fallback.mjs#L139-L145), [베버 관료제 장](https://www.d.umn.edu/cla/faculty/jhamlin/4111/Weber_Lec_Readings/Weber%20-%20Bureaucracy.htm)

## 서식만으로는 막지 못하는 것: 목표 전치와 의례주의

머튼은 1940년에 규칙 준수가 수단에서 목적 자체로 바뀌는 일을 ‘목표 전치’라고 불렀다. 준수 자체가 목적이 되면 의례주의가 생기고, 규칙 준수가 조직의 목적 달성을 방해할 수 있다. 머튼이 인용한 베블런의 ‘훈련된 무능’은 과거에 통했던 능력이 조건이 바뀌면 맹점이 되는 현상이다. [머튼 1940](https://www.d.umn.edu/cla/faculty/jhamlin/4111/Merton/Social%20Theory%20and%20Social%20Structure%20Bureaucratic%20Structure%20a.htm)

OpenAI의 2024년 8월 6일 자체 평가에서 복잡한 JSON 스키마 준수율은 `gpt-4o-2024-08-06`이 100%, `gpt-4-0613`이 40% 미만이었다. (해석) 이 준수율이 보장하는 범위는 서식까지다. 루비얀카의 에이전트가 서식 통과 자체를 목표로 삼으면 머튼이 말한 목표 전치가 일어난다. [OpenAI Structured Outputs](https://openai.com/index/introducing-structured-outputs-in-the-api/), [머튼 1940](https://www.d.umn.edu/cla/faculty/jhamlin/4111/Merton/Social%20Theory%20and%20Social%20Structure%20Bureaucratic%20Structure%20a.htm)

루비얀카는 형식 검사 뒤에 실재 검사를 두어 이 위험을 막는다. 독립 실측을 하고 감찰관은 실제 파일 좌표를 확인하며, 라즈보르는 경로가 존재하고 패치를 적용할 수 있는지 검사한다. 원고 0007은 메타카피 금지도 실제 파일 경로와 적용 가능한 패치를 요구하는 방식으로 강제하라고 명시한다. [원고 0007](manuscripts/originals/0007/chat.txt)

## 서식의 비용: 형식세

Tam 외의 2024년 연구에서 서식을 강제하자 LLM의 추론 성능이 크게 떨어졌다. 제약이 엄할수록 추론 과제의 성능은 더 낮았다. [Tam 외 2024](https://arxiv.org/html/2408.02442v3)

2026년 후속 연구는 디코더 제약과 서식 지시문을 구분했고, 정확도 손실의 대부분이 서식 지시문에서 생겼다고 보고했다. 자유롭게 추론한 뒤 두 번째 호출로 서식화하거나 한 번의 생성에서 확장 사고를 켜면 정확도 손실을 상당 부분 회복했다. [형식세 후속 연구](https://arxiv.org/html/2604.03616)

루비얀카의 작업자와 감찰관은 각각 한 번의 JSON 응답을 낸다. 가설: Codex·Claude CLI가 내부 사고를 쓰는 조건에서도 단일 JSON 응답의 판단 정확도가 자유 판단 뒤 서식화하는 2단계 응답보다 낮다. 루비얀카에서 이 차이는 측정하지 않았다.

## 양식 밖의 정당한 출력을 받는 창구

(해석) 양식을 벗어난 뛰어난 제안도 내용은 타당할 수 있다. 루비얀카는 관료제의 이의 절차에 해당하는 창구를 두며, 이의를 접수하려면 그 창구의 서식을 따라야 한다. [파이프라인](../packages/lubyanka/pipeline.md), [원고 0007](manuscripts/originals/0007/chat.txt)

| 창구 | 받는 내용 |
| --- | --- |
| 구조화한 실행 불가 선언과 교차 감찰 | 작업자가 정해진 서식으로 실행 불가를 선언하고 교차 감찰을 받는다. |
| `UNDER_SCOPED` | 작업 범위가 부족하면 직접 의존 파일 한 개를 한 번 추가한다. |
| `dissent` | 작업자가 한 줄로 이견을 남긴다. |
| 라즈보르 | 감찰관의 직권 남용을 `AUDITOR_OVERREACH`로 기소한다. |

## 구현으로 옮길 것

- 전 계층 형식 무효화 시험에서는 네 계층에 형식이 틀린 출력을 한 건씩 넣는다. 각 출력이 남긴 후보와 커밋이 각각 0건이고 원장 기록이 1건인지 확인한다.
- 형식세 측정에서는 감찰 응답을 단일 JSON으로 받는 현행 방식과 자유 판단 뒤 서식화하는 2단계를 비교한다. 두 방식에 같은 후보 묶음을 사용한다.

[구현 계획서](module-plans/RESEARCH-FINDINGS-TO-CODE.md)

## 출처 카탈로그

| 자료 | 볼 곳 | 어떤 주장에 쓰나 | 우리와 다른 점 |
| --- | --- | --- | --- |
| 베버, 『프로테스탄트 윤리와 자본주의 정신』(1905), 파슨스 영역(1930) | [결말](https://standardebooks.org/ebooks/max-weber/the-protestant-ethic-and-the-spirit-of-capitalism/talcott-parsons/text/single-page) | 벗을 수 있는 외투가 `iron cage`로 바뀌는 대목 | 자본주의의 기계적 토대를 다룬다. |
| 브륄마이어(2024) | [독일어 인용과 1905년 판 해설](https://link.springer.com/content/pdf/10.1007/s11609-024-00518-3.pdf) | `stahlhartes Gehäuse`와 관료제가 연결된 시점 | 베버의 판본과 비유의 변화를 검토한다. |
| 배어(2001), *History and Theory* 40권 | [153–169쪽](https://psi412.cankaya.edu.tr/uploads/files/Baehr,%20The%20Iron%20Cage%20(2001).pdf) | 강철 껍질이 사람 자체를 다시 짠다는 독법 | 배어는 사람의 변화를 다룬다. 이 메모에서는 출력 경로에 적용한다. |
| 베버, 관료제 장 | [Gerth·Mills 영역 발췌](https://www.d.umn.edu/cla/faculty/jhamlin/4111/Weber_Lec_Readings/Weber%20-%20Bureaucracy.htm) | 원본과 초안의 보존, 원장 기록의 해석 | 근대 사무 조직의 문서를 다룬다. |
| 머튼(1940), *Bureaucratic Structure and Personality* | [재수록판](https://www.d.umn.edu/cla/faculty/jhamlin/4111/Merton/Social%20Theory%20and%20Social%20Structure%20Bureaucratic%20Structure%20a.htm) | 목표 전치, 의례주의, 훈련된 무능 | 관료 조직에서 사람이 규칙을 따를 때의 문제를 다룬다. |
| Tam 외, EMNLP 2024 Industry | [Let Me Speak Freely?](https://arxiv.org/html/2408.02442v3) | 서식 강제와 추론 성능 저하 | 논문의 추론 과제에서 측정했다. |
| 형식세 후속 연구(2026) | [arXiv 2604.03616](https://arxiv.org/html/2604.03616) | 서식 지시의 비용과 추론·서식 분리의 효과 | 논문의 실험 조건에서 정확도 회복을 측정했다. |
| OpenAI(2024-08-06) | [Structured Outputs 발표](https://openai.com/index/introducing-structured-outputs-in-the-api/) | 두 모델의 복잡한 JSON 스키마 준수율 | OpenAI 자체 평가의 측정 대상은 스키마 준수다. |
| 작업자 | [`worker.mjs` 258행](https://github.com/gelb2/ProjectLubyanka/blob/575407f/packages/lubyanka/src/core/sharashka/worker.mjs#L258) | 키가 틀린 응답의 후보 생성 차단 | 작업자 응답의 후보 생성 단계다. |
| 폴백 | [`fallback.mjs` 139–145행](https://github.com/gelb2/ProjectLubyanka/blob/575407f/packages/lubyanka/src/core/control/fallback.mjs#L139-L145), [135–137행](https://github.com/gelb2/ProjectLubyanka/blob/575407f/packages/lubyanka/src/core/control/fallback.mjs#L135-L137) | 유효 후보 없는 작업자와 잘못된 실행 불가 선언의 폐기 | 폐기와 폐기 횟수를 처리하는 단계다. |
| 감찰 | [`politruk.mjs` 123행](https://github.com/gelb2/ProjectLubyanka/blob/575407f/packages/lubyanka/src/core/politruk/politruk.mjs#L123) | `INVALID_REVIEW`의 `REJECT` 처리 | 감찰관의 응답을 검사한다. |
| 라즈보르 | [`ecn.mjs` 10행](https://github.com/gelb2/ProjectLubyanka/blob/575407f/packages/lubyanka/src/core/razbor/ecn.mjs#L10) | `INVALID_RAZBOR`의 변경안 거부 | 라즈보르의 변경안을 검사한다. |
| 원고 0007 | [`chat.txt`](manuscripts/originals/0007/chat.txt) | 실제 파일 경로와 적용 가능한 패치를 요구하는 근거 | 메타카피 금지에 관한 개발자 지시다. |
| 이의 절차 | [`pipeline.md`](../packages/lubyanka/pipeline.md), [원고 0007](manuscripts/originals/0007/chat.txt) | 실행 불가 선언, 범위 확장, 한 줄 이견, 직권 남용 기소 | 이의를 접수할 수 있는 조건을 정한다. |
| 원장 | [작업자 실패 기록](https://github.com/gelb2/ProjectLubyanka/blob/575407f/packages/lubyanka/src/core/sharashka/worker.mjs#L269), [폐기 기록](https://github.com/gelb2/ProjectLubyanka/blob/575407f/packages/lubyanka/src/core/control/fallback.mjs#L139-L145) | 형식 오류의 반려 사유가 남는다는 근거 | 제품 저장소의 변경 이력과 별도로 실패를 기록한다. |

## 확인하지 못한 것

- 베버 관료제 장의 독일어 원문과 최신 트라이브 번역의 대조.
- 머튼의 1940년 원문 쪽수. 이 메모는 재수록판을 사용했다.
- 루비얀카 작업자·감찰관의 형식세 크기.

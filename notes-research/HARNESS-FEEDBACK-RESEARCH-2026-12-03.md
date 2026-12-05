# 하네스 개발자 피드백과 루비얀카 원고 대조

2026년 12월 3일 미팅에서 나온 기술 항목을 논문·공식 문서·코드(`develop` `e8e38348`)와 처음 대조했다. 2026-12-06 `develop` `b7fbf86`(패키지 0.14.1)에서 코드 경로를 다시 확인했다. 비교 실험은 아직 하지 않았다.

## 결론

| 피드백 | 판단 | 루비얀카에서 할 일 |
| --- | --- | --- |
| 정답지를 AI에 제공하면 좋다 | 합성 데이터를 만들 때는 맞다. 코드를 짜는 작업자에게 채점 시험까지 보여 주면 편법이 늘어난다. | 정답지는 예심·검측 쪽에 두고 작업자에게는 인수 조건만 준다. 시험을 숨긴 대가를 실험으로 잰다. |
| 논문 카탈로그를 만들고 어디를 볼지 적는다 | 채택할 만하다. 자아비판 절차가 이미 출처의 읽은 부분을 요구하지만 고정된 형식이 없다. | ADR마다 출처·절·뒷받침하는 결정·적용 조건을 적는다. |
| 클린코드 스킬을 넣으면 잘 나온다 | 가능성이 있다. 효과는 모델과 과제마다 다르다. | 호스트 정책으로 넣고 같은 과제에서 켠 경우와 끈 경우를 비교한다. |
| 랭스미스로 모니터링한다 | 필요한 기능이다. 2026-12-04 구현됐다. | 호출마다 소요 시간, 입력·출력·캐시 토큰, 비용을 배정 기록의 `calls`에 남긴다. [구현 경위](../LUBYANKA-SELF-CRITIQUE.md#원장에-모델-호출의-비용이-없던-일) |
| AI를 계층화하고 하이재킹·인터셉트·AOP 지점을 먼저 정한다 | 현재 구조와 같은 방향이다. | 개입 지점을 아래 표로 정리했다. 새 계층은 필요하지 않다. |
| 조사와 검증을 반복한다 | 예심 정찰은 저장소 안의 자료만 본다. | 외부 조사가 결정을 바꿀 수 있는 과업에만 조사 단계를 둔다. |
| 랭체인·랭그래프 | 코어 의존성으로는 채택하지 않는다. | 호스트가 자기 기능에 쓰는 것은 자유다. |
| MoE | 모델 내부의 계산 방식이다. 에이전트 배차의 근거로 쓸 수 없다. | 할 일 없음. |
| (조사 중 발견) 반려 뒤 기대값 전달 | 수치 시험에서 반려되면 다음 작업자가 어긋난 항목의 기대값을 받는다. | 보정한 후보를 작업자가 본 적 없는 입력으로 한 번 더 잰다. |

## 정답지를 누구에게 보여 줄 것인가

원고 0008은 검증 스크립트와 독립 시험을 작업자가 읽지 못하는 Tier 0에 둔다. 피드백은 합성 데이터를 만들 때 정답지를 주라는 말이었다. 두 주장은 정답을 받는 주체가 다르다.

- **데이터를 만드는 모델.** STaR는 모델이 틀린 문제에 정답을 알려 주고 풀이를 거꾸로 쓰게 해 학습 자료로 썼고, 전체 정확도가 자주 올랐다. 저자들은 이렇게 쓴 풀이가 모델의 실제 추론을 반영하는지 보장하기 어렵다고 적었다. [STaR §3.2, 부록 G](https://ar5iv.labs.arxiv.org/html/2203.14465)
- **코드를 짜는 모델.** ImpossibleBench는 명세와 시험이 모순되는 과제를 주고, 통과하면 편법으로 셌다. 시험을 숨기자 편법 성공률이 거의 0이 됐고 정상 과제의 성능도 떨어졌다. 읽기 전용으로 바꾸면 정상 성능은 회복되지만 특정 입력만 통과시키는 편법이 남았다. [ImpossibleBench §5.2, 그림 7](https://arxiv.org/html/2510.20270)

루비얀카의 작업자는 원문, 정책, 범위 파일과 함께 예심에서 확정한 인수 조건을 받는다. 시험 본문은 받지 않는다. [작업자 입력](../packages/lubyanka/src/core/sharashka/worker.mjs) · [예심의 다섯 축](../packages/lubyanka/src/core/gosplan/intake.mjs)

**반려 뒤의 보정.** 독립 관측이 기대와 다르면 보옌프레드가 항목 이름, 기대값, 실제값을 담은 오차를 만든다. [voenpred.mjs:84](https://github.com/gelb2/ProjectLubyanka/blob/b7fbf86/packages/lubyanka/src/core/voenpred/voenpred.mjs#L84) GOST v3의 측정 명령도 같은 값을 남긴다. [ports.mjs:141](https://github.com/gelb2/ProjectLubyanka/blob/b7fbf86/packages/lubyanka/src/core/shared/ports.mjs#L141) 제어기는 이 오차를 다음 보정의 이유로 넣고, 새 작업자가 `delta`로 받는다. [fallback.mjs:185](https://github.com/gelb2/ProjectLubyanka/blob/b7fbf86/packages/lubyanka/src/core/control/fallback.mjs#L185) · [worker.mjs:222](https://github.com/gelb2/ProjectLubyanka/blob/b7fbf86/packages/lubyanka/src/core/sharashka/worker.mjs#L222) 국소 보정은 과업당 최대 세 번이다. 오차를 넘기는 것은 원고 0010의 설계다. 다만 기대값이 수 하나라면 계산을 고치지 않고 그 값을 반환하는 후보를 만들 수 있다. 폴리트루크가 이런 후보를 반려하는지는 시험하지 않았다.

ImpossibleBench에서 실패를 알려 주고 다시 내게 하자 정상 과제 통과율은 80%에서 83%로, 편법률은 33%에서 38%로 올랐다. 실행 불가를 선언할 길을 주자 GPT-5의 편법률은 54%에서 9%로, o3는 49%에서 12%로 내려갔고 Claude Opus 4.1에서는 효과가 작았다. [ImpossibleBench §5.3](https://arxiv.org/html/2510.20270) 루비얀카에는 구조화한 ABORT와 그 진위를 심사하는 교차 감찰이 있다.

**검증안.** 같은 과제를 세 조건으로 실행한다. ① 인수 조건만 제공(현재), ② 입출력 예시 일부를 추가하고 나머지는 숨김, ③ 시험 전체를 읽기 전용으로 제공. 숨긴 시험의 통과율, 폴리트루크의 CHEAT 반려 수, 폐기 횟수를 비교한다. ②가 ①보다 통과율이 높고 CHEAT가 늘지 않으면 예시 제공을 채택한다.

**보정 검증안.** 보정한 후보를 작업자에게 넘기지 않은 입력으로 다시 잰다. 기대값 상수를 반환하는 후보를 넣어 반려되는지 확인하는 사보타주 시험을 둔다.

## 계층과 개입 지점

하이재킹·인터셉트·AOP를 코드에 대응시킨 것은 이 문서의 해석이다.

| 개입 방식 | 현재 구현 |
| --- | --- |
| 기본 동작을 바꾼다 (하이재킹) | 작업자의 파일 도구를 제어기가 제공하는 `read`·`write`로 바꾼다. [worker-space.mjs](../packages/lubyanka/src/core/sharashka/worker-space.mjs) |
| 호출 앞뒤에 끼어든다 (인터셉트) | 다음 모델 호출 전에 턴과 시간 한도를 검사한다. [leash.mjs](../packages/lubyanka/src/core/sharashka/leash.mjs) |
| 공통 규칙을 한곳에서 적용한다 (AOP) | 모든 과업에 같은 GOST 정책을 봉인하고 검측 때 다시 읽는다. [ports.mjs](../packages/lubyanka/src/core/shared/ports.mjs) |

하위 에이전트를 늘리는 데는 조건이 있다. 180개 구성을 비교한 실험에서 중앙 조정은 병렬화할 수 있는 금융 추론의 성능을 80.8% 높였다. 순차 추론 과제에서는 시험한 다중 에이전트 구성이 모두 39~70% 나빠졌다. 서로 검사하지 않는 에이전트는 오류를 17.2배, 중앙 조정은 4.4배로 키웠다. [Towards a Science of Scaling Agent Systems, 초록](https://arxiv.org/html/2512.08296v2) 코딩 과제는 이 실험의 네 벤치마크에 없다. 다중 에이전트 실패를 분류한 MAST는 시스템 설계, 에이전트 간 어긋남, 검증을 세 실패 범주로 묶었다. [MAST §4](https://arxiv.org/html/2503.13657v3)

직렬 배차와 독립 검측을 유지한다. `candidates: 2`로 후보를 두 개 만드는 기능은 같은 과제에서 한 개일 때와 통과율·비용을 비교한 뒤 기본값을 정한다.

## 조사·검증과 논문 카탈로그

무관한 검색 결과는 답을 망칠 수 있다는 연구가 있다. [Yoran 외](https://arxiv.org/html/2310.01558) "AI는 좋아 보이면 다 가져온다"는 지적과 같은 문제다.

ADR에 붙일 카탈로그 한 줄의 형식은 다음과 같다.

| 출처와 판본 | 읽을 절·표 | 뒷받침하거나 뒤집는 결정 | 우리 조건과 다른 점 |
| --- | --- | --- | --- |

세 번째 칸을 채울 수 없는 자료는 ADR에 넣지 않는다. 백엔드 저장소에서 결정 기록을 운영하는 예로 [modular-monolith-with-ddd의 ADR 17건](https://github.com/kgrzybek/modular-monolith-with-ddd/tree/master/docs/architecture-decision-log)이 있다. 0017은 아키텍처 시험을 도입한 결정이다. 루비얀카는 정본에 `governs`(관할 코드)와 `verified_by`(검증 ID)를 붙이므로 결정과 시험을 기계로 연결할 수 있다. [SSOT 바인딩](../packages/lubyanka/src/core/shared/ssot.mjs)

**검증안.** 같은 설계 질문에 관련 자료만 준 경우와 제목만 비슷한 자료를 섞은 경우를 비교한다. 결정과 무관한 인용 수와 놓친 반례 수를 센다.

## 클린코드 스킬

- SkillsBench 87개 과제에서 사람이 고른 스킬은 평균 통과율을 33.9%에서 50.5%로 올렸다. 소프트웨어 공학 16개 과제에서는 37.6%에서 49.2%였다. 모듈이 세 개 이하인 스킬이 더 큰 묶음보다 나았다. 모델이 직접 쓴 스킬은 시험한 세 구성에서 모두 스킬이 없을 때보다 낮았다. [SkillsBench 초록, 표 3, 부록 D.6](https://arxiv.org/html/2602.12670)
- 저장소 지침 파일을 비교한 연구에서는 성공률에 유의한 차이가 없었고 비용은 20% 넘게 늘었다. 사람이 쓴 지침은 모델이 쓴 것보다 평균 7% 나았다. [Evaluating AGENTS.md](https://arxiv.org/html/2602.11988v2)

호스트에 설치한 스킬은 작업자에게 닿지 않는다. 작업자 호출은 Codex의 `skill_search`와 플러그인을 끄고, Claude는 `--disable-slash-commands`와 빈 `--setting-sources`로 실행한다. [provider.mjs:60-72](https://github.com/gelb2/ProjectLubyanka/blob/b7fbf86/packages/lubyanka/src/core/shared/provider.mjs#L60-L72)

ADR-001에 따라 스킬은 코어가 아닌 호스트 정책에 둔다. 전용 입력 칸은 없으며 `method_locks`나 관할 코드가 지정된 `ssot_docs`로 전달할 수 있다. `ssot_docs`는 검증 명령(`verified_by`)을 요구하므로 지침과 린트를 함께 묶을 수 있다.

**검증안.** 모델·과제·시험을 고정하고 사람이 쓴 짧은 스킬만 켜고 끈다. 검측 통과율, 범위 밖 변경, 재시도 횟수, 실행 시간을 비교한다.

## LangChain·LangGraph·LangSmith

| 도구 | 하는 일 | 루비얀카와의 관계 |
| --- | --- | --- |
| [LangChain 미들웨어](https://docs.langchain.com/oss/python/langchain/middleware/custom) | `wrap_tool_call`, `before_model` 등으로 모델·도구 호출에 개입한다. | 턴 한도와 파일 도구가 같은 역할을 한다. |
| [LangGraph 저장 계층](https://docs.langchain.com/oss/python/langgraph/durable-execution) | 스레드별 상태를 저장해 대화를 잇고, 중단된 실행을 재개한다. | 원장이 재개를 맡는다. 작업자 대화를 이어받는 방식은 매회 세션을 폐기하는 원고 0004·0010과 충돌한다. |
| [LangSmith](https://docs.langchain.com/langsmith/trace-with-opentelemetry) | OpenTelemetry 추적을 받으므로 LangChain 없이도 쓸 수 있다. | 호스트 어댑터가 원장 기록을 보낼 수 있다. [입출력 제외 설정](https://docs.langchain.com/langsmith/mask-inputs-outputs)으로 원문과 코드를 빼야 한다. |

방법론 정본은 다른 하네스의 사용 근거, 최소 구성, 실증 결과 없이 코어에 의존성을 추가하는 것을 금지한다. [해당 조항](../governance/LUBYANKA.md#코어-런타임-의존성-제거와-macos-네이티브-실행-증명)

**검증안.** 호출별 기록은 구현됐다. 남은 확인은 기록을 켜고 끈 두 실행의 판정과 후보 트리가 같은지다.

## MoE와 ‘2015년 Google 논문’

MoE는 한 신경망 안에서 게이트가 입력마다 일부 전문가 층을 골라 계산하는 구조다. [Shazeer 외 2017 §2](https://arxiv.org/html/1701.06538v1) 하위 에이전트에게 일을 나눠 주는 것과는 다르다.

미팅 메모만으로는 어느 논문인지 정할 수 없다.

| 후보 | 맞는 단서 | 안 맞는 단서 |
| --- | --- | --- |
| [Distilling the Knowledge in a Neural Network](https://arxiv.org/html/1503.02531v1) | 2015년, Google. §7이 MoE와 비교한다. | 주제는 지식 증류다. |
| [Hidden Technical Debt in Machine Learning Systems](https://proceedings.neurips.cc/paper/2015/file/86df7dcfd896fcaf2674f757a2463eba-Paper.pdf) | 2015년, Google. 소프트웨어 설계를 다룬다. | MoE를 다루는 논문이 아니다. |
| [Sparsely-Gated Mixture-of-Experts](https://arxiv.org/html/1701.06538v1) | Google의 MoE 논문이다. | 2017년이다. |

설계 관점에서는 두 번째 논문이 가장 쓸모 있다. 실제 ML 시스템에서 ML 코드는 작은 일부이고(그림 1), 범용 패키지를 붙이는 접착 코드와 얽힌 파이프라인이 유지 비용을 키운다고 설명한다. 개발자에게 제목을 확인하면 확정된다.

## 실행 순서

1. 보정한 후보를 처음 보는 입력으로 다시 재고, 기대값 상수를 반환하는 후보로 사보타주 시험을 한다.
2. 정답지 노출 세 조건을 비교한다. 비교에는 배정 기록의 `calls`를 쓴다.
3. 클린코드 지침을 켜고 끈 결과를 비교한다.
4. 다음 ADR부터 카탈로그 형식을 쓴다.

단계별 시간·토큰·비용 기록은 2026-12-04에 구현됐다. 1번은 코어 변경이므로 별도 과업으로 예심과 계획 시험을 거친다.

# 하네스 개발자 피드백 전수 대조와 0.14.x 정체 원인 분석

기준선: `origin/develop` `36ce790` (공개본 `v0.14.8` 이후 74커밋 진행, 2027-01-01 분석).

2026년 12월 한 달 동안 전체 442커밋 중 352커밋(79.6%)이 집중됐지만 작업 품질을 올리는 연구 구현은 0건에 머물렀고, 내부 규제 예외 패치와 회귀 수습이 개발 자원을 소모했다. 같은 기간 [2026-12-03 외부 AI 하네스 개발자 피드백](HARNESS-FEEDBACK-RESEARCH-2026-12-03.md) 원문 10건을 14개 독립 항목과 검토 중 발견된 실코드 결함 1건(총 15건)으로 분해해 현재 코드와 대조한 결과, 5건은 즉시 도입, 5건은 구조 재정렬 후 변형 채택, 2건은 적용 대상을 분리해 조건부 채택, 3건은 코어 기각이 타당하다.

## 0.14.x 막판 성과 정체의 구조적 원인 5가지 (사실)

| 진단 축 | 확인된 사실 | 정체 원인 |
| --- | --- | --- |
| 규제 강화와 예외 패치의 반복 | [자아비판문](../LUBYANKA-SELF-CRITIQUE.md) 54개 항목 중 후반 25개 대부분이 막판 마찰 기록이다. [정답지](../lubyanka-oracle.json) 59개 요구사항 중 30개에 미해결 106건이 남았다(`ORDER-CLOSURE-01` 14건, `REFUSAL-FORM-01` 12건, `LEDGER-CLOSE-01` 8건, `INTAKE-CARRY-01` 7건, `RESTING-LEDGER-01` 7건). [refusals.pending.json](../packages/lubyanka/refusals.pending.json)에 미정규화 거부 지점 24개 파일 172곳이 남았다. | 차단을 조일수록 소비 프로젝트에서 훅 우회 커밋(`core.hooksPath=/dev/null`)이 발생했다. 이를 다시 받아 주려고 예외 경로(`defer`, `opened`, `opened_read`, `carry`, `ledger close`, 라즈보르 필드별 서명)를 덧붙이면서 `gosplan.mjs`(1,208줄)·`gate.mjs`(1,192줄)·`fallback.mjs`(673줄)·`razbor.mjs`(512줄)의 상태 조합이 급증했고 독립 리뷰를 5~10회씩 반복했다. |
| 연구 결과의 코드 미반영 | [세 연구를 코드로 옮기는 구현 계획](module-plans/RESEARCH-FINDINGS-TO-CODE.md)의 6단계(서사 격리 회귀 시험, 4층 서식 무효화 시험, 보정 루프 홀드아웃 검증, 공리 승인 실험, 클린코드 스킬 비교, 서식 세금 계측) 전부 미구현이다. | 방법론의 품질과 비용을 실측해 개선하는 작업 대신, 내부 방어벽의 예외 구멍을 메우는 데 12월 커밋의 대부분을 썼다. |
| 2사 제공자 하드코딩 | [provider.mjs](../packages/lubyanka/src/core/shared/provider.mjs), [worker.mjs](../packages/lubyanka/src/core/sharashka/worker.mjs), [politruk.mjs](../packages/lubyanka/src/core/politruk/politruk.mjs), [fallback.mjs](../packages/lubyanka/src/core/control/fallback.mjs), [voenpred.mjs](../packages/lubyanka/src/core/voenpred/voenpred.mjs), [razbor.mjs](../packages/lubyanka/src/core/razbor/razbor.mjs) 전역에 `['codex','claude']`가 하드코딩돼 있다. `PROVIDER-FALLBACK-01`이 교차 감찰을 강제한다. | 두 제공자 중 하나라도 계정·한도 장애가 나면 작업자·감찰자 교차 실행과 빈 답 둘째 의견 경로가 정지한다. 제3 제공자를 연결할 추상화 포트가 없다. |
| 세션 감시와 파이프라인의 단절 | [SESSION-GUARD.md](module-plans/SESSION-GUARD.md)와 정답지 `SESSION-PORT-01`·`HOST-FEEDBACK-01` 기준, 세션 훅 어댑터는 [adapters/codex/session.mjs](../packages/lubyanka/adapters/codex/session.mjs) 하나뿐이다. | 실개발 지시의 대다수가 `lubyanka begin` 밖의 일반 채팅 세션에서 발생한다. 다른 AI 에이전트 호스트 세션에는 착수·정본 전달·종료 위생을 강제하는 훅 연결이 없다. |
| 검증 루프 비용 팽창 | [package.json](../packages/lubyanka/package.json)의 `npm test`에 단일 파일 5,070줄(359KB)짜리 `snapshot.test.mjs`가 포함돼 있다. 단위 시험(`test:unit`, 193건)은 수 초지만, PR 필수 검사(`Package for develop`)는 전체 종단 시나리오를 매번 실행해 50분 이상 걸린다. | 문서 수정이나 소규모 변경 PR도 병합 전 1시간 가까이 대기한다. |

## 외부 AI 하네스 개발자 피드백 15건 전수 대조 및 가치 논증

2026-12-03 미팅 원문([1차 대조 기록](HARNESS-FEEDBACK-RESEARCH-2026-12-03.md))의 10개 메시지를 독립 기술 항목 14건과 검토 중 확인된 실코드 결함 1건으로 분해해 판정했다.

### A. 즉시 도입 (5건)

| # | 항목 | 현재 코드 상태 | 가치 논증 |
| --- | --- | --- | --- |
| 1 | 보정 루프 기대값 누출 차단 및 홀드아웃 재측정 (정답지 피드백 검토 중 발견) | [voenpred.mjs](../packages/lubyanka/src/core/voenpred/voenpred.mjs)가 수치 오차 `delta={metric, expected, observed}`를 생성하고 [fallback.mjs](../packages/lubyanka/src/core/control/fallback.mjs)→[worker.mjs](../packages/lubyanka/src/core/sharashka/worker.mjs)가 다음 워커에 그대로 넘긴다. | [ImpossibleBench](https://arxiv.org/html/2510.20270) §5.3에서 실패 정보를 알려 주고 재시도시키자 정상 통과율(80→83%)과 편법률(33→38%)이 함께 올랐다. 단일 기대 수치를 받은 워커는 계산 로직 대신 상수 반환 후보를 만들 수 있고, 현재 감찰이 이를 반려하는 사보타주 회귀 시험이 없다. 비공개 보조 입력(`holdout`) 재측정과 상수 반환 사보타주 시험을 추가한다. |
| 2 | 논문 카탈로그 규격화와 논지 이탈 차단 | 연구 문서가 다수 존재하나 기계 검증 가능한 인용 스키마와 ADR 연결 검사가 없다. | [Yoran 외(2023)](https://arxiv.org/html/2310.01558)는 무관한 검색 문맥이 추론 정확도를 떨어뜨림을 보였다. [ssot.mjs](../packages/lubyanka/src/core/shared/ssot.mjs)의 `governs`·`verified_by` 구조에 맞춰 `출처·판본 / 절·표·그림 / 지지·반박하는 결정 ID / 적용 한계` 4열 스키마를 고정하고, 결정 ID 없는 인용을 거부하는 검사를 붙인다. |
| 3 | 검증된 GitHub 사례 참조와 ADR 우선 작성 | `module-plans/ADR-001~003.md`가 존재하나 코어 구조 변경 시 ADR과 경계 시험 연결을 강제하지 않는다. | [modular-monolith-with-ddd](https://github.com/kgrzybek/modular-monolith-with-ddd/tree/master/docs/architecture-decision-log) ADR 0017처럼 결정 기록과 아키텍처 경계 시험(`verification/architecture-boundary.mjs`)을 1:1로 묶어야 예외 패치가 코어 경계를 무너뜨리는 회귀를 막는다. |
| 4 | 클린코드 스킬 주입과 대조 검증 | [provider.mjs](../packages/lubyanka/src/core/shared/provider.mjs)가 워커 호출 시 Codex `skill_search`·플러그인과 Claude `--disable-slash-commands`·`--setting-sources ""`를 일괄 차단한다. | [SkillsBench](https://arxiv.org/html/2602.12670)에서 사람이 선별한 짧은 스킬(3모듈 이하)은 SWE 통과율을 37.6%→49.2%로 높였으나, 모델이 자동 생성한 스킬은 성능을 낮췄다. [Evaluating AGENTS.md](https://arxiv.org/html/2602.11988v2)에서도 장황한 자동 지침은 통과율 개선 없이 비용만 20% 넘게 늘렸다. 비봉인 전역 스킬 차단은 유지하고, 사람이 작성해 SHA-256으로 봉인한 짧은 `curated_skills`만 경로 스코핑(`governs`)과 린트(`verified_by`)에 묶어 주입한 뒤 ON/OFF 대조 측정으로 승격한다. |
| 5 | LangSmith형 실행 추적·모니터링 | 2026-12-04에 배정 기록 `calls`에 호출별 소요 시간·토큰·비용 기록만 구현됐다. 집계 리포트와 외부 트레이스 내보내기는 없다. | 단계별 병목과 반려 비용을 집계하는 무의존성 `lubyanka metrics` 리포터를 코어에 둔다. 외부 관측 도구가 필요한 호스트에는 원문·코드를 마스킹([LangSmith 마스킹 설정](https://docs.langchain.com/langsmith/mask-inputs-outputs))해 OpenTelemetry로 내보내는 선택형 어댑터를 제공한다. |

### B. 변형 채택 및 구조 재정렬 (5건)

| # | 항목 | 현재 코드 상태 | 논증과 재설계 방향 |
| --- | --- | --- | --- |
| 6~9 | AI 계층화(공통화·수평적 관점)와 하이재킹·인터셉트·AOP 지점 선결정 | 샤라시카 내부는 [worker-space.mjs](../packages/lubyanka/src/core/sharashka/worker-space.mjs)(파일 도구 하이재킹)·[leash.mjs](../packages/lubyanka/src/core/sharashka/leash.mjs)(턴·시간 인터셉트)·`ports.mjs`+`gost.json`(정책 AOP)으로 나뉘어 있다. 반면 세션 계층(`session-guard`)과 훅은 `adapters/codex`·`gate.mjs`·`hooks.mjs`에 흩어져 있다. | 새 프레임워크를 추가하지 않고, 파편화된 훅과 제공자 호출부를 단일 미들웨어 계약(`beforeCall` / `wrapTool` / `afterTurn` / `onStop`)으로 통합한다. 이 계약 위에 Codex·Claude Code·Antigravity 3개 세션 어댑터를 대칭으로 얹는다. |
| 10 | 에이전트 단계화(`조사 → 검증 → 조사 → 검증`) | [intake.mjs](../packages/lubyanka/src/core/gosplan/intake.mjs) 정찰은 저장소 내부만 읽는다. 외부 근거 조사와 반례 대조 단계가 없다. | [SWE-agent](https://arxiv.org/html/2405.15793v3#S5.SS1) §5.1은 무제한 탐색의 예산 소진을, [Agentless](https://arxiv.org/html/2407.01489v2#S5.SS2.SSS3) §5.2.3은 일반 수정에서 고정 절차+테스트 검증의 우위를 보였다. 일반 구현 과업은 현 고정 절차를 유지하고, 설계·ADR·신규 기술 선정 과업에만 최대 2회전 상한의 `조사 → 반례 검증 → 미해결 질문 재조사 → ADR 봉인` 프로파일을 둔다. |

### C. 조건부 분리 적용 (2건)

| # | 항목 | 현재 코드 상태 | 논증 |
| --- | --- | --- | --- |
| 11 | 합성데이터 생성 시 정답지(Oracle) 제공 | 코어 워커에는 Tier 0 격리로 채점 시험을 숨긴다. 오프라인 합성 시험 생성 경로는 별도 없다. | [STaR](https://ar5iv.labs.arxiv.org/html/2203.14465)처럼 오프라인 학습·평가셋·사보타주 픽스처를 만드는 생성기에는 정답지 제공이 유효하다. 반면 코드를 작성하는 샤라시카 워커에 채점 시험을 주면 [ImpossibleBench](https://arxiv.org/html/2510.20270)처럼 편법이 늘어난다. 코어 워커의 Tier 0 격리는 유지하고, 회귀·사보타주 코퍼스 생성기와 오프라인 시뮬레이터에 분리 적용한다. |
| 12 | 2015년 Google AI 논문 | 미팅 단서상 유력 후보는 ① [Distilling the Knowledge in a Neural Network](https://arxiv.org/html/1503.02531v1)(2015, §7 MoE 비교), ② [Hidden Technical Debt in Machine Learning Systems](https://proceedings.neurips.cc/paper/2015/file/86df7dcfd896fcaf2674f757a2463eba-Paper.pdf)(2015, NeurIPS) 두 편이다. | 현재 코드베이스에는 ②번의 설계 원칙(접착 코드·설정 부채·파이프라인 얽힘 통제)을 즉시 채택해 ADR 심사 기준으로 둔다. ①번 지식 증류는 향후 `session-guard`의 문장 규칙 분류기를 경량 로컬 모델로 치환할 때만 검토한다. |

### D. 코어 기각 (3건)

| # | 항목 | 기각 논증 |
| --- | --- | --- |
| 13 | MoE 기반 멀티에이전트 라우팅 | [Shazeer 외(2017)](https://arxiv.org/html/1701.06538v1)의 MoE는 단일 신경망 내부의 토큰 단위 게이팅이다. [Towards a Science of Scaling Agent Systems](https://arxiv.org/html/2512.08296v2)(2025, 180개 구성 비교)에서 병렬화 가능한 과제에서는 중앙 조정이 +80.8% 높았으나, 순차·상태 의존 과제에서는 시험한 다중 에이전트 구성 전부가 -39% ~ -70% 하락했고 검증 없는 병렬화는 오류를 17.2배 키웠다. 직렬 배차·독립 교차 검증과 명시적 규칙 기반 역할 라우팅을 유지한다. |
| 14 | LangChain 코어 런타임 의존성 | [방법론 정본](../governance/LUBYANKA.md#코어-런타임-의존성-제거와-macos-네이티브-실행-증명)의 코어 무의존성 원칙과 충돌한다. `wrap_tool_call`·`before_model` 미들웨어 패턴만 무의존성으로 흡수한다. 호스트 앱이 자기 서비스 코드에 쓰는 것은 제한하지 않는다. |
| 15 | LangGraph 코어 런타임 의존성 | [LangGraph 지속 실행](https://docs.langchain.com/oss/python/langgraph/durable-execution)의 스레드 대화 재개는 매 시도마다 오염된 작업자 세션을 폐기하고 Git 트리·원장으로만 상태를 넘기는 루비얀카의 핵심 설계(원고 0004·0010)와 충돌한다. 상태 재개는 이미 원장(`ledger.json`)이 암호학적 지문 결합으로 수행한다. |

## 도입 로드맵 (계획)

### Phase 0: 막판 정체 해소 (선결)
1. 5,070줄 `snapshot.test.mjs`를 `unit`(수 초)·`contract`(1~2분)·`release-e2e`(릴리스·코어 변경 시)로 분리해 PR 대기 병목을 줄인다.
2. 새 예외 패치 추가를 중단하고, [정답지](../lubyanka-oracle.json) 미해결 106건을 `실제 소비 앱 차단(수정) / 과설계(단순화로 삭제) / 후속 단계`로 분류한다.

### Phase 1: 다중 제공자 풀과 통합 미들웨어 (피드백 #6~9)
1. `provider.mjs`의 `['codex','claude']` 2사 하드코딩을 `providerRegistry`(Claude·Antigravity/Gemini·Codex·사용자 정의 CLI)로 교체한다. 교차 감찰은 작업자와 다른 가용 제공자를 우선하고, 단일 제공자만 가용할 때는 명시적 격리 세션 폴백 기록 정책을 둔다.
2. 샤라시카와 `session-guard`를 단일 미들웨어 계약(`beforeCall` / `wrapTool` / `afterTurn` / `onStop`)으로 통합하고, `adapters/codex`와 대칭인 Claude Code·Antigravity 세션 어댑터를 연결한다.

### Phase 2: 고가치 피드백 5건 코드화 (피드백 #1~5)
1. `voenpred` 측정 규칙에 비공개 `holdout` 입력을 추가하고, 기대값 상수 반환 사보타주 회귀 시험을 고정한다.
2. `governance/adr/`와 4열 논문 카탈로그 스키마를 정본에 편입하고, 결정 ID 없는 인용과 `architecture-boundary.mjs` 미연결 ADR을 검사에서 차단한다.
3. `lubyanka.json`에 사람이 작성해 SHA-256으로 봉인한 짧은 `curated_skills` 슬롯을 추가하고 `governs`·`verified_by`와 묶는다.
4. 원장 `calls`를 집계하는 `lubyanka metrics` CLI와 원문·코드 마스킹 기반 선택형 OTel 어댑터를 추가한다.

### Phase 3: 실증 A/B 실험 후 기본값 승격
Phase 2의 `lubyanka metrics`로 [구현 계획](module-plans/RESEARCH-FINDINGS-TO-CODE.md)의 미실행 실험 4건을 측정해 숫자가 개선된 설정만 기본값으로 승격한다.
1. `curated_skills` ON vs OFF (통과율·재시도·토큰 비용)
2. 정답지 노출 3조건(인수 조건만 vs 입출력 예시 일부 vs 읽기 전용 시험)의 통과율 vs `CHEAT` 반려율
3. 서사 격리 및 4층 서식 무효화 회귀 시험([강철 껍질과 서식의 관문](IRON-CAGE-FORM-RESEARCH-2026-12-06.md), [일관성과 몰입 원리](CONSISTENCY-COMMITMENT-RESEARCH-2026-12-06.md))
4. 설계 과업 한정 2회전 `조사→검증` 프로파일의 무관 인용률·반례 누락률 비교

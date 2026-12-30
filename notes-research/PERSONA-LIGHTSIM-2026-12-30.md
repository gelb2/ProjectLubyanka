# persona-lightsim v2의 합성 설문과 감사 범위

`persona-lightsim` v2([README](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/README.md), 2026-12-30 기준)는 제품 아이디어나 문구를 실제 사용자에게 묻기 전에 합성 페르소나 반응으로 빠르게 탐색하는 도구다. NVIDIA Nemotron-Personas 합성 프로필을 표본으로 뽑고 코딩 에이전트나 로컬 LLM이 설문·심층면접(IDI)·표적집단면접(FGI) 응답을 생성한다. 이어 5개 스킬과 Python 스크립트가 설문 문항 검사, 응답 집계, 6단계 감사, SQLite 팩 빌드, 오프라인 HTML 보드 렌더링을 처리한다.

한국 Lite 표본을 이용한 대조 실험([실험 로그](PERSONA-LIGHTSIM-2026-12-30.txt))에서 같은 응답 파일에 `seed 7` 표본 대신 `seed 8` 표본을 대입하자 27건 모두 같은 행의 `uuid`는 일치하고 `persona`는 불일치했다. 이 상태에서도 감사(`audit`)는 `PASS`를 반환했지만 긍정률이 가장 높은 연령대는 35세 미만에서 55세 이상으로 뒤바뀌었다. 같은 행 번호가 다른 사람을 가리켜도 이 감사만으로는 구분할 수 없었다.

## 아키텍처와 README 주장 대조

| 항목 | README 주장 | 구현과 한계 |
| --- | --- | --- |
| 2차 확산 설문 | 1차 요약을 반영한 2차 반응 관찰 | 25명 묶음 독립 판정 후 1차 분포 요약을 같은 표본에 재주입한다([SKILL.md](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-lightsim/SKILL.md#L65-L99)). 독립 반복이나 실제 네트워크 전파를 모사하지 못한다. |
| 로컬 설문 배치 | 대규모 표본 자동 설문 | `run-survey` 기본값은 5명 묶음이며 한국 인구통계를 전제한 고정 프롬프트를 사용한다([interview_harness.py](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-lightsim/scripts/interview_harness.py#L1369-L1421)). `persona`는 320자, `professional_persona`는 240자로 잘리며 100명 1회차를 계산하면 스킬 4배치와 로컬 20배치로 호출 단위가 갈린다([로컬 기본값](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-lightsim/scripts/interview_harness.py#L1746)). |
| IDI·FGI 실행 | 다중 참여자 정성 조사 | IDI는 인물별 프로필과 대화 이력을 누적하고([interview_harness.py](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-lightsim/scripts/interview_harness.py#L1424-L1475)), FGI는 독립 사전 입장·3라운드·사후 입장을 거치되 로컬 3라운드 선택지가 안내·AI 검토·사람 상담으로 고정되어 있다([interview_harness.py](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-lightsim/scripts/interview_harness.py#L1568-L1684)). 로컬 실행에서는 단일 클라이언트가 모든 역할을 수행하므로 다른 도메인에 적용할 때는 프롬프트의 한국 인구통계 가정과 고정 선택지를 먼저 교체해야 한다. |

## 표본 추출과 합성 UUID 충돌

기본 추출 경로는 파일별로 비율을 반올림한 뒤 잘라내고 부족분을 보충하지 않는다([sample_personas.py](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-research/scripts/sample_personas.py#L268-L297)). 한국 Lite 데이터는 파일 9개 각 1,111행(합계 9,999행)으로 구성되어 있어 10·30·60·100명을 요청하면 실제 추출 건수는 9·27(3×9)·60·99명이었다. 반면 `quota` 경로는 저수지 추출을 사용해 30명 요청에 정확히 30/30명을 채웠다([sample_personas.py](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-research/scripts/sample_personas.py#L420-L495)).

원본 데이터에 `uuid` 열이 없으면 행 번호 기반 `synthetic-local-XXXXXX`를 부여한다([sample_personas.py](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-research/scripts/sample_personas.py#L164-L185)). 동일 `seed 7` 재추출은 바이트 단위까지 일치(`cmp=0`)했다. 그러나 `seed 8`로 바꾸면 같은 위치 27건 전부 `persona` 문자열은 달라지는데 `uuid`는 그대로 유지된다. 이 표본에 기존 응답을 그대로 재집계하자 `age_band` 분포 분기 경보 최상위 쌍이 `<35 vs 35-54`(28.6%p)에서 `55+ vs 35-54`(26.2%p)로 바뀌고 `sex` 격차는 24.7%p에서 30.0%p로 커졌으며 경보 총수는 3건에서 2건으로 줄었다. 이 현상은 `uuid`가 없는 로컬 데이터에 한정되므로 원본 UUID를 포함한 데이터셋으로 일반화해서는 안 된다.

## 집계와 감사가 확인하는 범위

집계 스크립트는 집단별 표본 수가 3 이상인 하위집단 사이에서 `yes+maybe` 비율 차가 20%p 이상이거나 평균 점수 차가 0.8 이상이면 분포 분기 경보를 띄우지만 심슨 역설의 방향 반전 검정은 수행하지 않는다([aggregate_judgments.py](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-lightsim/scripts/aggregate_judgments.py#L285-L324)). 가설별로 측정값과 기각 기준을 비교한다([aggregate_judgments.py](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-lightsim/scripts/aggregate_judgments.py#L333-L410)). `--expected-n`을 생략하면 입력 표본 수를 기대치로 삼으며, 집계 JSON을 먼저 디스크에 쓴 뒤 종료 코드를 반환한다([aggregate_judgments.py](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-lightsim/scripts/aggregate_judgments.py#L558-L618)).

감사 모듈은 6개 게이트를 검사한다([interview_harness.py](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-lightsim/scripts/interview_harness.py#L600-L705), [G1-G6 구현](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-lightsim/scripts/interview_harness.py#L791-L958)). G1은 ID 참조와 원본 누락·중복을 확인하지만 이번 시험에서는 응답 파일 없이 집계 JSON이 남아 있어도 G1을 통과했다. G2는 IDI 인용문이 해당 면접 전체 답변에 포함되는지 검사하고, G3는 집계 결과가 있을 때 하위집단 존재 여부를 확인한다. G4는 응답 수렴 경고, G5는 분포 괴리 정보와 FGI 동조 경보를 남긴다. G6는 가설 표기, 허용된 팩트 상태, 실구매율 표본 수 등을 점검하되 외부 진위는 판정하지 않는다. G1·G2·G3·G6에서 실패하면 감사를 통과하지 못한다. `next_real_validations`가 빈 배열이면 경고(`PASS_WITH_WARNINGS`)로 통과한다.

`init-study`는 `sealed_at`을 기록하지만 기본 가설 H1의 문구와 지표가 다르다. 문구는 문제와 절차를 미리 알았는지 묻고 `metric_rule`은 `adoption`의 `yes` 비율을 측정한다([interview_harness.py](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-lightsim/scripts/interview_harness.py#L80-L134)). 봉인 시각과 `falsify_if`(50% 미만)를 유지한 채 `metric_rule.falsify_threshold`만 0.8로 수정해 재집계하면 감사 통과 상태에서 신호가 뒤집히며, SQLite `hypothesis_signals` 조회 결과에도 50% 문구와 `< 0.8` 임계치가 함께 남는다([build_opencrab_pack.py](https://github.com/Dominic-DK/persona-lightsim/blob/0eba70fb8a38bc5ea2dfea4a9f1d5dc86fdd2e3a/.claude/skills/persona-lightsim/scripts/build_opencrab_pack.py#L86-L107)).

## 재현 조건과 실행 결과

검증 환경은 Python 3.12.13과 `pyarrow 27.0.0`이다. 이 환경에서 `python -m unittest discover -s tests -v`는 9건 모두 통과했고 오프라인 보드 `research_board.html`(27KB)도 생성되었다. 실모델 호출과 실사용자 조사는 실행하지 않았다.

원본 한국 Lite 데이터는 `python scripts/setup_data.py --countries korea --no-venv`로 준비한다. 기본 표본은 `--countries korea --n 30 --seed 7`로 추출하고 쿼터 표본은 `study_name`을 `quota`로 두고 단일 `all` 그룹 30명을 지정한다. 스터디 디렉터리는 `python interview_harness.py init-study --study-dir check --study-id check`로 초기화한다.

시험 응답(`check/judgments/pass1_batch1.jsonl`)은 표본 각 행의 `idx`와 `uuid`를 복사하고 `idx%3==0`이면 `adoption`에 `no`, 나머지는 `yes`를 넣는다. `payment`는 `none`, `reason`은 `fixture` 뒤에 행 번호를 붙인 문자열, `segment`는 `test`로 채운다. `empty_plan`을 제외한 실험에서는 `next_real_validations`에 `["사용성 실험"]`을 넣는다.

집계는 `python aggregate_judgments.py --personas <표본> --judgments check/judgments --out check/aggregate --hypotheses check/hypotheses.json`으로 실행하고 감사는 `python interview_harness.py audit --study-dir check --personas <표본>`으로 별도 실행하며 기준선에서 변수를 하나씩만 바꿨다.

| 실험 | 변경 변수 | 집계 유효/기대 | 집계 종료 | H1 신호(관측치) | 감사 판정(`checked_refs`) | 감사 종료 |
| --- | --- | --- | --- | --- | --- | --- |
| `empty_plan` | 기본 검증 계획(빈 배열) | 27/27 | 0 | `SUPPORT_SIGNAL`(0.6667) | `PASS_WITH_WARNINGS`(27) | 0 |
| `base` | 기준선 | 27/27 | 0 | `SUPPORT_SIGNAL`(0.6667) | `PASS`(27) | 0 |
| `expected30` | `--expected-n 30` 지정 | 27/30 | 1 | `SUPPORT_SIGNAL`(0.6667) | `PASS`(27) | 0 |
| `short` | 응답 1건(`idx=26`) 누락 | 26/27 | 1 | `SUPPORT_SIGNAL`(0.6538) | `FAIL`(26) | 1 |
| `wrong` | 1행 `uuid`를 `bad`로 변조 | 26/27 | 1 | `SUPPORT_SIGNAL`(0.6923) | `FAIL`(27) | 1 |
| `switched` | 표본만 `seed 8`로 교체 | 27/27 | 0 | `SUPPORT_SIGNAL`(0.6667) | `PASS`(27) | 0 |
| `absent` | 정상 집계 후 응답 파일 삭제 | 27/27 | 0 | `SUPPORT_SIGNAL`(0.6667) | `PASS`(0) | 0 |
| `changed` | `falsify_threshold` 0.5→0.8 | 27/27 | 0 | `COUNTER_SIGNAL`(0.6667) | `PASS`(27) | 0 |

## 감사 조건별 대조 시험

기본 H1 수치를 0.8로 바꾼 `changed` 조건 결과물을 복사하고 각 사례에 시험용 IDI 기록을 최소 한 건 추가한 뒤 `audit` 단계만 단독 실행했다.

| 검사 | 바꾼 입력 | 관측 | 감사 종료 |
| --- | --- | --- | --- |
| G2 | 발화에 없는 인용 삽입 | FAIL 판정 | 종료 코드 1 |
| G3 | 집계 파일에서 `subgroups` 항목 제거 | FAIL 판정 | 종료 코드 1 |
| G4 | 서로 다른 IDI 두 건의 답변을 `price high`로 통일 | 자카드 유사도 1.0 산출, PASS_WITH_WARNINGS 판정 | 종료 코드 0 |
| G5 | `trial` 집단 설문 긍정률 70% 기입 및 해당 집단 IDI 한 건 `no` 고정 | 70%p 괴리 감지, PASS 판정 | 종료 코드 0 |
| G6 | `fact_check.json`에 `invalid` 상태 추가 | FAIL 판정 | 종료 코드 1 |

## 루비얀카 적용 제안 (세션 판단)

[루비얀카 계층 계약](../packages/lubyanka/pipeline.md)에 이 파이프라인을 적용할 때는 구현 전 탐색 보조 단계로 배치하는 편이 적합하다. 합성 응답 신호는 후보 문구의 우선순위를 좁히고 반례 질문을 뽑는 데 활용한다. 실제 배포 판단은 실사용자 관측 데이터에 근거해 내린다. 예를 들어 온보딩 첫 화면 문구를 기능 나열형과 문제 해결형 두 가지로 만든 뒤 신규 가입자에게 무작위로 나누어 보여주고 첫 작업 완료율과 이탈 지점을 비교하는 실험을 설계할 수 있다.

이번 반례를 줄이려면 네 가지 점검을 계층 역할에 연결해 운용할 수 있다. 고스플란은 봉인한 가설 원문과 수치 규칙을 외부 기준본으로 고정하고 기대 표본 ID 집합과 회차 요구사항을 계약에 적는다. 샤라시카는 격리 환경에서 표본을 추출하고 합성 응답을 생성하며 표본 전체 지문과 응답을 함께 묶어 넘긴다. 보옌프레드는 독립 시험으로 집계 종료 상태와 감사 결과를 따로 검사하고, 요구된 회차별 원본 응답이 기대 ID 집합과 일치하는지 확인한다. 이때 `checked_refs`에는 IDI와 FGI 참조까지 섞이므로 기대 표본 수와 직접 비교하면 오류가 난다. 폴리트루크는 생성된 보드와 SQLite 신호를 외부 고정 기준본과 원본 시험 응답에 대조해 사후 임계치 변경이나 표본 혼입 여부를 검토한다.

## 게임 기획자용 도구의 범위 (세션 판단)

루비얀카와 분리된 게임 기획자용 독립 도구를 시험하고, 루비얀카와는 선택 연동으로 두는 방향을 검토한다. 초기에는 기존 기획서와 보상표를 읽는 스킬로 시작해 persona-lightsim의 표본 추출과 개별 인터뷰 준비만 교체 가능하게 감싸며, 게임별 플레이 이력·장르 숙련·가용 시간과 게임 수치 계산은 자체 관리한다. 이때 [계층 경계](../governance/LUBYANKA.md#코어와-호스트-정책의-경계)와 [게임의 상태를 준비해 실측한 사례](SHARASHKA-GAME-VALIDATION-CASES.md)를 참고한다.

앞선 `switched` 실험에서는 표본을 바꿔도 UUID가 같아 감사가 통과했다. 긍정률이 가장 높은 연령대가 바뀌었으므로 표본과 응답의 연결을 별도로 검사해야 한다.

첫 강화 비용이 100에서 150으로 오르고 시작 잔액 0, 매 판 30, 한 판 3분이며 다른 수입·소비가 없을 때, 대기·실패 없이 필요 판수는 4판 12분에서 5판 15분으로 늘어난다. 10분 동안 모을 수 있는 재화는 90이므로 양쪽 모두 불가능하며, 12분 이상 15분 미만인 이용자가 첫 세션 안에 강화하지 못하게 된다.

합성 인터뷰에서 제기된 재미나 이탈은 플레이테스트에서 검증할 가설로 구분해 다룬다. 향후에는 과거 기획 변경 사례의 결론을 가린 채 일반 검토와 특화 도구 각각에서 실제 로그와 겹치는 지적과 오경보를 비교할 수 있다. 같은 시간에 일반 검토보다 유효한 지적이 늘지 않고 오경보도 줄지 않으면 별도 개발의 근거가 약하다.

# 루비얀카 문서 정본과 모듈 배치 진단

원격 `develop`의 `3a83a8d`와 `main`의 `6c9e774`는 파일 트리가 같다. 패키지 선언 버전은 0.10.0이다. 사용자가 열어 둔 기본 폴더의 로컬 `main`은 `fe764d6`이다. 아래 경로와 수치는 원격 두 브랜치의 공통 트리 기준이다. 0.11.0 주제별 자아비판문 후보는 별도 브랜치에 있다.

## 어떤 문서를 기준으로 판단하는가

| 확인할 질문 | 정본과 참조 방향 |
| --- | --- |
| 개발자가 무엇을 지시했나 | [원고 접수표](../notes-research/manuscripts/README.md)에서 번호로 원본을 찾는다. 후속 정정도 별도 원본이다. ADR-001은 0009, ADR-002는 0010과 적용 범위를 정한 0011이다. |
| 어느 문서에 결정권이 있나 | 개발자 지시 → [최상위 기획 정본](../governance/PROJECT-CHARTER.md) → 해당 범위의 하위 정본 순이다. 상위 기획은 범위당 정본 하나를 지정한다. [AGENTS.md](../AGENTS.md)와 [저장소 README](../README.md)는 여기로 들어오는 경로다. |
| 어떤 절차를 지켜야 하나 | [방법론 정본](../governance/LUBYANKA.md)이 개발·검증·종료 원칙을 정한다. 상위 기획이 지정한 [계층 간 계약 정본](../notes-research/oracle-scaffold/pipeline.md)이 원장, 입력, 출력, 서명과 재배차 형식을 정한다. 다섯 모듈의 교환 규칙이 이 파일에 모여 있다. |
| 특정 요구를 어떻게 검증하나 | [정답지](../lubyanka-oracle.json)에 요구·기대값·증거가 있다. [자아비판문](../LUBYANKA-SELF-CRITIQUE.md)은 과거에 놓친 조건과 교정 기록이다. [프로젝트 실행 설정](../lubyanka.json)이 방법론·정답지·자아비판문과 생산자 검사기를 실제 경로로 연결한다. |
| 어떤 문서가 코드 변경 시 자동 검측되나 | 생산자 [GOST](../gost.json)의 `ssot_docs`는 빈 배열이다. 프로젝트의 필독 문서 지정과 `governs / verified_by`를 통한 변경 검측은 별도 경로다. 이 판본에서 해당 배열을 통해 바인딩된 생산자 문서는 0개다. |
| 어떤 파일이 계획이고 어떤 파일이 증거인가 | [모듈별 계획](../notes-research/module-plans)은 작성 당시의 구현 순서와 인수 기준이다. 예를 들어 [초기 폴백 계획](../notes-research/module-plans/FALLBACK.md)은 국소 수정 1회를 적고, 현행 방법론과 실행 계약은 수렴성 오차에 최대 3회를 정한다. [검증 기록](README.md)은 시험한 버전과 환경에 한해 읽는다. |

## 다섯 모듈이 처리하는 일과 판정권

아래는 소스의 호출·분기와 원장 기록을 따라간 결과다. 경로의 기준은 [npm 패키지 루트](../notes-research/oracle-scaffold)다.

| 모듈 | 실제 구현·입력 | 걸러내는 행동과 다음 단계 |
| --- | --- | --- |
| 고스플란 | [gosplan](../notes-research/oracle-scaffold/src/core/gosplan.mjs), [intake](../notes-research/oracle-scaffold/src/core/intake.mjs), [dispatch](../notes-research/oracle-scaffold/src/core/dispatch.mjs). 원문·승인된 예심·계획·GOST·범위를 읽는다. | 원문 분해 실패, 계획 불일치, 허용 범위 충돌을 검사한다. 원문 바이트·기준 커밋·잠금 지문을 원장에 고정하고 조건이 맞는 태스크를 배차한다. 여기서의 승인은 작업 착수까지다. |
| 샤라시카 | [worker](../notes-research/oracle-scaffold/src/core/worker.mjs), [worker-space](../notes-research/oracle-scaffold/src/core/worker-space.mjs), [leash](../notes-research/oracle-scaffold/leash.mjs). 봉인한 단일 과업과 허용 자료로 새 작업자를 실행한다. | 읽기·쓰기 범위와 턴·시간 한도를 제어한다. 작업자는 후보나 근거 있는 중단 요청을 제출한다. 후보는 독립 검측으로, 중단 요청은 [항명 검토](../notes-research/oracle-scaffold/src/core/abort-review.mjs)로 보낸다. 루트의 [sharashka.mjs](../notes-research/oracle-scaffold/sharashka.mjs)는 별도의 시나리오 시험을 담당한다. |
| 보옌프레드 | [voenpred](../notes-research/oracle-scaffold/src/core/voenpred.mjs)의 `inspect`와 `voenpred`. 후보 트리를 잠금과 보호 파일, 호스트가 등록한 검사·기대값과 대조한다. | 범위 이탈, 변조, 금지 패턴, 계약·빌드·수치 미달을 단계별로 기록한다. 후보별 결과를 `voenpred_report.json`에 쓰고 하나 이상 통과하면 감찰을 연다. 감찰에는 통과한 후보만 들어간다. |
| 폴리트루크 | [politruk](../notes-research/oracle-scaffold/src/core/politruk.mjs)의 `reviewPacket`, `checkEvidence`, `politruk`. 검측을 통과한 후보·원문·근거를 새 감찰 세션에 준다. | 요구 누락·축소, 회귀, 기만, 월권, 시각 이탈을 심사한다. 형식이나 근거 좌표가 잘못된 응답도 반려한다. 통과 후보를 원장에 지정하고 판정을 `politruk_verdict.json`에 기록한다. Git 반영은 후속 정산이 맡는다. |
| 라즈보르 | [razbor](../notes-research/oracle-scaffold/src/core/razbor.mjs), [ecn](../notes-research/oracle-scaffold/src/core/ecn.mjs), [사건 수집](../notes-research/oracle-scaffold/razbor-evidence.mjs), [기록 저장](../notes-research/oracle-scaffold/razbor-store.mjs). 종료 사건과 봉인한 증거를 읽는다. | 조건이 맞는 사건에서 시스템 결함과 변경안(ECN)을 낸다. 좌표·패치 검증을 통과한 제안만 대기에 둔다. 사용자가 같은 변경에 서명하면 전용 작업 트리에 준비한다. 제품 브랜치 반영에는 별도 시험·커밋·병합이 필요하다. |

다섯 모듈 밖에도 결정권이 있다. [execute](../notes-research/oracle-scaffold/src/core/execute.mjs)가 상태에 따라 다음 모듈을 호출한다. [fallback](../notes-research/oracle-scaffold/src/core/fallback.mjs)의 `retry`가 보정·폐기·격리를 나누고, `settle`은 두 판정이 가리키는 후보와 병합 직전 재검측을 확인한다. 고위험 후보에는 해당 트리에 대한 사용자 승인이 필요하다. [halt](../notes-research/oracle-scaffold/src/core/halt.mjs)가 완료 전 정지 증명을 확인한다. 이 제어 코드를 어느 한 검측 모듈의 부속물로 옮기면 소유권이 잘못 드러난다.

## 확인한 배치·참조 문제

1. **연구 폴더 안에 배포 제품이 있다.** `notes-research/oracle-scaffold/`가 실제 npm 루트다. 바로 아래에 MJS 49개가 있고, 그중 9개는 단위 시험, 15개는 같은 이름의 `src/core` 구현을 다시 내보내는 한 줄 파일이다. `src/core/`에는 MJS 17개가 한 층에 놓여 있다. npm 명령 4개와 공개 엔진 진입점은 모두 루트 파일을 가리킨다. [패키지 명세](../notes-research/oracle-scaffold/package.json)
2. **사용 안내의 버전이 갈린다.** 저장소 README의 설치 명령은 0.5.3을 고정하고 같은 트리의 패키지 README는 0.10.0을 고정한다. 설치 안내의 버전 출처를 하나로 정하고 두 문서에 노출되는 명령을 패키지 버전과 대조할 필요가 있다. [저장소 안내](../README.md) · [패키지 안내](../notes-research/oracle-scaffold/README.md)
3. **파일이 존재해도 해당 절을 못 찾는 링크가 있다.** 추적 중인 Markdown 52개에서 코드 펜스 밖의 인라인 상대 링크 401곳을 추출했다. 대상 경로는 모두 존재했다. 0.5.2 바사리 보고서가 가리키는 `managed.md#검증-브라우저`에는 그 제목이 없다. 당시 설명으로 연결하려면 당시 커밋을 고정하고, 현행 절차로 연결하려면 현재 검증 문서를 가리켜야 한다. [당시 보고](vasari-consumer-0.5.2.md) · [현행 절차](browser-lifecycle.md)
4. **공용 함수와 모듈 소유 함수가 섞였다.** 루트와 코어의 구현 파일에서 상대 정적 import를 세고 재수출 파일과 시험을 제외했다. `lab.mjs`와 `project.mjs` 각각을 27개 파일이 사용한다. `gosplan.mjs`는 20개 파일에서 참조한다. 여기에는 원장 읽기·게시·경로 접근이 포함된다. 특히 `gosplan → halt → gosplan` 양방향 import가 있다. `halt`가 가져가는 것은 `recordDir`와 `taskLock`이다. 공통 원장 접근부터 떼어낼 후보가 구체적으로 보인다. [고스플란](../notes-research/oracle-scaffold/src/core/gosplan.mjs) · [정지 증명](../notes-research/oracle-scaffold/src/core/halt.mjs)
5. **이동 영향은 import 밖에도 있다.** npm 포함 목록은 파일명을 열거한다. 정적 아키텍처 검사는 패키지 루트와 `src/core`를 지정한다. CI·릴리스는 현재 연구 폴더로 이동해 시험하고 패킹한다. 오프라인 패킹 예행에서 82개 항목과 Markdown 6개를 확인했다. 저장소의 기획·방법론 정본은 이 배포 목록 밖에 있다. [아키텍처 검사](architecture-boundary.mjs) · [브랜치 CI](../.github/workflows/branch-route.yml) · [릴리스 스크립트](main-release.sh)

## 정리 순서 제안

1. 기획 정본에서 모듈별로 한 경로를 따라갈 수 있게 한다. 각 모듈의 계약 절, 실행 함수, 입력·출력, 반려 코드, 승인 주체, 대표 반증 시험을 연결한다. 현재의 교환 계약을 복제하지 않고 해당 절을 참조한다. README 설치 버전과 절 링크부터 바로잡는다.
2. 패키지 루트를 유지한 채 `src/core/` 아래에 모듈별 폴더를 나눈다. `shared/`에는 원장 경로·지문·파일 읽기 등 복수 모듈이 같은 의미로 쓰는 기능을 둔다. 배차나 처분 권한이 있는 함수는 책임 모듈에 둔다. `execute`, 재시도·정산, 정지 증명은 다섯 모듈을 호출하는 제어 영역으로 묶는다. 호스트 어댑터는 코어 밖에 둔다.
3. 모듈 하나를 옮길 때마다 기존 진입점·어댑터·시험의 경로를 확인한다. 빈 프로젝트에 tarball을 설치해 공개 API와 네 CLI, 해당 모듈의 통과·반려 및 다음 원장 상태를 대조한다. 모듈별 확인 뒤 같은 후보로 전체 설치 회귀를 실행한다. npm 루트 자체의 이전은 마지막에 CI·게시·포함 목록 변경과 함께 검증한다.

이번 진단에서 원고 접수표의 지문 11건을 원본 파일과 대조했다. 원고 보존·아키텍처 경계 시험 2건과 생산자 아키텍처 검사가 통과했다. 모듈별 판정 설명은 이 커밋의 소스와 계약을 대조한 결과다. 제품 코드 이동, 실모델 실행, 새 버전 배포는 진단 범위 밖이다.

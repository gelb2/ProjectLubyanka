# 실행 모듈과 판정권

[English](README.en.md)

실행은 고스플란의 예심·배차, 샤라시카의 격리 생산, 보옌프레드의 기계 검측, 폴리트루크의 독립 감찰 네 단계로 진행하며, 이후 조건에 따라 라즈보르가 사후 감사를 수행한다.

| 모듈 | 하는 일 |
| --- | --- |
| [고스플란](#gosplan) | 사용자 원문, GOST 정책 계약, 작업 범위와 lubyanka.json에 매핑된 제품 문서 초안을 검증해 각 판본·과업의 원문 바이트, 계획, GOST를 봉인한 버전 원장을 발행하고 선행 조건을 충족한 과업을 배차한다. |
| [샤라시카](#sharashka) | 승인된 제품 문서가 먼저 반영된 기준 트리에서 일회용 작업자를 격리 실행해 코드 후보나 근거 있는 중단 요청을 생산한다. |
| [보옌프레드](#voenpred) | 후보 트리의 허용 경로, 승인 문서 바이트, 보호 파일, 금지 패턴을 검사하고 호스트 검증 명령을 실행해 기계 판정을 기록한다. |
| [폴리트루크](#politruk) | 기계 검측을 통과한 후보의 원문, 승인 문서, diff, 실측과 시각 증거를 새 감찰 세션에서 대조해 의미 판정을 발급한다. |
| [라즈보르](#razbor) | 구성한 호스트에서 격리, 폐기 이력(반공리), 항명 기록, 등록 정본 관할 파일 변경 시 개별 사후 감사를 열고 설정된 DONE 건수마다 정기 감사를 실행해 결함 좌표와 검증된 변경안(ECN)을 생성한다. |

[제어기 · 재시도와 정산](#control) · [호스트 정책과 GOST](#host) · [CLI와 로컬 세션](#cli)

<a id="gosplan"></a>

## 고스플란

정찰기가 기준 커밋의 범위 파일, lubyanka.json에 계약으로 매핑된 제품 문서, GOST 계약을 대조해 숨은 가정과 제품 문서 변경안을 작성하며, 독립 계획 시험을 통과해야 원장을 발행한다. 출력은 각 판본과 과업의 원문 바이트·계획·GOST를 봉인하고 과업별 잠금 디렉터리, 공개 인터페이스 인계, 의존성 순서를 담은 버전 원장이다. 보호 경로 쓰기, 중복 정책 정본, 누락된 문서나 깨진 기준 트리 검증, 순환 의존성이 발견되면 배차를 즉시 차단한다.

- 이론 · [0001](../../../../docs/이론적-근거.md#m0001) · [0003](../../../../docs/이론적-근거.md#m0003) · [0008](../../../../docs/이론적-근거.md#m0008)
- 코드 · [intake.mjs](gosplan/intake.mjs) · [gosplan.mjs](gosplan/gosplan.mjs) · [dispatch.mjs](gosplan/dispatch.mjs) · [product-documents.mjs](gosplan/product-documents.mjs) · [interface-handoff.mjs](gosplan/interface-handoff.mjs)
- 계약과 계획 · [실행 계약](../../pipeline.md#예심과-원본) · [구현 계획](../../../../notes-research/module-plans/GOSPLAN.md)
- 검증 · [session-installed.mjs](../../../../verification/session-installed.mjs) · [partial-installed.mjs](../../../../verification/partial-installed.mjs)

<a id="sharashka"></a>

## 샤라시카

Codex를 기본 작업자로 호출하고 불가 시 Claude로 전환하며, 작업자는 제어기가 허용한 읽기·쓰기 범위와 난이도별 턴·시간 한도 안에서 동작한다. 출력은 후보 Git 트리 또는 좌표와 근거를 담은 구조화한 항명(ABORT)이며, 작업자는 시험 통과를 서명하거나 업무를 스스로 종료할 권한이 없다. 허용 범위 밖 쓰기 호출은 거절되지만 작업자가 다음 턴에서 수정할 수 있고, 절대 시간 만료는 후보 없이 실패하며, 작업자가 실행한 보조 빌드 결과로 기계 검측을 대체할 수 없다.

- 이론 · [0002](../../../../docs/이론적-근거.md#m0002) · [0004](../../../../docs/이론적-근거.md#m0004) · [0008](../../../../docs/이론적-근거.md#m0008)
- 코드 · [worker.mjs](sharashka/worker.mjs) · [worker-space.mjs](sharashka/worker-space.mjs) · [leash.mjs](sharashka/leash.mjs) · [abort-review.mjs](sharashka/abort-review.mjs) · [sharashka.mjs](sharashka/sharashka.mjs)
- 계약과 계획 · [실행 계약](../../pipeline.md#샤라시카-실행) · [구현 계획](../../../../notes-research/module-plans/SHARASHKA.md)
- 검증 · [amendment-v11-installed.mjs](../../../../verification/amendment-v11-installed.mjs) · [fallback-trial.mjs](../../../../verification/fallback-trial.mjs)

<a id="voenpred"></a>

## 보옌프레드

GOST 정책 계약과 호스트가 등록한 검증 명령·수치 기준을 파일·네트워크 범위가 제한된 네이티브 실행 환경이나 macOS 샌드박스에서 등록 순서대로 실행하고, 실측값·종료 코드·출력 요약을 원장 보고에 결합한다. 모든 필수 검사를 통과한 후보만 독립 감찰로 넘기며, 수치 미달과 호스트가 등록한 패턴에 일치하는 단순 빌드 오류를 보정 경로에 전달한다. 승인 문서 변조·삭제나 보호 파일 수정은 TAMPER로 즉시 반려하고, 바인딩 문서 검증 실패는 DOC_DRIFT로, 필수 입력 누락이나 측정 파일 오류는 검측 실패로 기록한다.

- 이론 · [0003](../../../../docs/이론적-근거.md#m0003) · [0008](../../../../docs/이론적-근거.md#m0008) · [0009](../../../../docs/이론적-근거.md#m0009)
- 코드 · [voenpred.mjs](voenpred/voenpred.mjs)
- 계약과 계획 · [실행 계약](../../pipeline.md#보옌프레드-실행) · [구현 계획](../../../../notes-research/module-plans/VOENPRED.md)
- 검증 · [pipeline.mjs](../../../../verification/pipeline.mjs) · [portability-installed.mjs](../../../../verification/portability-installed.mjs)

<a id="politruk"></a>

## 폴리트루크

후보 생산과 다른 제공자를 우선 배정해 Codex가 작업하면 Claude, Claude가 작업하면 Codex를 호출하며, 서비스·인증·할당량·타임아웃 장애에서만 대체 제공자로 전환하고 잘못된 답변이나 반려만으로는 전환하지 않는다. 폴리트루크는 매 심사마다 새 세션에 후보 증거와 행·이미지 좌표를 보낸다. 심사 결과로 PASS 또는 MISSING_REQ·SCOPE_SHRINK·REGRESSION·CHEAT·OVERREACH·VISUAL_DRIFT 분류를 발급하고 한 줄 근거를 보고서에 바인딩하며, 통과 후보는 원장에 서명된 뒤 공통 제어 경로의 정산으로 넘어간다. 문서와 코드의 불일치, 요구 누락, 기만과 월권은 반려하며, 두 모델이 같은 요구를 동일하게 오독하는 한계는 원문 고정과 독립 검측으로 보완한다.

- 이론 · [0001](../../../../docs/이론적-근거.md#m0001) · [0002](../../../../docs/이론적-근거.md#m0002) · [0004](../../../../docs/이론적-근거.md#m0004)
- 코드 · [politruk.mjs](politruk/politruk.mjs) · [visual-evidence.mjs](politruk/visual-evidence.mjs)
- 계약과 계획 · [실행 계약](../../pipeline.md#폴리트루크-실행) · [구현 계획](../../../../notes-research/module-plans/POLITRUK.md)
- 검증 · [model-trial.mjs](../../../../verification/model-trial.mjs) · [pipeline.mjs](../../../../verification/pipeline.mjs)

<a id="razbor"></a>

## 라즈보르

라즈보르는 새 임시 폴더에서 봉인한 종료 사건과 실패 후보 자료를 CLI의 새 세션에 보내고, 도구 호출이 기록된 응답을 거부한다. 단순 종료는 생략할 수 있으며 JSON, 문서 섹션, 소스 선언, 검측 규칙을 검사한다. 유효한 ECN은 대기 목록에 저장되어 사용자의 Ed25519 서명 비준을 기다리며, 비준되면 소유 저장소의 전용 브랜치와 작업 트리에만 패치를 준비하고 제품 브랜치에는 자동 반영하지 않는다. 한 항목이라도 무효이면 전체 변경안을 폐기하고 모델이 생성한 셸 명령은 실행하지 않으며, 기준 커밋이 이동하면 STALE로 기록한다.

- 이론 · [0007](../../../../docs/이론적-근거.md#m0007) · [0008](../../../../docs/이론적-근거.md#m0008)
- 코드 · [razbor.mjs](razbor/razbor.mjs) · [razbor-evidence.mjs](razbor/razbor-evidence.mjs) · [ecn.mjs](razbor/ecn.mjs) · [razbor-store.mjs](razbor/razbor-store.mjs)
- 계약과 계획 · [실행 계약](../../pipeline.md#라즈보르-사후-감사와-gost-v2) · [구현 계획](../../../../notes-research/module-plans/RAZBOR.md)
- 검증 · [razbor-0.6.0.md](../../../../verification/razbor-0.6.0.md) · [razbor-installed.mjs](../../../../verification/razbor-installed.mjs) · [설치 감사 실행 결과](../../../../verification/razbor-native-results.json) · [razbor-ratification.test.mjs](../../../../verification/razbor-ratification.test.mjs)

<a id="control"></a>

## 제어기 · 재시도와 정산

공통 제어 계층은 단계 호출, 재시도·폐기 분기, 정지 증명 검사, 정산과 병합을 총괄하며 ADR-002 종료권을 코드로 집행한다. 수렴 가능한 DELTA 오차에는 최초 제작 후 최대 3회까지 직전 코드와 오차 한 줄을 새 작업자에게 넘겨 국소보정하고, 기만·월권·변조는 즉시 폐기해 3회 누적 시 차단한다. 완료 전 중단(FAULT)은 예산 소진, 항명 확인, 물리 장애의 halt_proof를 검증한 뒤에만 격리하며, 두 서명과 병합 직전 재검측이 일치할 때만 정산 커밋을 반영한다.

[0005](../../../../docs/이론적-근거.md#m0005) · [ADR-002](../../../../docs/이론적-근거.md#m0010) · [0011](../../../../docs/이론적-근거.md#m0011) · [execute.mjs](control/execute.mjs) · [fallback.mjs](control/fallback.mjs) · [halt.mjs](control/halt.mjs) · [정산 계약](../../pipeline.md#반려와-정산) · [fallback-trial.mjs](../../../../verification/fallback-trial.mjs)

<a id="host"></a>

## 호스트 정책과 GOST

ADR-001에 따라 코어는 실행 순서·격리·무결성·판정을 소유하고, 호스트는 루트의 GOST 정책 계약과 lubyanka.json으로 빌드·검증 명령, 금지 패턴, 보호·숨김 경로, 제품 문서를 제공한다. 검증 어댑터는 런타임 설정 `image` 값 `native`의 파일·네트워크 제한 환경에서 임시 후보 사본을 검사한다. 검증 어댑터를 명시하면 후보 파일을 읽기 전용으로 연다. 소스 분석 어댑터는 언어별 import·인터페이스·패치 구문을 연결한다. 호스트와 코어는 설정·격리·검증·증거 포트의 계약에만 의존하므로 특정 언어나 프레임워크에 종속되지 않는다.

[ADR-001](../../../../docs/이론적-근거.md#m0009) · [ports.mjs](shared/ports.mjs) · [ssot.mjs](shared/ssot.mjs) · [adapters](../../adapters) · [설정과 포트](../../pipeline.md#호스트-정책-포트) · [portability-installed.mjs](../../../../verification/portability-installed.mjs)

<a id="cli"></a>

## CLI와 로컬 세션

lubyanka CLI는 프로젝트 도입(adopt), Git 훅 설치, 원장 준비·배차(gosplan), 종단 실행(execute), 개별 단계 실행(worker, voenpred, politruk, retry, settle), 사후 감사(razbor)를 로컬 작업 사본에서 처리한다. 0.12.0에서 원격 SSH 실행기와 수신기를 제거해 설치 바이너리는 lubyanka와 lubyanka-oracle 두 개만 남았다. lubyanka-oracle은 정답지와 자아비판문 스캐폴드를 생성·점검하고 종료 시 문서 변경과 검토 기록을 확인하며, 관리형 검증 역할과 별도로 evaluateOracle이 관측값을 기대값에 비교한다. 로컬 세션 등록과 종료 훅에서는 관리형 verify와 finish를 계속 수행하고, 중간 메시지 없이 확인된 결과만 전달할 때 session-run을 사용한다.

세션 장치는 제품 중립 핵심과 제품별 어댑터로 나뉜다. 핵심은 `src/core/session/`에 있다. `port.mjs`는 제품 중립 사건과 결정 모델, `records.mjs`는 세션 상태 파일, `workflow.mjs`는 지시 진행과 종료 판단, `device.mjs`는 훅 판단, `mcp.mjs`는 `workflow`·`inspect` 도구를 맡는다. 핵심은 제품 이름을 쓰지 않고 도구 이름 목록도 두지 않는다. 제품별 어댑터는 `adapters/<제품>/`에 있다. 지금은 Codex 어댑터(`adapters/codex/session.json`, `session.mjs`)가 있다. `session.json`은 그 어댑터가 받는 사건과 낼 수 있는 결정을 선언한다. 어댑터는 그 제품의 사건 이름, 입력 필드, 등록 파일, 출력 모양을 맡는다. `adapters/session-kit.mjs`는 어댑터가 함께 쓰는 도우미다. 제품을 더할 때는 어댑터를 더하고 핵심은 고치지 않는다. 핵심이 제품 이름을 쓰거나 어댑터를 불러오면 `verification/architecture-boundary.mjs`가 거부한다. `session.mjs`, `session-install.mjs`, `session-run.mjs`는 옛 진입점으로 남아 Codex 어댑터를 부른다. 0.14.7이 만든 등록은 그대로 동작한다. 훅 한 번에 프로세스가 하나 더 떠서 약 50~70ms 늘어난다.

[CLI](../../README.md) · [engine.mjs](../../engine.mjs) · [oracle.mjs](../../oracle.mjs) · [session-install.mjs](../../session-install.mjs) · [session-run.mjs](../../session-run.mjs) · [세션 등록](../../managed.md#codex-세션에서-개발-지시-받기) · [session-installed.mjs](../../../../verification/session-installed.mjs)

## 검증 범위

공개 릴리스 검증은 저장소 릴리스에 올린 고정 판본을 설치해 확인하며, 소스 후보 검증은 새 변경을 담은 로컬 패키지 tarball을 빈 경로에 설치해 종단 실행·변조·실모델·네 호스트 이식성을 점검한다. 이러한 저장소 시험은 합성 호스트와 시험용 입력으로 패키지 계약을 확인하는 절차이며, 실제 호스트 제품의 전체 기능 검증과 인수는 각 호스트가 소유한 검증기로 별도 수행한다.

[릴리스 검증과 재현 명령](../../../../verification/README.md) · [릴리스](https://github.com/gelb2/ProjectLubyanka/releases)

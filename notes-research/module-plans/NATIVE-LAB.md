# Docker 제거와 후보 스냅숏 준비

## 자아비판이 바꾼 설계 선택과 반증 조건

`LUBYANKA-SELF-CRITIQUE.md`는 64 MiB 초과 저장소를 `spawnSync` 버퍼로 읽다 `ENOBUFS`로 실패한 결함, 로컬 승인 절차에 원격 구성을 덧붙인 오류, 코어에 호스트 전용 분기를 섞은 문제를 기록했다. 이 지적에 따라 후보 스냅숏은 파일 서술자로 전달하고, 실행 백엔드 경계는 코어 포트 뒤에 두어 `verification/architecture-boundary.test.mjs`를 위반하지 않게 유지한다. 대용량(65 MiB 이상) 아카이브 마지막 바이트가 어긋나거나 `npm test`가 22건 미만으로 떨어지거나 경계 시험이 위반을 보고하면 첫 단계 구현을 폐기하고 다시 계획한다. 실행하지 않은 검증은 완료로 보고하지 않는다.

## 추가 승인 없이 지금 구현할 코드와 시험 경계

Linux와 macOS에서 기존과 동등한 보장을 확인할 수 있는 최소 변경을 첫 단계에 둔다. `packages/lubyanka/src/core/shared/lab.mjs`에서 Docker 호출과 무관한 후보 준비와 실행 계약을 분리하되, 기존 `runLab`의 Docker 격리 기본 경로와 `razbor-sandbox.mjs`, `razbor-provider.Dockerfile`은 사용자 결정 전까지 제거하거나 약화하지 않는다.

- 문서 정본과 보강 지침 정비: 이 계획문과 보강 지침을 정본 위계에 맞게 기록해 구현 범위와 보류 경계를 먼저 고정한다.
- 후보 스냅숏 준비 분리: `git ls-tree`의 서브모듈(`160000`) 거부, `GIT_*` 환경과 `export-ignore`·`export-subst`를 차단한 `git archive` 파일 서술자 전개, `reportInput` 20 MiB 상한과 파일 서술자 표준입력 전달, `LUBYANKA_PLAN_JSON` 주입, `args` 검증, 임시 작업·`HOME` 디렉터리 생성과 종료 시 정리를 공통 모듈로 추출한다.
- 공통 제어 계약 유지: 실행 전 `checkCancellation()` 검사, 벽시계 `timeout`과 `SIGKILL`, `maxBuffer` 2 MiB 제한을 실행기 공통 인터페이스로 보존한다.
- 실제 시험과 독립 리뷰: 스냅숏·서브모듈·20 MiB 입력·65 MiB 이상 대용량 아카이브·취소 회귀 시험을 추가하고 `npm test`(22건 이상 통과, 실패 0건)와 `verification/architecture-boundary.test.mjs`를 통과시킨다. 코드 변경분은 Claude와 Gemini의 새 세션에서 각각 독립 검토한다.

## 정답지 항목의 보존과 기록 방식

`lubyanka-oracle.json`의 기존 요구와 기준선은 삭제하거나 임의로 낮추지 않는다. `PRODUCER-RAW`(원고 12건 SHA-256 일치)와 `PRODUCER-UNIT`(`npm test` 22건 이상, 실패 0건)은 그대로 집행한다.

Docker와 컨테이너 정리를 명시한 `REPORT-01`, `ORACLE-01`, `ADR-002-HALT`와 비가시·읽기 전용 경로를 요구하는 `AMENDMENT-V11-EXECUTION`은 원문과 증거 기준을 보존한다. 첫 단계의 스냅숏·실행기 경계 검증은 별도 요구 항목으로 기록하고, macOS에서 커널 강제가 불가능한 격리 조건은 `unresolved`에 명시해 사용자 결정 전까지 합격 판정을 보류한다.

## 도커 제거와 기존 자원 제한 수치의 성격

정본 0008/0009 원고(보강 v1.1·ADR-001)와 사용자 지시에는 CPU 2개·512MiB·128 PID 요구가 없다. 기존 Docker 실행 옵션일 뿐이므로 설립 공리로 간주해 불필요한 결정을 떠넘기지 않는다. 다만 보장 축소는 숨기지 않는다. CPU·메모리·PID 상한 누락은 읽기/쓰기·네트워크 차단을 깨지 않지만 호스트 자원 고갈 방어를 약화한다. 반면 자손 정리가 빠지면 세션 이탈 프로세스가 남아 시간·프로세스 차단 보안 자체가 무너지므로 두 영향을 분리한다.

## 패키지 정본에 반영할 실행 규칙

코어는 임의 호스트 직접 실행을 막고 OS 격리 어댑터가 없으면 즉시 실패한다. macOS와 Linux 모두 읽기/쓰기·네트워크·프로세스·시간/턴 차단을 유지하며, 호스트 커널이 제공하지 않는 자원·PID 격리 미보장 사실은 실행 증거(Evidence)에 명시한다.

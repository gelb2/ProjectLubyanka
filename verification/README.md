# 릴리스 검증

[트러블슈팅 · 실행 환경 변경 경위](../docs/troubleshooting/README.md) · [English](../docs/troubleshooting/README.en.md)

[초기 Docker 제거 후보 d3e2bf1의 의존성 점검](dependency-audit-2026-12-04.md)

[0.13.0 개발 후보의 자동 보정 시험 결과](continuation-producer.md)


[모듈별 시험과 재현 경로](../packages/lubyanka/src/core/README.md) · [Verification by module](../packages/lubyanka/src/core/README.en.md#verification-scope)

모듈 이동, OpenSSH 도입·제거 이력, 문서와 코드의 동시 검증 결과는 [설치 후보 점검](module-layout-and-documents.md)에 있다.

원고 0009의 코드·스크립트별 구현 순서, 0.8.0 기준선과 0.8.1 후보의 반증 결과는 [ADR-001 구현 계획](../notes-research/module-plans/ADR-001.md)에 있다.

0.7.0의 보강 설치 시험은 예심·격리·실행 한도·항명, 공개 선언 인계와 부분 격리를 검사한다. 독립 후속 작업이 실제로 완료돼도 격리 건이 남으면 기능·병합 검증을 거부한다. 기본 실모델 조합은 Codex 작업자와 새 Claude 감찰관이다. 설치 CLI와 로컬 이미지 뒤에 `codex-outage`를 지정해 Codex 서비스 장애와 별도 Claude 프로세스의 대체 경로를 시험한다. [설치 시험](release.mjs) · [부분 격리 시험](partial-installed.mjs) · [실모델 시험](live-caption.mjs)

라즈보르 다섯 단계의 설치 후보, 발동·비준·반복 승격·복구 결과와 재현 명령은 [0.6.0 검증 기록](razbor-0.6.0.md)에 둔다.


0.5.3은 시나리오 원장이 등록된 프로젝트에서 파일 옵션 누락 후 같은 작업으로 기능·병합 검증을 재시도한다. 누락 전후 작업 상태의 바이트와 동일 후보의 판정·종료 기록을 대조한다. [설치본 종단 시험](live-caption.mjs)

기존 Git 참조 훅에 여러 참조의 원문을 전달한다. 원문을 전부 읽고 성공, 읽지 않고 성공, 읽지 않고 거부하는 경우의 출력과 종료 코드를 확인한다. [설치 후보 시험](release.mjs)

공식 설치본과 사용 앱 작업 절차를 함께 검사한 0.5.1 결과는 [사용 앱 소비자 진단](consumer-case-0.5.1.md)에 기록했다.

0.5.2의 실모델 시험은 사용 앱과 같은 기능 브랜치와 통합 main을 사용한다. 계획 미승인 배차 거부, 후보별 단일 판정, 기존 훅의 거부 후 깨끗한 재시도, 같은 원장의 기능·병합 완료 보고를 검사한다. [실행 시험](live-caption.mjs)

## 재현 명령

```sh
npm --prefix packages/lubyanka test --offline
node verification/standalone.mjs
node verification/release.mjs
```

풀 리퀘스트 필수 검사는 문서 링크, 브랜치 경로, 아키텍처 경계, 단위 시험이다. `standalone.mjs`와 `release.mjs`(설치 시험 33개 묶음), 실모델 시험 30개는 필수 검사와 공개 관문에 들어 있지 않다. `verification/release-suites.test.mjs`가 묶음 목록에 필요한 세션 모드(`device-compat`, `unchanged-questions`, `unchanged-rescouted`)가 있는지 확인한다. `release-suites.test.mjs`는 풀 리퀘스트 필수 검사(`branch-route.yml`)와 `release.mjs`의 시작에서 돈다. 묶음 하나의 시간 한도는 150분이다. `bash verification/full-suite.sh`가 전부 실행하고 `--installed`는 모델이 필요 없는 구간만 실행한다. `release.mjs`의 `LUBYANKA_RELEASE_PART`와 `LUBYANKA_SUITE_SHARD`는 설치 시험을 나눠 돌릴 때 쓴다. `release.mjs`는 `verification/runtime-seal-table.mjs`로 실행기 지문 표의 마지막 줄이 지금 패키지 파일과 같은지 확인한다. 공개된 버전의 지문은 이 표에 있어야 새 버전이 옛 버전에서 배차된 과업을 이어 간다. 공개된 코드와 대조하는 지문 표 시험은 v0.14.7과 v0.14.8 태그의 파일을 읽는다. 공개된 0.14.7 코드로 만든 상태를 이어받는 시험은 `git archive v0.14.7`로 그 코드를 꺼낸다. 저장소에 `v0.14.7` 태그가 없으면 건너뛰지 않고 실패한다. Git 저장소를 만드는 시험은 `snapshot.test.mjs`와 `session-guard.test.mjs`에 둔다. 두 파일은 `npm test`에서 돈다. `test:unit`에서는 돌지 않는다. 단위 시험(`npm run test:unit`)은 Git 없는 환경에서 돈다. 단위 시험에서 건너뛴 시험은 0이어야 한다. 사용 앱이 보고한 사례는 [피드백 회귀 시험](feedback-retest.mjs)이 합성 저장소에서 다시 실행한다. [접수와 판정 순서](../governance/PROJECT-CHARTER.md#사용-앱-피드백의-접수와-판정)

`packages/lubyanka/refusals.test.mjs`는 패키지 소스의 오류 생성(`Error`, `TypeError`, `globalThis.Error`, 별칭, 리터럴 throw 등)을 파일별로 세어 `refusals.pending.json`과 견준다. 거부 생성자 `refusal()` 밖의 새 오류 생성을 더하면 실패한다. 파일별 수와 대기 목록 전체의 합은 줄기만 한다. 대기 목록 전체의 합은 746을 넘지 못한다. `LUBYANKA_REFUSALS_UPDATE=1 node --test refusals.test.mjs`는 줄어든 수와 `refusals.snapshot.json`(거부 코드, 종류, 머리말)을 다시 쓴다. 수가 늘면 거부한다.

`verification/refusals-ceiling.mjs`는 풀 리퀘스트 필수 검사(`branch-route.yml`)에서 `refusals.pending.json`을 `origin/develop`의 같은 파일과 견준다. 어느 파일의 수가 `develop`보다 크면 실패한다. 전체 합이 `develop`보다 커도 실패한다. `develop`에 그 파일이 없으면 통과한다. 파일 경로는 실제 경로로 풀어 비교한다.

`compat-corpus.test.mjs`는 공개된 버전이 남긴 기록을 새 버전이 읽는지 확인한다. `verification/compat-corpus`의 자료는 0.14.0부터 0.14.7까지의 공개 태그와 앞선 버전인 0.13.1, 0.13.8, 0.13.10의 공개 꾸러미를 돌려 얻은 기록이다. 자료는 `node verification/compat-corpus.mjs`(버전 하나는 `--version 0.14.3`)로 다시 만든다. 이 시험은 풀 리퀘스트 필수 검사(`branch-route.yml`)와 필수가 아닌 우분투 검사(`linux-checks.yml`)에서 돈다. 새 버전을 공개하면 그 버전의 자료를 더해야 한다. 공개된 0.14.8의 기록은 아직 자료에 없다.

`release.mjs`는 피드백 회귀 시험을 아홉 묶음(`feedback`, `owed`, `owed-ended`, `amendments`, `intake`, `carry`, `bypass`, `causes`, `audit`)으로 실행한다. 설치한 CLI 경로를 지정하면 각 묶음을 따로 실행한다. 마지막 인자를 생략하면 아홉 묶음을 모두 실행한다. `carry` 묶음은 지침 변경을 승인한 뒤 통합 브랜치에 무관한 수정 커밋이 들어오고 작업 브랜치를 다시 만든 착수에서 정찰이 다시 불리지 않고 예심이 승인 상태로 돌아오는 것을 단정한다. 파일을 추가하는 커밋, 읽기 범위의 파일 변경, 정책이나 설정 변경, 지시 폴더 입력 변경, 취소된 과업에서는 정찰이 다시 불리고 예심이 승인을 기다리는 것을 단정한다.

`bypass` 묶음은 작업 브랜치가 통합 끝이나 정산된 커밋 위에서만 착수되는지 본다. 단계별 설정 대조를 본다. 바닥 아래 원장과 손상된 원장의 거부가 말하는 길로 새 원장이 열리는지 본다. 병합 훅의 밑 확인을 본다. 0.14.7이 시작한 과업을 경고와 함께 이어 가는지도 본다. `causes` 묶음은 워커의 빈 답이 다른 제공자의 둘째 의견으로 가는지 본다. 그 원문을 남기는지 본다. 두 제공자가 모두 바꾸지 않았을 때만 시도 한 번을 쓰는지 본다. 한도 응답 뒤의 전환도 본다. `audit` 묶음은 감찰 입력 한도를 넘는 변경이 나뉘어 감찰되는지 본다. 모든 조각이 통과할 때만 통과하는지도 본다. 설치본 세션 시험에는 `worktree` 모드가 더해졌다. 훅 설치 전과 뒤에 만든 작업 트리에서 훅이 걸리는지 본다.

```sh
node verification/feedback-retest.mjs <설치-CLI> feedback
node verification/feedback-retest.mjs <설치-CLI> owed
node verification/feedback-retest.mjs <설치-CLI> owed-ended
node verification/feedback-retest.mjs <설치-CLI> amendments
node verification/feedback-retest.mjs <설치-CLI> intake
node verification/feedback-retest.mjs <설치-CLI> carry
node verification/feedback-retest.mjs <설치-CLI> bypass
node verification/feedback-retest.mjs <설치-CLI> causes
node verification/feedback-retest.mjs <설치-CLI> audit
```

`release.mjs`는 별도 이미지 없이 `native` 런타임(`image` 값 `native`)으로 호스트가 등록한 검증 명령을 실행한다. npm 후보를 패킹해 빈 임시 폴더에 오프라인으로 설치한 뒤, Git 후보 스냅샷에서 파일·네트워크 범위를 제한해 실행하고 임시 디렉터리를 폐기한다. 시험 Git 저장소와 시험 지침·정답지·계정 상태로 동작을 재현한다.

## 후보 0.1.0의 판정

Node 20.15.0·22.19.0의 단위·회귀 시험 18개와 설치본의 Docker·Git 종단 시험을 실행한다.

| 범위 | 관측과 판정 |
| --- | --- |
| npm 구성 | 오프라인으로 패킹·설치한 `lubyanka`와 `lubyanka-oracle`을 실행했다. `evaluateOracle`을 모듈로 가져올 수 있다. 포함 파일 13개를 대조했다. |
| 기존 프로젝트 도입 | 방법론이 없던 `develop` 저장소와 빈 `dev` 저장소를 검증했다. 기존 AGENTS 지시와 Git 훅을 보존했다. 두 번 도입해도 같은 지침을 반복 추가하지 않는다. 빈 정답지에는 기대값을 만들어 넣지 않는다. |
| 착수와 독립 계획 심사 | 공통·경로별 자아비판문 전문, 정본, 정답지를 전달했다. 잘못된 사용자 원문과 계획 누락을 거절했다. 같은 원문을 인용하고도 실제 결정을 설명하지 못한 계획은 기준 커밋의 독립 검토에서 실패했다. 계획 시험 통과 전에 본 작업 허용을 받지 못했다. |
| 정답지와 Docker | 정확값·범위·불변식·관계를 실제 관측과 대조했다. 잘못된 값·누락·다른 단계 ID·미확정 요구를 통과시키지 않았다. 배포용 `export-ignore`가 붙은 검토기와 시험 코드를 시험 트리에 포함했다. Docker 시험에서 호스트 전용 합성 파일을 읽지 못했고 외부 네트워크 인터페이스가 없었다. 기능 후보의 실제 동시 요청·저장·정책 차단을 확인했다. |
| 기능 커밋과 병합 | 시험 기록 누락, `--no-verify`로 pre-commit 생략, 스테이징 내용·정본·시험 기록 변경, 보호 브랜치 삭제, 시험하지 않은 ref 갱신과 fast-forward 병합을 차단했다. 훅 연결을 제거한 복제본에서도 관리형 검증을 거절했다. 시험에 통과한 후보의 커밋·병합이 성공했고 병합 트리가 시험 결과와 일치했다. [Git 참조 트랜잭션 훅](https://git-scm.com/docs/githooks#_reference_transaction) |
| 완료·실패·질문 보고 | 도입한 프로젝트에서 이전 CLI의 문서 검토만으로 종료하는 경로를 막았다. 보고에는 현재 사용자 지시와 실제 시험 기록이 필요하다. 시험 실패 뒤 재독을 거친 실패 보고, 계획 시험을 실행한 단순 질문 보고를 검증했다. |
| 실제 AI 호스트·원격 배포 | 로컬 CLI의 전문 전달, `permit` 응답과 Git 훅을 확인했다. 실사용 AI의 도구·채팅에 연결한 차단과 원격 보호 브랜치는 미검증이다. `private: true`가 걸린 내부 릴리스 후보다. [npm 게시 보호](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#private) |

## 공개 릴리스 0.1.1의 판정

- 배포 파일 13개의 목록, 로컬 설치, 두 명령의 동작, `evaluateOracle` import 및 기존 단위 시험 18건을 확인했다. 압축 파일 SHA-256은 `245dfd4880848cea256a394332ac6ab505018881518c1a2c87c8a0c70f8844ed`다.
- 65 MiB 파일이 든 Git 트리의 마지막 바이트를 Docker 안에서 확인했다. 별도 사용 앱 로컬 복제본에서는 83,947,520바이트 아카이브를 만들던 기준 커밋에 패키지를 도입해 계획·기능·병합·종료와 계획·번들 버전 불일치·시험 생략 거부를 확인했다. 실물 기기와 사용 앱 담당 세션의 자동 실행은 그 프로젝트의 적용 시험으로 확인한다.
- npm 공개 레지스트리의 `latest`가 0.1.1을 가리킨다. 빈 npm 사용자·전역 설정으로 설치해 `lubyanka`, `lubyanka-oracle`, `evaluateOracle`을 실행했다. 레지스트리가 반환한 압축 파일과 검증한 배포 후보의 바이트가 일치했다. [npm 0.1.1](https://www.npmjs.com/package/lubyanka-oracle-scaffold/v/0.1.1)

## 이관 기준에서 확인한 결함

초기 이관 커밋 `520d1e8`에서는 기능 시험 없이 커밋과 `dev` 병합이 성공했다. `finish`는 정답지가 미판정이고 샤라시카 실행 기록이 없어도 문서 검토를 성공으로 출력했고, 실행용 API와 `verify`가 없었다. 위 판정은 새 CLI를 도입한 경로에서 같은 상황을 다시 시험한 결과다.

도입 전 문서 스캐폴드의 출력과 관리형 종료 보고는 서로 다른 계약이다. [관리 CLI 적용 절차](../packages/lubyanka/managed.md) · [프로젝트 정답지](../lubyanka-oracle.json)

## 0.2.0 종료 검증 후보

- Node 22.19.0에서 단위·회귀 시험 18건, 14개 배포 파일의 오프라인 설치, Docker·Git 종단 시험을 실행했다. Docker 이미지 ID는 `sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb`다.
- 필수 동선 누락, 과장 문장, 이전이나 바뀐 증거, 복구 작업 누락, 동일 요청을 새로 열어 이전 실패를 지우는 시도, 고친 시험 소스와 훅을 각각 거부했다. 실제 원본을 독립 검토한 수동 관측을 받아들였고, 줄 지문만 든 수동 관측은 거부했다.
- 사용 앱 캡션의 원래 실패 로그와 WebKit 시간 초과가 남은 재실행 로그를 거부했다. 느린 이미지 시험이 기다리는 탐색 이벤트를 `load`에서 `commit`으로 바꿔 로컬에서 재실행한 Chrome·WebKit 8조건 로그는 승인했다. [사건과 회귀 판정](consumer-case-report-audit.md)

이 검증은 로컬 패키지와 설치본 범위다. 프로젝트별 실제 전달 경로와 채팅 호스트 연동은 따로 시험한다.

## 0.3.0 시나리오 검증과 문서 검산

- 단위·회귀 시험 20개와 오프라인 배포 파일 16개를 검증했다. Docker·Git 설치본 종단 시험도 실행했다. 시나리오 누락·중복·이전 후보·다른 환경·실제 조작 누락·한도 초과를 비교했다. 문서 검산에서 바뀐 기대값·기술 원인 누락·합격값과 같은 반례를 기각했다.
- 적용 프로젝트의 실제 통합 브랜치에서 설치한 패키지로 요구 6개와 자아비판 사례 1개를 검산했다. 같은 프로젝트의 임시 작업 사본에서 격리 기대 문장을 잘못 바꾼 경우와 기술 원인을 지운 경우를 각각 기각했다. 실제 프로젝트 전체의 기능·기기·성능 판정은 그 프로젝트의 시나리오 원장에 따른다.

## 0.3.1 보고 초안 재검증

오프라인 설치본에서 한 문구는 줄바꿈을 넣은 전체 초안으로, 다른 문구는 종료 기록의 코드 검토 문장으로 제출했다. 둘 다 차단하고 통과 기록을 폐기했다. 동일 요청의 새 착수는 거부됐다. 전문 재독 뒤 이유·기술 원인을 기록하고 다시 시험한 결론은 승인됐다.

## 0.5.0 방법론 검증

`node verification/release.mjs`는 현재 후보를 패킹·설치한 뒤 고스플란의 한글 원문 보존, 동시 배차, 샤라시카 격리, 보옌프레드 반례, 잘못된 감찰, 국소 수정과 세 번 폐기, 생산자의 독립 검토와 보고를 실행한다. 설치본의 `npm test`에서도 실제 단위 시험이 실행된다. 생산자 실행 정답의 범위는 기존 정답지 파일의 `executionProfiles.producer`다. 설립·이관·출시 이력은 같은 파일에 보존한다.

소형 합성 프로젝트에서 덧셈 수정본과 고장난 기준을 실제 Codex·Claude로 대조했다. 세 숫자 사례에서 수정본은 PASS, 기준은 REJECT였다. 한쪽 실행 파일을 숨긴 두 방향 모두 남은 제공자가 해당 역할을 수행했다. 의미 감찰의 고정 예제 일곱 건에서 요구 누락·저장 생략·공개 API 파손·하드코딩·범위 밖 변경을 반려했고, 정상·이름 차이를 승인했다. 저장 생략과 범위 밖 변경의 원인 코드는 각각 MISSING_REQ와 REGRESSION이었다. 파란 기준과 빨간 후보 캡처는 VISUAL_DRIFT로 반려했다. 이 결과는 해당 입력에서 관측한 판정이다.

`node verification/model-trial.mjs <missing|shrink|regression|cheat|overreach|valid|naming>`는 합성 코드 하나를 실제 감찰관에 보낸다. `node verification/live-caption.mjs <설치 CLI> native`는 메모리 저장 오답, 프로세스 재시작 후 한글 복원, 표시, 고위험 승인과 병합을 실행한다. main 공개 직전에는 같은 tarball의 CLI로 이 경로를 다시 실행한다. [입출력 계약](../packages/lubyanka/pipeline.md)

## main 후보 설치 검증과 릴리스 공개

피처는 develop에서 분기하고 develop에 병합한다. main에는 develop을 두 번째 부모로 하는 병합 커밋을 만든다. 각 개발 복제본에서 `bash verification/install-branch-guard.sh`로 로컬 참조 검사를 연결한다. [로컬과 origin의 커밋 일치](#로컬과-origin의-커밋-일치) 공개 저장소는 관리자에게도 대상별 출처와 패키지 검사를 요구한다. 피처를 main으로 제출한 시험에서는 출처 검사가 실패하고 병합이 차단됐다. [정상 develop 병합](https://github.com/gelb2/ProjectLubyanka/pull/1) · [main 직접 승격 반례](https://github.com/gelb2/ProjectLubyanka/pull/2)

main을 원격에 반영한 다음 깨끗한 main에서 다음 명령을 실행한다. 인수 없이 실행하면 공개 직전까지 검증한다.

```sh
bash verification/main-release.sh --publish
```

명령은 원격 main·develop 및 병합 트리를 대조하고 커밋에서 tarball을 한 번 만든다. 빈 프로젝트에 설치해 외부 데몬 없는 실행과 실행 예약 시험을 돌리고 해시를 다시 대조한 뒤 게시 워크플로를 건다. 워크플로는 같은 파일을 이 저장소의 릴리스 `v<버전>`에 올린다. 사용 앱은 그 tarball 주소를 의존성으로 지정하고 잠금 파일을 커밋한 뒤 `npm ci`로 다시 설치한다. [릴리스 자산](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) · [설립·적용 진단](diagnosis-2026-11-28.md)

사용 앱에서 설치를 마친 뒤 패키지 저장소의 `node verification/endpoint-install.mjs <앱 설치 루트>`를 실행한다. 명세·잠금 파일·실제 CLI 경로와 전체 설치 파일을 공식 릴리스의 tarball에 대조한다.

### 게시 권한

유지관리자가 위 명령을 실행하면 설치 검사를 마친 뒤 같은 main 커밋에 `release/installed-candidate` 상태와 tarball SHA-512를 등록한다. GitHub의 `release-publish.yml`은 같은 커밋에서 다시 패킹하고, 유지관리자 계정이 남긴 최신 성공 상태와 바이트가 일치할 때만 릴리스를 만든다. 릴리스는 워크플로 작업의 `GITHUB_TOKEN`으로 만든다. 유지관리자는 레지스트리나 다른 서비스에 로그인하지 않는다. 릴리스를 만든 뒤에는 공개 주소에서 인증 없이 tarball을 받아 해시를 대조하고, 빈 프로젝트에 그 주소로 설치해 파일과 공개 API를 확인한다. 이미 있는 판으로 다시 실행하면 그 릴리스가 주는 파일을 검증한다. 실행 전제는 유지관리자의 GitHub CLI 로그인과 로컬 실모델·`native` 런타임 시험 환경이다. [워크플로의 GITHUB_TOKEN](https://docs.github.com/en/actions/security-for-github-actions/security-guides/automatic-token-authentication) · [GitHub 커밋 상태](https://docs.github.com/en/rest/commits/statuses)

0.13.10까지는 공식 npm 레지스트리에 게시했다. npm 계정의 쓰기 작업은 패스키 인증을 요구하고 터미널에서는 그 인증을 할 수 없어 구판 표시 같은 작업이 막혔다. 2026-12-05 개발자 결정으로 릴리스로 옮겼다. 레지스트리에 올렸던 tarball 28개는 [보관 릴리스](https://github.com/gelb2/ProjectLubyanka/releases/tag/npm-archive)에 같은 바이트로 있다. 이전 판과의 호환 시험은 거기서 받는다.

### 받아야 하는 판과 구판의 사용 중단 표시

새 판이 다음 가운데 하나에 해당하면 사용 프로젝트가 받아야 하는 판이다. 구판에서 재현된 결함을 고쳤다. 훅이나 보호 규칙의 구멍을 막았다. 훅·설정·잠금 파일의 형식을 바꿨다. 이때 유지관리자는 이유를 붙여 공개한다.

```sh
bash verification/main-release.sh --publish --supersede "<고친 문제 요지>."
```

게시 워크플로가 이전 릴리스마다 설명의 맨 위에 "이 판은 사용 중단 대상입니다"와 이유, 새 판의 주소를 적는다. 문구에는 사용 프로젝트의 이름, 로컬 경로, 세션 이름을 넣지 않는다. 이유는 피드백 수신 창구가 재시험 결과로 정해 보낸다. 설치할 때 경고가 뜨지는 않으므로 사용 프로젝트에는 수신 창구가 따로 알린다. [피드백의 접수와 판정](../governance/PROJECT-CHARTER.md#사용-앱-피드백의-접수와-판정)

## 로컬과 origin의 커밋 일치

`bash verification/install-branch-guard.sh`가 연결하는 훅은 다음 경우를 막거나 처리한다. 기존 훅은 먼저 실행한다.

| 훅 | 동작 |
| --- | --- |
| reference-transaction | 로컬 main·develop은 `origin`의 같은 커밋으로만 갱신한다. 로컬 커밋·병합·삭제를 거부한다. |
| pre-commit | `origin`을 조회한다. 로컬 main·develop이 origin과 다르거나, 현재 브랜치에 올리지 않은 커밋이 있거나 origin보다 뒤처졌으면 커밋을 거부한다. 조회에 실패해도 거부한다. |
| post-commit, post-merge | 현재 브랜치를 `origin`에 올린다. 실패하면 다음 커밋을 pre-commit이 거부한다. |
| reference-transaction (조회 후) | origin의 main·develop이 움직이면 `sync-local.sh --local`을 실행한다. 출력은 훅 폴더의 `sync-local.log`에 남는다. |

`bash verification/sync-local.sh`는 origin을 조회해 로컬 main·develop을 빨리 감고, 병합이 끝난 브랜치의 워크트리와 브랜치를 삭제한다. 병합 완료는 브랜치 끝 커밋이 origin/develop에 포함되고 develop·main의 첫 부모 이력에는 없을 때, 또는 모든 패치가 이미 origin/develop에 있을 때로 판정한다. 변경이나 미추적 파일이 남은 워크트리, 잠긴 워크트리, 주 작업 폴더는 보존한다.

`git -c core.hooksPath=...`로 훅을 끄고 만든 로컬 커밋은 origin에 닿지 못한다. GitHub의 main·develop 보호가 풀 리퀘스트와 `Route to …`·`Package for …` 검사를 관리자에게도 요구하고 강제 푸시와 삭제를 막는다(2026-12-04 `gh api repos/gelb2/ProjectLubyanka/branches/<이름>/protection` 조회). 그렇게 생긴 로컬 차이는 다음 커밋의 pre-commit과 `sync-local.sh`가 보고한다. [합성 저장소 시험](branch-route-test.sh)

## 로컬에 생기는 산출물과 지워도 되는 것

이 저장소에는 빌드 산출물 폴더가 없다. 패키지는 의존성이 없고, 설치본 시험은 OS 임시 폴더에 묶음을 만들어 설치한다.

지워도 되는 것은 Git이 무시하는 다음 경로다. 모두 다시 만들 필요가 없거나 시험이 다시 만든다.

- `node_modules/`, `*.tgz`: 저장소 안에서 `npm install`이나 `npm pack`을 직접 실행했을 때 남는다.
- `__pycache__/`: Gemini 호출기를 실행하면 `.agents/skills/gemini-writing/scripts/` 아래에 생긴다.
- `.DS_Store`
- OS 임시 폴더의 `lubyanka-*` 폴더: 시험이 만드는 임시 저장소다. 시험이 정상 종료하면 스스로 지우고, 중단된 실행만 잔여물을 남긴다. 실행 중인 시험이 없을 때 지운다.

지우면 안 되는 것:

- `.claude/`: Git이 무시하지만 세션의 작업 사본(`.claude/worktrees/`)이 들어 있다. 커밋하지 않은 작업이 있을 수 있다.
- `.git/lubyanka-release-hooks/`, `.git/lubyanka-release/`, `.git/lubyanka-packages/`, `.git/npm-release/`: 이 저장소에 연결한 훅과 훅이 쓰는 기록이다. 호스트 저장소의 `.git/lubyanka/`와는 다른 폴더다.
- `notes-research/manuscripts/originals/`: 원고 원본이다.


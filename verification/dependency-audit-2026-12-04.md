# Docker 제거 후보의 의존성 점검

이 후보는 Docker 제거판의 출고 조건을 충족하지 않는다.

기준 일시는 2026-12-04(KST)이며, 대조 대상은 공식 npm `0.13.0` 실물 92개 파일(정적 검사 대상), 원격 `main` `52f2f3e`의 GitHub 소스 tarball(압축 묶음) 231개 파일, 작업 후보 `d3e2bf1` 238개 파일이다. 세 버전의 합집합 238개 파일을 바이트 단위로 비교한 결과는 [경로별 대조표](dependency-audit-files.tsv)에 정리했다. npm에서 받은 파일의 SHA-512는 공식 레지스트리 값과 일치했다. 공개본과 원격 main은 모두 기본 검증에서 Docker 이미지를 조회하고 실행한다(`src/core/shared/lab.mjs:86,112`). main의 패키지 버전 표기는 `0.13.1`이다.

원고 `0008:37`과 `0009:123-125`는 파일 접근을 물리적으로 제한하고 호스트의 정책을 포트로 연결하도록 요구한다. 이 두 원고에서 Docker나 Ubuntu를 모든 호스트에 요구할 근거는 찾지 못했다.

## 확인한 기록

macOS 환경에서 후보 패키지를 `npm pack`으로 묶어 빈 폴더에 오프라인 설치한 뒤 `runPacket(cwd, 'native', argv)`를 실행했다. `packages/lubyanka/adapters/macos/verify.mjs:27-47`은 실행할 때마다 `xcode-select`와 `clang`으로 C 도우미를 빌드하고 `sandbox-exec`(macOS 샌드박스 실행기)에 `deny process-fork`를 적용해 자식 프로세스 생성을 막는다. 이 때문에 단독 명령 `/bin/echo pass`는 종료 코드 `0`을 반환했으나, 연속 셸 명령 `/bin/sh -c '/bin/echo one && /bin/echo two'`는 `fork: Operation not permitted` 오류와 함께 `exit 128`로 실패했다. 정상값 `1`을 내는 `verifyCommands` `measurement`에서도 `rule finite`, `'lubyanka-measure: fork: Operation not permitted'`, `exit 128`로 자식 프로세스가 차단됐다. `src/core/shared/ports.mjs:39,110`은 문자열 명령과 수치 측정에 `/bin/sh`를 사용하고 `verification/producer-check.mjs:15`는 Node 프로세스가 `npm`을 실행하므로, 호스트가 지정한 검증 명령 실행 계약이 깨진다.

라즈보르(태스크 종료 후 감사 단계)의 온라인 모델 경로에서는 식별자 의미가 충돌한다. `src/core/razbor/razbor.mjs:49,114`가 `src/core/shared/lab.mjs:39`와 `packages/lubyanka/native-runtime.mjs:21-34`를 거쳐 네이티브 실행기 SHA(해시 식별자)를 계산하지만, 최종 실행부인 `packages/lubyanka/razbor-sandbox.mjs:13-24`는 이 값을 Docker 이미지 ID로 넘겨 `docker run`과 `docker rm`을 호출한다. `packages/lubyanka/package.json:42`도 `Dockerfile`을 배포 패키지에 포함한다. Codex를 선택했고 기존 인증 파일이 있으면 이 모듈은 인증 파일도 임시 작업 폴더로 복사한다. 이 경로는 소스에서 확인했다. 온라인 모델을 호출하는 종단 시험은 이번 진단 범위에 포함하지 않았다.

정적 게이트와 원고·포트·인입·제공자 등 관련 시험은 합계 16건 통과했다. 그러나 `verification/architecture-boundary.mjs:10-13`의 AST(구문 트리) 검사 함수에 Docker 호출과 Linux 실행 도구 `/usr/bin/bwrap` 호출 표현을 직접 넣었을 때 위반 배열이 모두 비어 있었다. 문서와 실행 규칙도 엇갈린다. `packages/lubyanka/README.md:15`, `managed.md:8-9`, `pipeline.md:143`은 로컬 Docker 이미지 설정을 기본으로 안내하지만, `packages/lubyanka/native-runtime.mjs:19-20`은 설정값이 `native`나 `sha256` 형식이 아니면 실행을 거절한다. `lubyanka-oracle.json:199,227,405-418`에도 과거 Docker 전제와 제거 요구가 함께 남아 있다.

후보 기본 실행기는 macOS와 Linux에서만 동작한다. Linux에서는 사용자 시스템의 `/usr/bin/bwrap`을 열어 지문을 계산하고 그 절대 경로로 실행한다(`native-runtime.mjs:9-24`, `adapters/linux/verify.mjs:31`). `.github/workflows/native-snapshot.yml:13,23,24`는 Ubuntu 배포판 러너에서 실행 도구 `bwrap`을 쓰며, `.github/workflows/branch-route.yml:46`, `verification/main-release.sh:35-39,67-68`, `verification/session-native.sh:22-26,51`에서 이미지를 가져오거나 빌드한다. 저장소에 있는 Dockerfile 세 개의 기본 이미지는 Debian Bookworm이다. 이 설정만으로 개발자나 사용자 호스트에 해당 소프트웨어를 설치했다고 단정할 수 없다. Git 원격 주소의 SSH 표기는 서비스용 SSH 서버 설치 요건을 뜻하지 않는다. `.github/workflows/npm-publish.yml:9-16`의 자체 저장소 GitHub OIDC(단기 자격증명을 쓰는 신뢰 게시), GitHub CLI·`jq`·Python은 유지관리 경계에 속한다. Python은 `verification/main-release.sh:25`, GitHub CLI와 jq는 `verification/npm-publish.sh:15-18`에서 쓴다.

- Node는 패키지 CLI를 실행하고 Git은 호스트의 후보와 변경분을 검증하는 데 쓰인다. npm 설치 확인 스크립트는 설치 루트에서 `package-lock.json`과 `node_modules/.bin`을 찾는다(`verification/endpoint-install.mjs:30-57`). 이를 Swift·Python 앱의 소스 루트에 요구할 근거는 없다.
- Acorn은 자바스크립트 선택 어댑터와 제작자의 정적 검사에서 쓰인다. 바사리 이벤트 검사는 제작자의 `verification/vasari-events.mjs`에 있다. 브라우저 복제본 2개 상한은 브라우저 시험을 관리하는 규칙이다. 셋 모두 일반 호스트의 필수 실행 환경으로 볼 근거가 없다.
- 후보 Git 트리에 변경하지 않은 파일까지 포함해 파일·디렉터리 합계 32,768개와 blob 총 128 MiB 상한을 적용한다(`src/core/shared/snapshot.mjs:35,50`). 20 MiB 상한은 `runLab`의 보고서와 `runPacket`의 패킷을 직렬화한 크기에 적용한다(`src/core/shared/lab.mjs:54-66`). 과거 83,947,520바이트 후보가 64 MiB 버퍼에서 실패한 기록이 있다(`LUBYANKA-SELF-CRITIQUE.md:22`). 새 수치가 모든 호스트에 맞는다는 검증 근거는 찾지 못했다.
- 런타임 워커는 Claude 호출이 불가능할 때 Codex로 전환한다(`src/core/shared/provider.mjs:9-18`). 관리자 대화 세션은 `.codex`에 등록하고 Codex를 직접 호출한다(`session-install.mjs:44,92`, `session-run.mjs:28`). 패키지 개발자의 계획·리뷰 대체 배정은 저장소의 `AGENTS.md`에서 정한다.

| 발견 사실 | 근거 | 조치 |
| --- | --- | --- |
| macOS에서 셸 명령과 수치 측정이 자식 프로세스 차단으로 실패 | `macos/verify.mjs:27-47`, `ports.mjs:39,110`, `exit 128` 실측 | 읽기·쓰기 제한과 `deny process-fork` 분리 |
| 라즈보르 온라인 모델 경로가 네이티브 SHA를 Docker 이미지 ID로 소비 | `razbor.mjs:49,114`, `razbor-sandbox.mjs:13-24`, `package.json:42` | 온라인 모델 경로의 Docker 호출과 `Dockerfile` 제거 |
| 정적 게이트가 Docker·`bwrap`을 놓치고 문서가 구버전 설정을 안내 | `architecture-boundary.mjs:10-13`, `README.md:15`, `native-runtime.mjs:19-20` | AST 검출 규칙 보완 및 문서·실행 규칙 일치 |
| 릴리스 게이트의 Docker 이미지 전달과 자원 상한 근거 미검증 | `main-release.sh:35-39`, `snapshot.mjs:35,50`, `LUBYANKA-SELF-CRITIQUE.md` | 불필요한 이미지 전달 제거 및 실제 규모 기준 상한 재검토 |

## 수정 및 출고 순서

1. **격리 권한과 셸 계약 수정**: `packages/lubyanka/adapters/macos/verify.mjs`에서 파일·네트워크 권한과 작업 종료 시 하위 프로세스 정리를 보존하면서 단독 명령, 정상 셸 명령, 수치 측정, 금지된 파일 접근 차단과 워커 종료를 함께 시험한다.
2. **라즈보르 온라인 모델 경로와 정적 게이트 정비**: `razbor-sandbox.mjs`의 Docker 실행과 `Dockerfile` 포함을 제거하고, `architecture-boundary.mjs`가 Docker와 `bwrap` 호출을 검출하도록 보완한다. 사용자 문서와 실행 규칙을 일치시킨다.
3. **배포 게이트와 자가 전환 검증**: `verification/main-release.sh`에서 브라우저가 필요 없는 시험의 Docker 이미지 전달을 걷어 내고, 기존 이미지 설정에서 `native`로의 자가 전환, `package-lock.json`이 없는 비JS 호스트, 자원 상한을 검증한다.
4. **후보 설치 검증**: 수정한 후보 패키지를 오프라인으로 설치해 셸 계약, 수치 측정, 정적 게이트를 다시 확인한다.
5. **같은 파일로 npm 공개**: 검증을 통과한 동일한 패키지 파일로 npm에 공개한다.
6. **공개본 재설치**: 공개를 마친 뒤에야 새 버전을 공식 npm에서 내려받을 수 있으므로, 공식 npm에서 재설치해 최종 동작을 확인한다.

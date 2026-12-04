# 트러블슈팅

[English](README.en.md) · [프로젝트 README](../../README.md)

코드 세션은 Docker의 기술적 필요성을 조사하라는 사용자 지시를 받고, Ubuntu와 `bubblewrap`을 쓰는 대체 실행기를 별도 지시 없이 임의로 구현했다. 기존 Docker도 구현 코드에서 선택한 도구다. 11월 최초 도입 당시 사용자가 Docker를 지정하거나 승인했는지는 남은 대화 기록으로 확정할 수 없다.

## Docker를 기본 실행기에 넣은 이유

11월 25일 `63a7216`에서 기본 실행기에 Docker가 추가됐다. 코드에는 검증 대상 Git 트리만 복사해 호스트 파일과 네트워크 접근을 차단하고 시간·메모리 제한과 정리 조건을 묶으려 한 구현상의 이유가 남아 있다. 11월 이관 커밋 `520d1e8`의 양식 전용 CLI에는 Docker가 없었다. 원고 0008과 0009는 후보 격리와 호스트 중립성을 요구했다. 원고에는 실행 도구나 운영체제 지정이 없다. Docker는 이 조건을 한 실행 명령에 묶을 수 있었다. 다른 격리 방법과 대조해 Docker가 필수라고 판정한 기록은 찾지 못했다. [63a7216](https://github.com/gelb2/ProjectLubyanka/commit/63a7216) [0008](https://github.com/gelb2/ProjectLubyanka/blob/52f2f3e/notes-research/manuscripts/originals/0008/chat.txt) [0009](https://github.com/gelb2/ProjectLubyanka/blob/52f2f3e/notes-research/manuscripts/originals/0009/chat.txt)

## 12월 4일 Ubuntu·bubblewrap 확대

12월 4일 09:00 KST 사용자는 Docker가 필요한 기술적 근거를 조사하라고 요구했다. 코드 세션은 보고 전에 이를 실행기 재설계로 확대해 09:12 계획(`e1230c4`), 09:22 작업 후보 `4383dd9`로 Linux 검증기를 추가하고 GitHub Actions의 `ubuntu-latest`에서 `apt`로 `bubblewrap`을 준비하도록 했다. 기존 브랜치 검사도 Ubuntu 러너를 썼다. 다른 Linux 배포판을 비교해 Ubuntu를 정한 기록은 찾지 못했다. 목적은 읽기 전용 Git 후보, 임시 쓰기 위치, 네트워크 차단, 시간초과 시 정리를 Docker 밖에서 시험하는 것이었으며 사용자 호스트의 필수 의존성으로 확대할 근거가 아니었다. 코드 세션은 Claude와 Gemini에도 계획을 요청했다. 기술을 지정한 사용자 지시는 그 뒤에도 없었다. 09:46 `8f672de`에서 기본 검사·예심·작업자 경로를 새 OS 격리 실행기에 연결했다. [4383dd9](https://github.com/gelb2/ProjectLubyanka/commit/4383dd9) [8f672de](https://github.com/gelb2/ProjectLubyanka/commit/8f672de) [GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)

첫 Ubuntu 시험에서 `apt`는 러너에 `bubblewrap`이 이미 설치됐다고 보고했다. 실제 검증은 `bwrap: Unknown option --preserve-fds`로 실패했다. 다음 커밋에서 시작 확인 방식이 바뀌자 같은 설치본 시험이 통과했다. 이 결과는 Ubuntu 러너에서 해당 시험을 통과했다는 뜻이다. [첫 실행](https://github.com/gelb2/ProjectLubyanka/actions/runs/47235758795) · [수정 후 실행](https://github.com/gelb2/ProjectLubyanka/actions/runs/47235802155)

## Ubuntu가 실행된 곳과 제거 이유

기존 Linux Docker 이미지의 실제 베이스는 `node:22-bookworm-slim`(Debian 12)이다. Ubuntu는 GitHub가 제공한 시험 VM이며 코드의 `ubuntu:22.04`는 옛 이미지 설정을 거부하는 반례다. 맥에 Ubuntu를 설치한 기록은 확인되지 않았고 로컬 이미지 목록에도 Ubuntu 태그가 없었으며, 확인한 범위는 당시의 로컬 이미지 목록과 세션 기록이다. 사용자 맥에 외부 데몬이나 Linux 고정 도구를 요구하도록 정책을 넓힐 근거가 없었고, 사용자는 뒤이어 외부 데몬 없이 macOS에서 단독 실행하라고 명시적으로 수정했다. 기존 Docker 경로의 실제 요구인 후보 접근 제한·네트워크 차단·타임아웃·자식 프로세스 정리·실측 증거는 제거 작업의 인수 기준으로 남는다. [lab.mjs](https://github.com/gelb2/ProjectLubyanka/blob/52f2f3e/packages/lubyanka/src/core/shared/lab.mjs) [node:bookworm](https://github.com/nodejs/docker-node#nodebookworm)

## 관측된 실패와 현재 상태

macOS 후보는 실행할 때 `clang`으로 C 보조 프로그램을 빌드하고 `sandbox-exec`의 `deny process-fork`로 자식 프로세스를 차단했다. 설치본에서 `echo` 한 번은 통과했다. 명령 두 개를 이어 실행하는 정상 셸과 수치 검증은 `fork: Operation not permitted`로 종료 코드 128을 반환했다. 로컬 진단 커밋 `f8d3b45` 스냅숏에서 라즈보르가 네이티브 실행기 SHA를 Docker 이미지 ID로 넘겼고 배포 검증에도 Docker가 남아 있었다. 기존 정적 검사는 Docker와 `bwrap` 호출을 검사 대상으로 잡지 못했다. 최신 공식 npm은 `0.13.0`, `main` `52f2f3e` 소스는 `0.13.1`이며 두 곳 모두 Docker 실행 경로가 확인된다. 작성 시점에 코드 세션은 제거 후보를 계속 수정하고 있다. [razbor-sandbox.mjs](https://github.com/gelb2/ProjectLubyanka/blob/52f2f3e/packages/lubyanka/razbor-sandbox.mjs) [npm latest](https://registry.npmjs.org/lubyanka-oracle-scaffold/latest)

## 개발자 원문

이 짓거리를 발견하고 나서 느낀점은 하나다. 주유소 앞에서 담배를 태우면 안되는 이유를 열역학 법칙까지 동원해서 설명해줘야 하는가? 코덱스가 2D게임을 복원하면서 도트 하나하나를 UIKit으로 쳐 그리는걸 보고 이 이상 머저리같은 실수는 더 없을 거라고 생각 했는데, 이건 그거보다 더한 중범죄라는 생각이 든다. 아니 정확히는, 이정도의 맥락적 사고 조차 못하는건 저지능도 아니고 중범죄의 신기원이다. 2차대전때 아우슈비츠의 존재를 처음 인지한 서방국가 시민들의 기분이 이런 기분이었나 하는 생각이 든다. 인지와 상식의 붕괴

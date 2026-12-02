# 루비얀카 · 샤라시카

# 이것은 하네스가 아니다.
*(Ceci n'est pas un harnais.)*

내가 이것을 하네스라고 주장한다면, 그것은 파리도 새이고 원숭이도 인간이라는 것과 동일한 논리다.
이것이 하네스와 에이전트, 스킬스에 대한 완벽한 방법론이라고 떠벌린다면, 나는 AI로 가짜 실적을 꾸며 남을 속여먹는 약장수·사기꾼들과 동급이다. 나는 그럴 생각이 없다.

정밀하고 우아한 하네스 이론이 궁금하다면, 이 저장소를 닫아라. 이것은 하네스가 아니다.
이것은 "하네스에 대해 논하시오"라는 질문에 0점짜리 답변을 내놓은 인간이, 자기보다 수만 배 똑똑한 기계를 어떻게든 딴짓 못 하게 묶어 보려다 남긴 발악이자 바이트 쪼가리일 뿐이다.

[개발자의 변 전문 · 이것은 하네스가 아니다.](docs/DEVELOPER-STATEMENT.md) · [English translation](docs/DEVELOPER-STATEMENT.en.md)

[루비얀카 방법론의 이론적 근거 · 원고 전문과 ADR-001·002](docs/이론적-근거.md)

## 프로젝트 소개

루비얀카는 사용자 요구, 자아비판문과 정답지를 대조해 계획을 검토한다. 샤라시카는 계획·기능·병합 후보를 격리해 시험한다. npm CLI는 시험 결과를 Git 후보와 연결한다. 정답지 API는 관측값을 기대값과 비교한다.

- [다섯 모듈의 파일과 승인·반려 지점](packages/lubyanka/src/core/README.md)
- [최상위 기획 정본과 문서 변경 순서](governance/PROJECT-CHARTER.md)
- [방법론 정본](governance/LUBYANKA.md)
- [라이브러리 구현 계획](notes-research/LUBYANKA-SHARASHKA-IMPLEMENTATION-PLAN.md)
- [정답지 연구와 사례](notes-research/README.md)
- [이관 검증과 릴리스 판정](verification/README.md)
- [프로젝트 자아비판문](LUBYANKA-SELF-CRITIQUE.md) · [프로젝트 정답지](lubyanka-oracle.json)

고스플란의 배차부터 샤라시카 생산, 보옌프레드 검측, 폴리트루크 감찰과 병합까지 `lubyanka execute`로 실행한다. 정상 배정은 Codex 작업자와 Claude 감찰관이다. [실행 계약과 재개 절차](packages/lubyanka/pipeline.md)

## npm 설치

공식 레지스트리에서 현재 공개판을 조회해 정확한 버전으로 설치한다. [npm 설치 명령과 요구 환경](packages/lubyanka/README.md#설치) · [로컬 세션 등록](packages/lubyanka/managed.md#codex-세션에서-개발-지시-받기)

## 로컬 실행

```sh
npm --prefix packages/lubyanka test --offline
node verification/standalone.mjs
node verification/release.mjs
```

`lubyanka-oracle`은 양식과 문서 검토를 제공한다. `lubyanka`는 등록한 프로젝트의 사용자 지시, 계획, Docker 시험, 커밋·병합·보고 기록을 연결한다. 전체 검증에는 실행 중인 Docker와 로컬 `node:22-bookworm-slim` 이미지가 필요하다. [도입과 실행 절차](packages/lubyanka/managed.md)

독립 저장소는 Sass Control의 `docs/lubyanka-library-plan-20261123` 브랜치 `9e12d5dcf632573d01a38899de92c3216aa0e5cd`에서 시작했다. 당시 문서와 관련 연구 원고를 이관했다. 이관 당시 통합 브랜치는 `dev`였으며 현재는 `develop`이다.

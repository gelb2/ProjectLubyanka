# 루비얀카 · 샤라시카

# 이것은 하네스가 아니다.
*(Ceci n'est pas un harnais.)*

내가 이것을 하네스라고 주장한다면, 그것은 파리도 새이고 원숭이도 인간이라는 것과 동일한 논리다.
이것이 하네스와 에이전트, 스킬스에 대한 완벽한 방법론이라고 떠벌린다면, 나는 AI로 가짜 실적을 꾸며 남을 속여먹는 약장수·사기꾼들과 동급이다. 나는 그럴 생각이 없다.

정밀하고 우아한 하네스 이론이 궁금하다면, 이 저장소를 닫아라. 이것은 하네스가 아니다.
이것은 "하네스에 대해 논하시오"라는 질문에 0점짜리 답변을 내놓은 인간이, 자기보다 수만 배 똑똑한 기계를 어떻게든 딴짓 못 하게 묶어 보려다 남긴 발악이자 바이트 쪼가리일 뿐이다.

[개발자의 변 전문 · 이것은 하네스가 아니다.](docs/DEVELOPER-STATEMENT.md) · [English translation](docs/DEVELOPER-STATEMENT.en.md)

[English README](README.en.md)

## 프로젝트 소개

루비얀카는 사용자 원문과 제품 문서, 코드 변경, 독립 검측을 하나의 원장으로 묶어 검증하는 소프트웨어 개발 제어 체계다. 작업자에게는 허용된 쓰기 범위와 최소 입력만 제공하고, 기계 검측과 독립 감찰 두 서명을 통과한 후보만 저장소에 반영한다.

## 패키지 모듈

실행은 고스플란의 예심·배차, 샤라시카의 격리 생산, 보옌프레드의 기계 검측, 폴리트루크의 독립 감찰 네 단계로 진행하며, 이후 조건에 따라 라즈보르가 사후 감사를 수행한다.

| 모듈 | 하는 일 |
| --- | --- |
| [고스플란](packages/lubyanka/src/core/README.md#gosplan) | 사용자 원문, GOST 정책 계약, 작업 범위와 lubyanka.json에 매핑된 제품 문서 초안을 검증해 각 판본·과업의 원문 바이트, 계획, GOST를 봉인한 버전 원장을 발행하고 선행 조건을 충족한 과업을 배차한다. |
| [샤라시카](packages/lubyanka/src/core/README.md#sharashka) | 승인된 제품 문서가 먼저 반영된 기준 트리에서 일회용 작업자를 격리 실행해 코드 후보나 근거 있는 중단 요청을 생산한다. |
| [보옌프레드](packages/lubyanka/src/core/README.md#voenpred) | 후보 트리의 허용 경로, 승인 문서 바이트, 보호 파일, 금지 패턴을 검사하고 호스트 검증 명령을 실행해 기계 판정을 기록한다. |
| [폴리트루크](packages/lubyanka/src/core/README.md#politruk) | 기계 검측을 통과한 후보의 원문, 승인 문서, diff, 실측과 시각 증거를 새 감찰 세션에서 대조해 의미 판정을 발급한다. |
| [라즈보르](packages/lubyanka/src/core/README.md#razbor) | 구성한 호스트에서 격리, 폐기 이력(반공리), 항명 기록, 등록 정본 관할 파일 변경 시 개별 사후 감사를 열고 설정된 DONE 건수마다 정기 감사를 실행해 결함 좌표와 검증된 변경안(ECN)을 생성한다. |

[제어기 · 재시도와 정산](packages/lubyanka/src/core/README.md#control) · [호스트 정책과 GOST](packages/lubyanka/src/core/README.md#host) · [CLI와 로컬 세션](packages/lubyanka/src/core/README.md#cli)

[모듈별 이론·코드·검증](packages/lubyanka/src/core/README.md) · [이론 원문과 ADR](docs/이론적-근거.md)

## 프로젝트 문서

- [트러블슈팅 · Docker와 Ubuntu 경로의 도입·제거 경위](docs/troubleshooting/README.md)
- [최상위 기획 정본과 문서 변경 순서](governance/PROJECT-CHARTER.md)
- [방법론 정본](governance/LUBYANKA.md)
- [실행 계약](packages/lubyanka/pipeline.md)
- [라이브러리 구현 계획](notes-research/LUBYANKA-SHARASHKA-IMPLEMENTATION-PLAN.md)
- [정답지 연구와 사례](notes-research/README.md)
- [이관 검증과 릴리스 판정](verification/README.md)
- [프로젝트 자아비판문](LUBYANKA-SELF-CRITIQUE.md) · [프로젝트 정답지](lubyanka-oracle.json)

## 조사해 힌트를 얻은 자료

도미닉(GitHub 계정 Dominic-DK)이 만든 스킬 둘을 조사했다. 처음 알게 된 출처는 "Swift, iOS 방이었지만 요즘은 Ai토크 - 도미닉"이다. 두 저장소는 MIT 라이선스다. 두 스킬의 파일은 이 저장소에 넣지 않았다. 주소로 가리킨다.

### llm-assemble

[llm-assemble](https://github.com/Dominic-DK/llm-assemble)은 주 세션의 에이전트가 책임자가 되어 Codex, Claude Code, Gemini CLI, Antigravity를 명령줄로 실행해 일을 나누어 맡기는 스킬이다. 실행 전과 후의 파일 상태를 견주어 쓰기 범위를 판정한다. 다른 계열의 모델에게 정해진 형식의 검토를 받는다. 2026-12-11에 압축파일로 받은 판을 읽었다. 2026-12-16에 정식 저장소의 커밋 dd9c3e1을 읽었다. 루비얀카 0.14.7과 0.14.8의 코드와 견주었다. 그 스킬의 시험은 실행하지 않았다.

힌트가 된 항목은 다음과 같다.

- 제품 파일을 바꾸지 않는 물음은 작업으로 열지 않는다.
- 읽기에는 승인을 묻지 않는다. 쓰기 범위만 지킨다. 읽기 승인은 독립 검사의 기준값 같은 비공개 자료에만 남긴다.
- 작업을 맡은 모델이 호스트의 기존 시험을 제출 전에 직접 실행한다.
- 모델 답의 형식을 명령줄 도구의 스키마 옵션으로 강제한다.
- 착수 전에 모델과 훅을 실제로 한 번 불러 본다.
- 판정을 결함 목록으로 돌려준다. 확인한 파일과 확인하지 못한 범위를 기록에 남긴다.
- 여러 지시가 함께 쓰는 문서를 먼저 확정한다. 그 뒤에 지시를 동시에 연다.
- Antigravity를 세 번째 모델 제공자로 쓴다.
- 모델을 부를 때 셸의 API 키 환경 변수를 자식 프로세스에서 뺀다. 구독으로 로그인한 명령줄 도구가 종량제 요금을 내는 일을 막는다.
- 지시 하나와 하루의 비용에 금액 상한을 둔다.
- 일의 종류에 따라 절차를 나눈다. 쓰기가 없는 물음, 내용이 정해진 변경, 제품 동작을 바꾸는 변경을 따로 받는다.
- 실행마다 실제로 적용된 보호 장치와 보지 못한 범위를 기록에 적는다.
- 독립 검사가 실제로 본 파일을 기록으로 확인한다.

### hyper-goal

[hyper-goal](https://github.com/Dominic-DK/hyper-goal)은 한 줄짜리 요구를 높은 기준의 목표로 다시 써서 실행하는 스킬이다. 기능 목록은 넣지 않는다. 진입점부터 핵심 조작까지 먼저 잇게 하는 제약을 함께 넣는다. 만든 사람의 실험 기록이 들어 있다. 과제 넷을 두 조건으로 한 번씩 실행했다. 그 가운데 한 과제에서 모델이 기반 작업에 시간을 다 쓰고 조작 화면을 연결하지 못한 반례가 적혀 있다. 2026-12-16에 커밋 db693ad를 읽었다. 그 스킬의 시험과 스크립트는 실행하지 않았다.

힌트가 된 항목은 다음과 같다.

- 여러 작업으로 나뉜 지시에서 진입점과 사용자 동선에 해당하는 작업을 먼저 둔다. 호스트 검사는 진입점이 열리고 핵심 동선이 동작하는지를 부분 검사보다 먼저 확인한다.
- 작업 지시문과 검사 지시문을 고정한 과제 묶음에서 두 판으로 실행해 통과율과 시도 횟수를 견준다.

목표를 과장하는 방식 자체는 받지 않는다. 루비얀카는 지시 원문의 범위를 지키게 하는 도구다. 그 방식은 범위와 비용을 늘린다.

### 상태

2026-12-16 현재 구현한 것은 없다. llm-assemble 목록의 처음 여덟 항목 가운데 여섯은 다음 버전들에 넣기로 정했다. 읽기 승인의 범위는 승인 단계를 고칠 때 다시 정한다. Antigravity 제공자는 보류했다. 나머지 항목은 검토 중이다. 루비얀카의 전제는 두 스킬과 다르다. 두 스킬은 주 세션의 에이전트를 믿는다. 루비얀카는 주 세션의 에이전트도 믿지 않는다. 그래서 두 스킬의 강제 방식은 가져오지 않는다.

## npm 설치

공식 레지스트리에서 현재 공개판을 조회해 정확한 버전으로 설치한다. [npm 설치 명령과 요구 환경](packages/lubyanka/README.md#설치) · [로컬 세션 등록](packages/lubyanka/managed.md#codex-세션에서-개발-지시-받기)

## 로컬 실행

```sh
npm --prefix packages/lubyanka test --offline
node verification/standalone.mjs
node verification/release.mjs
```

`lubyanka-oracle`은 양식과 문서 검토를 제공한다. `lubyanka`는 등록한 프로젝트의 사용자 지시, 계획, 호스트 네이티브 시험, 커밋·병합·보고 기록을 연결한다. macOS에서는 런타임 설정 `image` 값을 `native`로 두고 호스트가 등록한 명령을 실행한다. [도입과 실행 절차](packages/lubyanka/managed.md)

독립 저장소는 Sass Control의 `docs/lubyanka-library-plan-20261123` 브랜치 `9e12d5dcf632573d01a38899de92c3216aa0e5cd`에서 시작했다. 당시 문서와 관련 연구 원고를 이관했다. 이관 당시 통합 브랜치는 `dev`였으며 현재는 `develop`이다.

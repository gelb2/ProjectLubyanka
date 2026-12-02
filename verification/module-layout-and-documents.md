# 0.12.0 설치 후보의 문서와 코드 점검

일반 개발 지시를 받은 호스트가 기존 제품 설명과 코드를 함께 바꾸는지 검사했다. 예시 호스트의 지시는 `greeting.txt`에 줄바꿈을 포함한 `hello`를 쓰고 `contract.md`를 보존하라는 문장이다. 지시에 안내서 수정 요구는 없다. 호스트는 `greeting.txt`의 제품 설명으로 `GUIDE.md`를 등록했다. [설치본 시험](session-installed.mjs) · [호스트 설정과 실행 계약](../packages/lubyanka/pipeline.md#사용자-지시와-제품-문서의-동시-검증)

| 확인한 경로 | 실행 결과 |
| --- | --- |
| 예심 → 작업 → 검측 → 독립 감찰 → 정산 | 기본 정찰기도 기존 안내서의 변경 문구를 작성했다. 설치한 패키지에서 Codex 작업자와 새 Claude 감찰관이 실행됐다. 최종 커밋의 변경 파일은 `GUIDE.md`와 `greeting.txt` 두 개였다. 이전 설명이 바뀌고 안내서의 UTF-8 문구와 보호 계약은 보존됐다. [종단 시험](session-installed.mjs) |
| 승인한 문서의 변조·삭제, 문서만 바꾼 후보 | 같은 코드 후보에서 승인 문서의 본문을 바꾸거나 파일을 삭제하면 보옌프레드가 TAMPER를 반환했다. 코드만 기준판으로 돌려도 같은 단계에서 반려했다. [후보 변조 시험](pipeline.mjs) |
| 문서와 코드의 의미 불일치 | 덧셈을 지시했다. 덧셈 코드에 뺄셈 설명을 붙이면 Claude가 `usage.md:1`을 지목했다. 덧셈 설명에 뺄셈 코드를 붙이면 `app.cjs:1`을 지목했다. 둘 다 덧셈인 후보는 통과했다. 각 후보는 별도 감찰 세션에서 검사했다. [실모델 시험](model-trial.mjs) |
| 호스트 독립성 | React Native·Swift·웹·Python 합성 호스트에서 같은 패키지를 설치하고 호스트가 지정한 명령의 성공과 실패를 검사했다. macOS에서는 UIKit 소스의 SDK 타입 검사도 실행했다. [네 호스트 설치 시험](portability-installed.mjs) |

기존 안내서를 사용할 호스트는 `lubyanka.json`의 `productDocuments`에 경로와 관할 코드를 등록한다. 매 지시에는 파일명을 덧붙일 필요가 없다. 매핑이 없는 소스는 패키지가 `docs/behavior/` 아래에 설명을 만든다. 호스트에 흩어져 있는 미등록 설명까지 찾아 고친다는 보장은 없다. 규범 문서와 검증기는 보호 대상이며 별도 비준을 거친다.

## OpenSSH를 넣은 이유와 적용 범위

2026년 12월의 초기 구현은 일반 작업 계정에서 정본을 직접 쓸 수 없는 운영 형태를 채택했다. 정본과 실행 자격증명을 다른 계정에 두고, 작업자가 그 계정에 보낼 요청을 OpenSSH의 제한된 명령으로 전달했다. 후속 구현은 서명된 실행 결과를 받은 Git 수신기가 통합 브랜치를 갱신하게 했다. 별도 계정은 쓰기 권한을 나누고, SSH는 두 계정 사이에 요청을 전달하고, 수신기는 서명과 커밋을 대조한다. [제어 계정 도입](https://github.com/gelb2/ProjectLubyanka/commit/ee68845) · [수신기 서명 검사](https://github.com/gelb2/ProjectLubyanka/commit/018094e)

사용자 요구는 현재 호스트 세션에 지시하면 예심부터 검증까지 진행하라는 것이었다. 이 요구에 SSH를 필수로 둘 근거는 없다. 현재 실행기는 관리자가 명시적으로 연결한 호스트에서만 SSH 경로를 선택한다. 로컬 설치 시험에서는 연결 설정이나 수신 저장소 없이 같은 호스트에서 승인된 작업이 끝났다. 별도 계정 시험에서는 Python·Swift 시험 정본에 대한 직접 쓰기를 거부했고, 연결된 원격 실모델 시험에서는 서명된 커밋을 수신했다. [로컬 실행 도입](https://github.com/gelb2/ProjectLubyanka/commit/c59f690) · [CLI 분기](../packages/lubyanka/managed.mjs) · [선택 설치](../packages/lubyanka/authority.md) · [원격 시험](authority/live.mjs)

## 문서에서 발견한 차이

- 루트와 패키지의 설치 안내에 옛 고정 버전이 남아 있었다. 공개 레지스트리의 최신 판본을 조회하고 그 번호를 정확히 고정하는 명령으로 통일했다. [패키지 설치 안내](../packages/lubyanka/README.md)
- 생산자 제품이 연구 폴더에 있다는 설명과 이전 계층 계약이 남아 있었다. 배포·검측 코드와 현행 문서의 경로를 `packages/lubyanka/`로 맞췄다. 과거 판본을 Git에서 꺼내는 재현 시험과 당시 진단에는 해당 시점의 경로를 남겼다. [모듈별 코드·판정권](../packages/lubyanka/src/core/README.md) · [기준판 재현 시험](razbor-plan.test.mjs)
- 초기 연구 8건과 이론 원고 11건을 정리 전 커밋 `5b9b063`의 Git 파일과 바이트로 대조했다. 연구 8건은 번호·제목·본문을 보존했다. 함께 옮긴 라이브러리 계획서는 상대 링크를 갱신했다. 제출 원고는 원래 경로에 있다. [연구 색인](../research-history/README.md) · [이론적 근거](../docs/이론적-근거.md) · [원고 접수표](../notes-research/manuscripts/README.md)
- 저장소 Markdown의 본문에 있는 인라인 상대 링크와 절 앵커를 검사한다. 브랜치 CI와 main 배포 검증에서도 같은 검사를 실행한다. [링크 검사](document-links.py)

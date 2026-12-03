# 0.13.0 개발 후보 생산자 검증 및 호스트 검증 계획

## 1. 이미 수행한 생산자 검증 (신규 버전 배포 전)

`0.12.2`는 국소 보정 3회 뒤 곧바로 격리되지만, `0.13.0` 개발 후보는 국소 보정 3회 뒤 파기 3회까지 새 세션을 사용하며 구판이 생성한 정지 증명도 재검증한다.

- **실모델·네이티브 시험**: CLI/Chromium 폭 목표 18에 대해 다시 지시하지 않고 같은 `TASK-01`에서 독립 새 Codex 작업자와 Claude 감찰로 `12→18`을 확인했다. 네이티브 Codex 클라이언트와 실제 훅·MCP를 썼고, 바깥 대화 모델만 고정 응답이며 작업자와 감찰은 실모델이다. 초기 시험 문서 결함(`hello`/`hello!!!!`)은 Claude가 기각했으며, 더미 오라클 폭은 바꾸지 않고 테스트 픽스처 설명만 수정해 재시험했다.
- **직접 시험한 경계**: Stop 훅 비활성은 워커 0, 취소 경합은 재기동 0, 워커 실종·시간초과는 각 1회 복구 뒤 증명 격리, 불일치 측정 기준판은 재측정 뒤 격리를 확인했다. 앞선 고위험 보류 중 독립 과업 진행과 과거 승인 재사용 거부도 시험했다.
- **비교 소스**: [verification/continuation-native.mjs](./continuation-native.mjs), [verification/session-installed.mjs](./session-installed.mjs), [verification/fallback-trial.mjs](./fallback-trial.mjs), [verification/partial-installed.mjs](./partial-installed.mjs)

## 2. 나중에 할 일 (패키지 공개 및 호스트 수신 후)

패키지 공개와 두 호스트 앱의 실사용 검증은 아직 완료되지 않았으며, 신규 버전 수신 뒤 각 담당이 진행한다.

- **LocationQuest**: 현재 시각적 요소와 DB 요소를 각자 작업 중인 2개 세션의 방해 위험을 피하기 위해, 시각/DB 세션의 브랜치·의존성·DB를 쓰지 않는 별도 QA에서 LQ 담당이 장면 검증을 진행한다.
- **바사리**: 바사리 담당이 확대 패널 웹/Android 실측을 진행한다.

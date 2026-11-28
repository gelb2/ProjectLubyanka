# 라즈보르 0.6.0 설치 후보 검증

검증 대상은 npm pack으로 만든 `lubyanka-oracle-scaffold-0.6.0.tgz`다. 파일 39개를 포함한 후보를 임시 설치 경로에 오프라인 설치했다. SHA-512 무결성 값은 `sha512-0O8o5HR4om0zNA5iMUFW/P8oVOnyQ6l0YO5xqpD3xaceYKNjaM99+m2zs+B6ZlemQl97NTxxbKfdkIZEPrWOUA==`다. 실모델에는 새로 만든 합성 자료만 전달했다. [개발 계획](../notes-research/module-plans/RAZBOR.md) · [실행 계약](../notes-research/oracle-scaffold/pipeline.md#라즈보르-사후-감사와-gost-v2)

| 경로 | 관측 |
| --- | --- |
| v1 단순 완료 | 기존 지시에서 DONE, 감사 결과 SKIPPED, 감사 제공자 호출 0회. 기존 감찰 입력 필드 집합을 보존했다. |
| v2 폐기 후 완료 | 기준 검측이 유효한 호스트에서 음수 후보가 DOC_DRIFT로 반려됐다. 폐기·재배차 뒤 정상 후보가 DONE에 도달했다. 주기 1에서 태스크 감사와 정기 감사가 각각 한 번 실행됐고 두 결과 모두 NO_DEFECT였다. |
| 격리와 사후 감사 | 잘못된 후보 참조를 제거하고 Git 객체를 정리한 뒤에도 폐기 근거와 ABORT 이견이 남았다. 격리 직전에 관리자를 등록했다. 종료 후 추가 CLI 호출 없이 백그라운드 감사가 문서와 0 입력의 모순을 발견해 DOC_DRIFT ECN을 발행했다. |
| 사용자 비준 | 합성 호스트의 사용자 시험 키로 서명한 변경만 별도 작업 트리에 나타났다. 원래 문서와 브랜치는 보존됐다. 같은 서명을 재제출해도 결과는 한 건이었다. 다른 키, 기각 사유, 기준 이동에 따른 STALE도 검사했다. |
| 반복 결함 승격 | 고정 응답을 쓰는 독립 시험 컨테이너로 세 캠페인을 실행했다. 최근 기록 1건만 주입해도 전체 원장 횟수는 1·2·3으로 증가했다. 세 번째 규칙을 비준한 뒤 새 합성 호스트에 반영했다. 같은 결함이 다음 배차에서는 ANTI_CHEAT에서 차단됐다. |
| 실모델 감찰 | 봉인한 세 표본의 실제 판정은 각각 UNDER_SCOPED, AUDITOR_OVERREACH, GATE_GAP이었다. 결함 분류와 패치 모의 적용을 함께 검사했다. Claude용 전용 인증이 없는 환경이어서 실모델 라즈보르 판정은 Codex가 수행했다. |
| 기록 복구 | 서로 다른 관리자 프로세스가 동시에 쓰는 경로를 차단했다. 쓰기 프로세스를 SIGKILL한 후 다른 프로세스가 예약을 회수했다. 중간에서 잘린 JSONL을 확정 기록에서 복구하고 대기열을 대조했다. |

설치본 단위 시험은 27건 통과, 실패 0건이다. 같은 tarball의 기존·빈 프로젝트 도입, 훅·격리·병합을 포함한 릴리스 후보 시험도 종료 코드 0으로 마쳤다. 계획 기준선·비준·기존 배포 및 바사리 이벤트 검사 묶음은 12건 통과했다. 합성 입력은 실제 바사리 제품 시나리오나 npm 공개를 증명하지 않는다.

재현하려면 패키지에 포함된 Dockerfile로 제공자 이미지를 준비하고 오프라인 설치한 `managed.mjs` 경로를 사용한다. `node verification/razbor-installed.mjs <managed.mjs> node:22-bookworm-slim <모드>`의 모드는 live(격리·자동 발동·비준), done(폐기 후 완료·배치), legacy(기존 v1), series(반복 승격)다. 세 가지 결함 표본은 `node verification/razbor-semantic.mjs <managed.mjs> <결함 코드>`로 재현한다. [설치 시험](razbor-installed.mjs) · [의미 판정 시험](razbor-semantic.mjs) · [비준 및 장애 복구 시험](razbor-ratification.test.mjs)

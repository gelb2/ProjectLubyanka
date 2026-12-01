# 주제별 자아비판문 설치 후보 검증

기준은 `develop` 커밋 `2654539`이다. 이 판본에서 두 자아비판문을 등록한 시험 저장소로 `begin`을 호출하면 두 본문을 모두 받았다. 두 번째 본문이 101줄이어도 호출은 성공했다.

0.11.0 후보 tarball의 SHA-256은 `3431b7edda20693bad44d676747dccb61cec5c8e790fb81e2338ad88f2047d0a`다. 설치·실행은 호스트 제품 소스가 없는 임시 Git 저장소에서 수행했다.

| 검사 | 실제 결과 |
| --- | --- |
| 보존 | 기존 사건 12개 절을 5개 문서로 나눴다. 이동한 링크를 원래 위치 기준으로 환산하면 12개 절의 제목·문단·근거가 모두 일치한다. 5개 문서는 각각 15~23줄이다. |
| 주제 선택 | 패키징과 전달 증거에 대한 두 지시는 서로 다른 문서 한 편씩 받았다. 여러 주제 중 선택을 생략하거나 등록 외 경로를 넣으면 착수가 거부됐다. |
| 등록 경계 | 빈 저장소에 채택한 패키지로 CRLF 100줄 원문을 등록해 바이트를 대조했다. 101줄 등록과 기존 이름 덮어쓰기가 거부됐다. 등록 뒤 101줄로 늘린 문서를 선택해도 착수가 거부됐다. |
| 계획·재개·종료 | 다른 주제로의 재개와 다른 문서 경로의 계획 인용이 거부됐다. 두 지시 모두 원래 주제로 재개하고 계획 검증과 종료 보고를 통과했다. |
| 개발 세션 | 설치본의 MCP 도구로 주제를 선택했다. 실제 Codex 작업자와 새 Claude 감찰관을 거쳐 합성 호스트의 기능 검증과 종료 보고까지 실행했다. |
| 생산자 검사 | 원고 11건의 지문과 패키지 단위 시험 35건을 대조했다. 저장소 전체의 독립 문서 감사와 기존 단일 문서 착수 경로도 검사했다. |

위 지문의 tarball로 전체 설치 회귀가 종료 코드 0을 반환했다. 실모델 시험의 합성 호스트 기능 커밋은 `3245a07`이다.

다음 명령은 같은 소스를 오프라인 패킹해 설치한다. 전체 설치 회귀에는 주제 선택 시험이 포함된다. 마지막 명령은 로그인된 Codex·Claude 클라이언트로 작은 합성 과업을 실행한다.

```sh
candidate=$(mktemp -d)
(cd notes-research/oracle-scaffold && npm pack --offline --ignore-scripts --pack-destination "$candidate")
archive="$candidate/lubyanka-oracle-scaffold-0.11.0.tgz"
npm install --prefix "$candidate" --offline --ignore-scripts --no-audit "$archive"
bin="$candidate/node_modules/.bin/lubyanka"
node verification/critique-topics-installed.mjs "$bin" node:22-bookworm-slim
node verification/release.mjs "$archive"
node verification/session-installed.mjs "$bin" node:22-bookworm-slim live
```

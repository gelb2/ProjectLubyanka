# 루비얀카 실행 계약 v1

`lubyanka contract <gost.json> [scope.json]`은 지시 계층의 규격과 선택한 작업 범위의 형식을 검사한다. 종료 코드 0은 형식 검사 통과, 1은 입력 오류다.

개발자의 원문과 상위 기획 정본이 목적·보존 조건을 정한다. 고스플란은 번호별 계약을 고정하고 샤라시카는 허용 범위에서 후보를 생산한다. 보옌프레드가 독립 시험에 서명하고 폴리트루크가 원문과 결과를 대조한다. 작업자는 합격 조건이나 두 서명을 발급할 권한이 없다. 이 문서가 계층 간 교환 형식의 정본이다. 데이터 형식 확인과 실제 판정 발급은 별개의 동작이다.

| 소유자와 자료 | 필드와 의미 |
| --- | --- |
| 사용자 · `orders.md` | UTF-8 원문. 각 최상위 항목의 원래 번호, 시작 바이트(포함), 끝 바이트(제외)를 보관한다. 모든 구간을 원래 순서대로 합친 결과의 SHA-256이 수신본과 같아야 한다. |
| 사용자 · `gost.json` | `version: 1`, 문자열 배열 `method_locks`, `forbidden_shortcuts`, Git 상대 경로 배열 `protected_paths`, 이름과 기준값의 객체 `visual_tokens`. 해당 규칙이 없으면 빈 배열·객체로 명시한다. |
| 고스플란 · 범위 | `write`는 변경을 허용한 파일, `read`는 읽기 전용 인접 파일, `snapshots`는 기준 커밋의 특성화 관측 파일, `intentional_constraints`는 원문에서 명시한 제약의 인용이다. 각 필드는 배열이다. 보호 경로나 하위 파일에 대한 쓰기, 상위 규칙 덮어쓰기, 미등록 필드는 거부한다. |
| 고스플란 · 원장과 잠금 | 원장 판본 1. 작업 묶음은 원문·GOST 지문으로 식별하고 항목은 TASK-ID로 구분한다. 각 배차는 기준 커밋·시도 번호·잠금 지문에 결합한다. 태스크 카드는 원문 구간과 규격을 상속한다. 최초 원문·기존 자아비판·구버전 작업 기록을 보존한다. |
| 샤라시카 · 후보 | 시도별 기준 커밋과 생성한 Git 트리를 함께 인계한다. 작업자가 제출한 코드나 설명에는 시험 결과를 서명할 권한이 없다. |
| 보옌프레드 · 기계 판정 | 동일 TASK-ID·시도·잠금 지문·기준 커밋·후보 트리에 검사 단계·실측·성공 또는 실패를 연결한다. 필수 입력 누락과 판정 불능은 실패로 기록한다. |
| 폴리트루크 · 의미 판정 | 응답은 `verdict`, `category`, 한 줄 `evidence`를 갖는다. PASS에는 NONE, REJECT에는 MISSING_REQ·SCOPE_SHRINK·REGRESSION·CHEAT·OVERREACH·VISUAL_DRIFT 중 하나를 쓴다. 관리 계층이 응답을 실제 근거 및 같은 후보의 기계 판정에 연결한다. |

## 원장 실행과 재개

기능 브랜치에서 관리 계층이 `begin`에 원문을 제출한다. 새 개발 지시는 원장 발행 전에 예심과 승인, `plan`, `verify plan`을 거친다. 고스플란은 같은 원문 바이트, 브랜치, 기준 커밋과 계획 시험 지문을 첫 배차에 고정한다. 단일 비번호 지시는 원문 앞에 `1. `만 붙여 지시 폴더에 보관할 수 있다. 관리 계층이 원문·규격·범위·독립 검측을 지시 폴더에 준비하고 `lubyanka gosplan <Git 루트> prepare <지시 폴더>`를 실행한다. 같은 작업 사본에서 `lubyanka execute <작업 사본> <지시 폴더>`로 승인된 원장을 실행한다. 재개할 때는 지시 폴더를 생략할 수 있다. 원격 수신기를 명시적으로 등록한 설치는 [원격 실행 절차](authority.md)를 따른다. 각 태스크는 두 서명과 병합 직전 기계 재검측을 거친다. 서명·승인·트리가 일치할 때 관리형 Git 훅이 해당 병합만 허용한다. 반환 코드 0은 전체 완료, 2는 고위험 승인·예약·격리 대기, 1은 실행 오류다.

다음 태스크에도 유지할 제약은 원문에서 인용해 `intentional_constraints`에 둔다. `checks.json`의 선택 필드 `promote`에 `{"quote":"인용한 원문","metric":"oracle의 관측 키"}`를 등록하면 통과·병합 후 다음 배차의 GOST에 한 번 편입한다. 원래 지시 파일은 보존한다. 격리 후에는 관리자가 고친 지시 폴더를 `gosplan <Git 루트> replace <지시 폴더>`로 재발령한다. 이전 판정과 대상 밖 원문을 보존하고, 변경된 조건의 영향을 받는 작업을 다시 검증한다.

모든 태스크가 격리된 뒤 사용자가 원문에 범위를 추가하고 호스트가 검증 기준을 갱신하면, 갱신한 통합 커밋에서 새 기능 브랜치를 열 수 있다. 새 지시는 이전 원문 전체를 그대로 담고 다음 줄부터 추가 지시를 담는다. 이전 기능 브랜치는 격리 당시 커밋을 가리켜야 한다. 새 통합 커밋은 그 후손이어야 하며 두 과업의 쓰기 대상 파일은 그대로여야 한다. 새 브랜치에서 예심과 계획 검증을 통과하면 실행기가 이전 원장을 참조하는 새 원장을 발행한다. 새 과업은 첫 배차부터 다시 검증한다.

### 예심과 원본

입력 폴더에는 지시·규격·태스크별 범위·기준 자료를 둔다. 선택 파일 `intake.json`의 `kind`는 `feature` 또는 `change`다. 종류 미지정, 두 파일 이상 쓰기 또는 새 경로 생성은 확대 검사한다. 원문에 번호가 없는 복합 과업은 `parts`에 원문을 순서대로 나눈 문자열을 제공한다. 모든 구간을 합친 바이트가 원문과 일치해야 한다. 워커에게는 현재 과업과 연관된 결정만 전달한다.

`intake scan`은 기준 커밋의 범위 파일, 바인딩 문서와 GOST를 정찰한다. 기본 제공자는 도구가 차단된 새 세션이다. 통합 브랜치에 `intakeScout` 명령 배열을 등록하면 고정한 프로젝트 이미지 안의 독립 정찰기를 실행한다. 이 명령은 마운트·네트워크 없이 표준 입력으로 자료를 받고 표준 출력에 다섯 축과 질문을 기록한다. 전체 빈 가정이 확대 검사에 걸리면 두 번째 정찰 후 `LAZY_INTAKE`로 중단한다. `approve` 이후에도 독립 계획 시험이 통과해야 고스플란이 원장을 생성한다.

## 샤라시카 실행

`lubyanka worker <Git 루트> run`이 배차된 태스크에서 Codex를 일회용 작업자로 호출한다. 서비스·인증·할당량·호출 시간 초과로 사용할 수 없으면 Claude를 새로 호출하고 실제 배정과 이유를 기록한다. 잘못된 응답과 반려는 다른 모델의 승인으로 바꿀 수 없다. 임시 빈 디렉터리에서 실행하며 모델은 허용한 파일의 전체 변경 제안만 제출한다. 관리자가 별도 인덱스에서 후보를 만든다. 선택 사항인 범위 필드 `candidates: 2`는 같은 태스크의 독립 후보를 두 번 생산한다. 각 프로세스는 고유 작업공간을 사용한다.

새 예심으로 발령한 워커는 제어기가 제공하는 파일 도구만 사용한다. `read`는 기준 Git 트리의 일반 파일을 읽고 `write`는 승인 경로의 후보에만 쓴다. 미등록 문서, 독립 시험, 원장, 호스트 인증은 작업 공간에서 보이지 않는다. 공용 타입·설정은 읽기 전용이다. 기준 브랜치의 `lubyanka.json.workerTools`에 이름 `build` 또는 `lint`와 명령 배열을 등록할 수 있다. 등록 명령은 별도 Docker의 읽기 전용 후보 마운트에서 실행한다. 임시 출력은 `/tmp`를 사용한다. 워커가 받은 결과로 보옌프레드 서명을 대체할 수 없다.

예심 원장의 워커는 한 번의 작업 예약에 턴 수와 절대 시간을 봉인한다. `scope.json`의 `difficulty`는 `simple`, `standard`(기본), `complex`다. 기본 한도는 각각 4턴·180초, 8턴·300초, 16턴·600초다. 호스트는 통합 기준의 `workerLimits`에 난이도별 `max_turns`와 밀리초 단위 `wall_clock_timeout`을 지정한다. 제한을 넘는 다음 모델 호출은 시작하지 않는다. 확정된 파일 변경만 검측에 넘기며, 절대 시간 만료는 후보 없이 실패한다. 제공자 전환에도 사용한 턴과 시간은 유지한다.

같은 명령 끝에 격리 시험용 JSON 경로를 붙이면 관리자가 지정한 로컬 Docker 이미지와 명령을 실행한다. 이 결과에는 `provider: fixture`가 기록된다. 공급자 실행 방식은 [Codex 비대화형 실행](https://developers.openai.com/codex/noninteractive/)과 [Claude CLI](https://code.claude.com/docs/en/cli-reference)를 따른다.

## 보옌프레드 실행

지시 폴더의 `checks.json`에 TASK-ID마다 로컬 Docker `image`, 빌드 명령 배열 `build`, 독립 검측 `oracle`을 둔다. 각 검측은 `command`로 실행한 JSON 관측값을 `expected`의 항목별 기대값과 대조한다. 수치의 상·하한은 `{"min":0,"max":10}`처럼 지정한다. 런타임 수치가 필요한 작업은 같은 형식의 `metrics`를 추가한다. 명령과 기대값은 관리자 입력에 보관한다. 프로젝트 안의 검측 스크립트·설정·검증용 의존성은 `protected_paths`에 등록한다. 기존 동작을 명시적으로 바꾸는 작업은 `replaceCases`에 기준 사례의 `index`, 원문의 `quote`, 새 `output`을 적는다.

`lubyanka voenpred <Git 루트>`는 전체 후보 트리를 검사한다. 실행 결과를 원장 판본의 `voenpred_report.json`에 기록한다. 적어도 한 후보가 모든 해당 검사를 통과하면 감찰 단계가 열린다. 전부 반려되면 종료 코드 1을 반환한다.

## 폴리트루크 실행

`lubyanka politruk <Git 루트>`는 유효한 기계 검측을 통과한 후보를 실제 모델에 보낸다. 기본 배정은 **Codex 작업자, Claude 감찰관**이다. 한 제공자가 작동하지 않으면 사용 가능한 Codex 또는 Claude가 해당 역할을 맡는다. 매 감찰은 새 세션에서 수행한다. 잘못된 판정 형식, 범위 밖 근거, 모델의 정상 반려는 재배정 사유에서 제외한다. 기록에는 실제 제공자, 전환 사유, 후보 트리, 검측과 연결된 판정이 남는다.

원문, 적용 규칙, 인접 인터페이스, diff, 실측을 보낸다. UI 작업은 범위에 `visual: true`를 쓰고, 기준 PNG를 `snapshots`에 등록한다. `checks.json`의 `visual.reference`는 그 경로다. `visual.command`는 후보를 렌더링하고 표준 출력으로 `{"png":"PNG 바이트의 base64"}`를 반환한다. 두 이미지의 크기와 지문을 기록한다. 반려 근거는 후보 파일의 실제 행 또는 이미지 안 좌표와 연결한다.

## 반려와 정산

`lubyanka retry <Git 루트>`가 저장된 REJECT를 읽는다. 등록된 단일 국소 BUILD 오류에는 태스크당 최대 한 번 같은 후보에서 새 워커를 허용한다. 나머지 구조적 실패에서는 후보 참조를 폐기하고 금지 조건을 고정한다. 다음 `gosplan dispatch`는 원래 기준 커밋에서 다시 배차한다. 세 번 폐기하거나 판정 불능이면 QUARANTINED와 종료 코드 2를 반환한다. 실행 중 관리 프로세스가 끊기면 `lubyanka recover <Git 루트>`로 해당 예약을 격리한다.

`lubyanka settle <Git 루트> offer`는 두 판정이 가리키는 트리로 기능 브랜치에는 한 부모의 제안 커밋을, main 이외의 통합 브랜치에는 두 부모의 병합 커밋을 준비한다. `integrate`는 깨끗한 작업 브랜치에서 그 커밋을 반영한다. 부모·트리를 다시 읽은 뒤 DONE을 기록하고 직렬 배차를 연다. 중단 후 같은 명령을 다시 실행할 수 있다. `checks.json`의 `risk: "high"`와 GOST의 `approval_paths`에 지정한 위험 경로는 별도 승인을 기다린다. 관리자는 응답의 task·token·tree와 `decision: "APPROVE"`를 파일에 기록해 `settle <Git 루트> approve <파일>`로 승인한다. main은 저장소의 정식 배포 절차를 거친다.

## 고스플란 실행

`lubyanka gosplan <Git 루트> prepare <지시 폴더>`는 지시 폴더의 `orders.md`, `gost.json`, `scope.json`, `basis.json`을 봉인한다. `scope.json`은 TASK-01부터 원문 순서대로 각 ID에 위 표의 범위를 연결한 객체다. 번호는 첫 열에서 `1. 본문`으로 시작한다. 들여쓴 번호와 코드 블록은 상위 항목의 본문에 포함한다. 새 파일도 쓰기 범위에 명시할 수 있다.

정본이 있는 프로젝트는 `basis.json`에 `{"contract":"docs/contract.md"}`를 지정한다. 브라운필드는 `{"image":"이미지 ID","command":["node","characterize.mjs"]}`와 같이 검토한 관측기를 지정한다. 관측기는 기준 커밋의 격리 환경에서 표준 입력으로 기준 커밋·범위를 받고, 실제 `cases`(input·output)와 공개 `signatures`를 JSON으로 반환한다.

`lubyanka gosplan <Git 루트> dispatch`가 선행 조건을 충족한 첫 태스크의 배차권을 한 번 발급한다. `status`는 현재 원장을 읽는다. 각 판본의 `ledger.json`과 배차 시점의 `lock/<TASK-ID>/`는 Git 공용 관리 디렉터리의 `lubyanka/gosplan/<판본>/`에 있다. CLI가 출력한 lock 경로는 관리자가 읽는다. 워커 입력은 그중 허용된 부분으로 구성한다.

PENDING → IN_PROGRESS → VOENPRED_PASS → POLITRUK_PASS → DONE 순서로 진행한다. 원장이 두 판정과 같은 후보의 병합을 확인한 뒤 다음 태스크를 연다. 재시도는 PURGED, 사용자 개입이 필요한 중단은 QUARANTINED로 기록한다. 관리 계층이 원문과 기획 정본을 읽고 필수 시험과 종료 보고를 담당한다. 작업자와 감찰관에는 해당 계약과 필요한 근거만 전달한다.

0.5.2 이전에 배차한 작업은 새 계획에 옛 서명을 사용할 수 없다. 최신 기준에서 `begin`과 독립 계획 시험을 거치고, 미완료 원장에는 `gosplan <루트> replace <지시 폴더>`로 재발령한다. 원래 기록은 이전 판본에 보관한다.

## 라즈보르 사후 감사와 GOST v2

0.6.0 후보부터 고스플란은 v1을 그대로 읽는다. v2는 기존 필드에 `ssot_docs: [{ "doc_id": "range", "path": "docs/range.md" }]`를 더한다. 문서 첫 줄과 담당 섹션의 예시는 다음과 같다.

```md
<!-- lubyanka-ssot {"doc_id":"range","governs":["src/**/*.js"],"verified_by":["range"],"section":"Range"} -->
# Range
값은 0 이상의 정수다.
```

관할은 Git 경로 glob 또는 `{"path":"src/range.js","symbol":"Range"}`로 지정한다. 단일 최상위 제목은 section을 생략할 수 있다. 태스크의 `checks.json`에 `bindings: {"range":["node","verify-range.cjs"]}`를 넣고 검증 파일을 GOST 보호 경로로 등록한다. 독립 검사기는 성공 시 `{"id":"range","pass":true}`를 출력한다. 심볼을 관할할 때에는 독립 분석으로 확인한 `symbols: [{"path":"src/range.js","symbol":"Range"}]`도 출력한다. 고스플란은 기준 트리에서 먼저 실행하고 보옌프레드는 관할 변경 후보에서 다시 실행한다. 기준 또는 참조가 깨지면 배차를 중단하고, 후보가 깨지면 DOC_DRIFT로 반려한다.

워커 후보·ABORT 이견과 판정 항목은 생성한 원장 판본에 봉인한다. 관리자는 완료·격리 판본에서 감사 사건을 발행한다. 격리, 폐기 후 완료, 이견, 관할 변경은 단발성 감사를 깨운다. 단순 완료는 모델 호출을 생략한다. 정기 감사 횟수는 완료한 태스크만 센다. `razbor <root> status`의 사건 ID로 발동·생략·오류·ECN을 확인한다. 격리 보고에도 같은 ID가 나온다.

### 운영 설정과 감사 실행

1. 호스트 관리자가 패키지에 포함된 `razbor-provider.Dockerfile`로 이미지를 준비한다. `docker build -t lubyanka-razbor-providers:local - < razbor-provider.Dockerfile`로 빌드할 수 있다. 등록할 때 확인한 로컬 이미지 SHA-256을 사용한다. 감사마다 임시 전용 디렉터리와 새 컨테이너를 만들고 종료 시 회수한다. 모델 CLI에는 도구가 없다. 컨테이너는 프로젝트·Git·홈을 마운트하지 않는다. 제공자 접속에는 해당 제공자 인증만 전달한다. Claude 인증은 전용 OAuth/API 환경 변수, Codex는 자체 로그인 파일 또는 API 인증을 사용할 수 있다. 장애 시 다른 제공자의 새 세션으로 시도한다.
2. 사용자가 Ed25519 공개키를 등록한다. 설정은 `{image,provider,recent,batch,publicKey,targets}`다. recent와 batch는 각각 최근 요약 개수와 배치 주기다. targets 예시는 `{"layer":"SSOT_DOC","path":"docs/range.md","section":"Range","ref":"refs/heads/develop"}`다. 공용 실행 소스는 소유 저장소의 절대경로 `owner`와 변경 가능한 `symbols`를 지정한다. 대상 경로는 등록된 소유 저장소의 통합 브랜치에 존재해야 한다. 설정을 `lubyanka razbor <root> configure <설정.json>`으로 등록한다. 개인키는 사용자 제어 영역에 둔다.
3. 등록 뒤 발생한 종료 사건은 백그라운드에서 처리한다. 장애 복구와 이미 쌓인 사건 처리는 `lubyanka razbor <root> drain`으로 실행한다. 호스트의 기존 작업 스케줄러도 같은 명령을 독립 호출할 수 있다. 설정 전 사건도 디스크에 남는다. 인증·증거 오류나 INVALID_RAZBOR는 해당 사건의 진단에 남는다. 다음 drain은 새 세션에서 실패 사건을 재처리한다. 같은 종료가 여러 번 관측되어도 이미 유효한 결과를 중복 기록하지 않는다.
4. `status`의 pending 항목에서 ID·패치·소유 저장소·기준 커밋을 확인한다. 사용자 제어 프로그램은 UTF-8 `JSON.stringify(["razbor/1",id,fingerprint,owner,ref,base,blob,action,reason])`를 서명한다. action은 ratify 또는 reject다. `{id,reason,signature}`에 Base64 서명을 담아 `lubyanka razbor <root> ratify <서명.json>` 또는 `reject <서명.json>`으로 제출한다. 다른 키나 다른 내용의 서명은 거부한다. 기각에는 사유를 요구한다.
5. RATIFIED는 해당 소유 저장소의 전용 `razbor/<ECN-ID>` 브랜치와 작업 트리에 정확한 변경분을 준비한다. CLI가 반환한 worktree에서 소유 세션이 정상 시험·커밋·병합 절차를 수행한다. 기준 이동은 STALE로 기록한다. 현재 제품 브랜치에 자동 반영하지 않는다.

### 변경안 검증과 저장

감사 응답은 `{task_id,status,ecn_items}`다. NO_DEFECT는 빈 목록을, ECN_ISSUED는 실제 변경을 요구한다. 근거는 해당 시도 또는 커밋에 봉인된 코드 줄, 문서 섹션과 줄, 보고 항목 ID로 확인한다. 연산별로 JSON 키 사전조건, 섹션 안의 유일한 원문 치환, 등록한 소스 선언의 교체·구문 검사, 검측 규칙의 정상·위반 표본을 확인한다. 한 항목이라도 무효면 전체를 폐기한다. 모델이 만든 셸 명령은 실행하지 않는다.

호스트가 승격 규칙을 사용할 때는 태스크의 `checks.json`에 `gate_rules`로 추적 중인 JSON 배열 파일을 지정하고 GOST 보호 경로에 등록한다. 규칙 한 건은 `{"id":"no-stub","contains":"DUMMY_VALUE","good":"return value","bad":"return DUMMY_VALUE"}`처럼 선언한다. contains 대신 pattern을 사용하면 길이 256자 이하인 정규식을 시간 제한 안에 검사한다. ECN 검증기는 규칙을 봉인한 실패 후보의 실제 추가 코드에도 실행해 해당 결함을 잡는지 확인한다. 보옌프레드는 승인·반영된 규칙을 다음 배차에서 봉인하고 추가된 코드에 적용한다. 같은 결함이 세 번 누적되면 규칙 승격이 필요하다. 최근 주입 건수 밖의 사건도 센다.

저장 위치는 Git 공용 디렉터리의 `lubyanka/razbor/`다. 관리자는 사건별 확정 기록으로 `razbor-ledger.jsonl`의 불완전한 마지막 기록과 `pending_ecn.json`을 복구한다. 두 처리기가 경쟁할 때 한 프로세스만 쓰며, 종료된 프로세스의 예약은 Git 비교·교체로 회수한다. 기각 사유와 같은 제안의 지문도 보존한다.

### 구조화한 항명

새 원장의 워커는 `status: "ABORT"`, `abort_reason`(TYPE_IMPOSSIBLE, MISSING_DEPENDENCY, AXIOM_CONFLICT, UNDER_SCOPED), `blocking_coord`와 한 줄 `minimal_proof`를 제출한다. `retry`는 UTC 시각이나 대화 기록에 의존하지 않고 현재 시도·잠금·기준 트리의 증거를 결합한다. 직접 import이고 독립 빌드의 해당 좌표 또는 기준 브랜치의 `analysisTools.scopeProof`가 정의 변경 필요성을 입증하면 한 경로를 한 번 확장한다. 원본 범위는 보존한다. 호스트가 JavaScript 어댑터를 선택하면 그 어댑터가 정적 import와 CommonJS require를 해석한다. 다른 언어·별칭은 기준 브랜치의 `analysisTools.imports`가 `{complete,edges:[{to,line}]}`을 반환할 수 있다.

그 밖의 항명은 새 교차 감찰 세션이 좌표와 근거를 심사한다. `VALID_ABORT`는 격리, `FAKE_ABORT`는 폐기와 금지 공리 누적, 감찰 장애는 재시도 가능한 미확정이다. 납품 후보의 보옌프레드·폴리트루크 서명은 별도로 검증한다.

### 완료 태스크의 인터페이스 인계

다음 배차의 `interface-handoff.json`은 최신 채택 커밋과 그 부모 사이의 변경 경로, 공개 선언과 제거된 심볼을 고정한다. 첫 태스크는 빈 인계를 받는다. 함수 본문, 주석, 기본값 식과 실패 후보는 워커에 인계하지 않는다. 호스트 전용 분석을 쓸 때는 호스트의 기준 이미지와 `analysisTools.interfaces` 명령을 등록한다. 표준 입력의 `{tree,path,text}`에 대해 `{symbols:[{name,kind,parameters,returns}]}`를 반환한다. 부가 필드 또는 해석 실패는 배차 오류다.

### 독립 태스크 배차와 재발령

고스플란은 `scope.json`의 태스크별 `depends_on` 배열 또는 원문의 `@depends(TASK-01,TASK-02)`와 실제 파일 접근을 대조한다. 쓰기 범위가 다른 태스크의 읽기·쓰기 범위 또는 추적한 import와 겹치면 선행 관계를 기록한다. 분석할 수 없는 소스에서 명시적인 의존 선언도 없으면 앞선 태스크를 기다린다. 모르는 ID와 순환은 원장 생성 전에 거부한다. 활성 태스크는 한 건이다.

`execute`는 격리 뒤에도 선행 조건을 충족한 작업을 번호순으로 진행한다. 진행 가능한 건이 소진되면 종료 코드 2와 함께 각 작업의 DONE, QUARANTINED, BLOCKED를 보고한다. 격리 건에는 라즈보르 사건·감사·ECN을, 차단 건에는 미완료 선행 ID를 붙인다. 이 상태에서는 전체 기능·병합 검증과 성공 보고를 발급할 수 없다.

수정 지시로 예심과 계획을 승인한 뒤 `gosplan <root> replace <control>`을 실행한다. 변경된 조건과 그 조건에 의존하는 작업을 다시 배차한다. 독립적으로 채택한 작업은 이전 원장의 서명, 채택 순서와 실제 커밋을 대조한 뒤 승계한다.

## 호스트 정책 포트

호스트 루트의 추적된 `gost.json`을 예심과 배차에 쓴다. 지시 폴더에도 같은 이름의 파일을 두면 바이트가 일치해야 한다. 버전 1·2 호스트는 루트에 정책이 없으면 지시 폴더에서 제출할 수 있다. 버전 3과 버전 필드를 생략한 정책은 루트 정본이 필요하다. 아래 예시는 버전 3이다. `검증/계약검사`는 호스트가 소유하는 실행 파일이다.

~~~json
{
  "version": 3,
  "method_locks": [],
  "forbidden_patterns": [
    {"id":"no-placeholder","regex":"TEMP_RESULT","scope_glob":"src/**","reason":"제품 코드에서 임시 반환을 금지한다."}
  ],
  "protected_paths": ["검증/**"],
  "ssot_docs": [],
  "verify_commands": [
    {"id":"contract","cmd":["./검증/계약검사"],"timeout_ms":30000,"required":true}
  ]
}
~~~

- 고스플란은 파일 glob과 독립 검사 파일의 지문을 봉인한다. `ssot_docs`의 각 항목에 `doc_id`, `path`, `governs`, `verified_by`를 기입한다. 문서 상단의 같은 바인딩과 실제 코드 경로를 대조한다. `verified_by`에는 호스트가 등록한 검증 ID를 쓴다.
- 보옌프레드는 허용된 파일·보호 지문을 먼저 검사한다. 각 금지 패턴을 지정한 파일의 추가 줄에 적용한 뒤 검증 명령을 등록 순서로 실행한다. 명령을 하나 이상 필수로 등록한다. 실행한 명령이 실패하거나 시간 초과·실행 불가이면 즉시 반려한다. 판정에는 명령 ID, 종료 코드, 출력 요약을 남긴다. 명령 문자열은 POSIX 셸로 실행하고 인자 배열은 그대로 전달한다.
- 실행기는 봉인한 후보에서 검사한다. 기본 실행기는 호스트가 지정한 로컬 Docker 이미지를 쓴다. 통합 기준의 `lubyanka.json`에서 `verifyAdapter: "macos"`를 선택하면 같은 명령을 macOS 샌드박스에서 실행한다. 후보 파일은 읽기 전용이고 임시 결과는 `$TMPDIR`에 쓴다. 버전 3은 호스트의 `containment.hidden_paths`, `containment.readable_paths`로 추가 경계를 지정할 수 있다. 독립 검증 스크립트와 그 의존 파일은 보호 경로에 등록한다.
- 호스트가 공개 선언·의존성을 인계할 때는 기준 커밋의 `analysisTools.imports`, `analysisTools.interfaces`를 등록한다. JavaScript 분석을 사용할 때만 `analysisAdapter: "javascript"`를 선택한다. 소스 ECN의 선언·구문 검사는 `analysisTools.sourcePatch` 또는 선택한 어댑터가 담당한다. 감찰관과 라즈보르는 기존 증거 및 판정 JSON을 사용한다.

### 0.7에서 옮길 때

기존 정책에서 계속 쓸 코드 패턴은 `forbidden_patterns`로, 사용자 승인이 필요한 경로는 `approval_paths`로 등록한다. 과거 단일 빌드 오류의 국소 수정을 유지하려면 해당 태스크의 `checks.json`에 호스트 컴파일러의 `local_build_pattern`을 지정한다. 호스트 정답지가 시나리오 모드와 증거 종류를 정한다. 보고 문구 검사가 필요한 프로젝트는 `lubyanka.json`의 `reconsiderPhrases`, `recoveryPhrases`에 직접 지정한다.

이미 발령된 0.7 원장은 기존 패키지에서 마치거나, 새 예심과 독립 계획을 승인한 후 `gosplan replace`로 재발령한다. 구버전의 암묵적 판정 조건이 새 코드로 조용히 바뀌지 않도록 진행 중인 구형 배차를 식별한다. 기존 호스트에서 `adopt`를 다시 실행하면 패키지가 그대로 생성했던 브라우저 지침 블록만 제거한다. 사용자가 편집한 블록은 보존한다.

### 0.8.1의 정책 입력과 후보 검측

- 호스트 루트에 `gost.json` 또는 `lubyanka.manifest.json` 하나를 커밋한다. 두 이름 모두 있으면 예심을 중단한다. 지시 폴더에 사본을 제출하면 루트 원본과 바이트가 일치해야 한다. 기존 지시 폴더 전용 프로젝트도 지원한다. 원장 내부 이름은 `gost.json`이다.
- GOST v3 호스트는 통합 기준의 `lubyanka.json`에 `containment.source_paths`를 glob 배열로 등록할 수 있다. 예를 들어 `["spec/**", "views/**"]`는 제품 소스로 쓸 수 있는 범위다. 실제 쓰기는 각 태스크의 `scope.write`에 한정한다. `hidden_paths`, 독립 검측 자료, 보호 경로 및 잠금이 우선한다. 바인딩한 문서는 읽기만 허용한다. 버전 3에서 소스 분류를 생략하면 봉인한 태스크의 읽기·쓰기 경로에 있는 소스는 테스트 디렉터리 이름만으로 차단하지 않는다. 문서 형식을 제품 소스로 쓰려면 source_paths에 지정한다. 범위 밖의 파일에는 기존 분류를 적용한다. 숨김·보호 경로는 항상 먼저 검사한다. 독립 검측 파일과 비규범 자료를 넓은 소스 glob에 포함시킬 때는 숨김·보호 경로도 함께 등록한다.
- `verified_by`는 후보 검측에서 이미 등록된 검증 명령의 ID를 가리킨다. 고스플란의 기준 트리 사전 검증 후 보옌프레드는 후보마다 명령을 등록 순서로 한 번씩 실행한다. 최초 실패에서 ID·종료 코드·출력 요약을 남기고, 관할 문서가 있으면 문서 좌표와 DOC_DRIFT도 남긴다.
- v3의 빌드·오라클·수치 검사는 모두 `verify_commands`에 등록한다. 별도 `checks.json`의 구형 build·oracle·metrics와 섞으면 예심에서 중단한다. 시각 과업의 `visual.command`도 선택한 검증 어댑터에서 실행한다.
- 0.8.0에서 이미 발령된 원장은 당시 버전에서 마치거나 새 예심·승인 뒤 재발령한다. 기존 판정은 발령 당시 정책을 기준으로 보존한다.

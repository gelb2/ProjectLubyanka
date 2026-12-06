# 루비얀카와 샤라시카 실행 절차

`lubyanka` 명령은 Git 저장소에서 계획과 코드 후보를 묶고, Git 후보 스냅샷에서 호스트가 등록한 명령으로 실행한 실측을 정답지로 판정한다. `lubyanka-oracle`은 문서 양식과 JSON 정답지 기입 검사를 제공한다.

## 방법론이 없는 프로젝트에 도입

1. `lubyanka adopt <Git 루트>`로 프로젝트 지침, 정본문서, 자아비판문, 정답지, 설정을 준비한다. 기존 파일을 보존하고 `AGENTS.md`에 작업 절차를 한 번 추가한다. 기존 다른 경로의 정본은 `lubyanka.json`의 `contract`, `oracle`, `selfCritique`, `pathCritiques`로 지정한다.
2. 프로젝트 소유자가 기존 요구의 독립 근거를 확인하고 정본문서의 미기입 표시를 없앤다. 정답지에 기대값과 실행 규칙을 작성하고, 설정에 런타임 설정 `image` 값 `native`, 독립 계획 검토 명령 `reviewPlan`, 단계별 시험 명령을 넣는다. 이 첫 도입 설정과 시험 도구를 프로젝트의 기준 커밋에 보관한다. `reviewPlan`은 프로젝트가 정한 판단 기준으로 `LUBYANKA_PLAN_JSON`의 계획을 검토하고 `{"accepted": true, "reasons": ["선택의 근거"], "coverage": [{"quote":"검토한 사용자 지시 구절","ids":["대응하는 요구 ID"]}]}`를 출력한다. 실제 근거가 빠진 계획은 `false`로 판정한다. 실행기는 기준 커밋의 검토 코드와 명령을 사용한다.
3. 호스트에서 실행할 시험 명령과 도구를 준비하고 런타임 설정 `image` 값을 `native`로 맞춘다. 실행 시 현재 지문 `sha256`을 잠그며, 기존 설정에 사용자 정의 이미지가 남아 있으면 호스트가 기존 도구를 점검한 뒤 `native`로 재등록한다.
4. `lubyanka install-hooks <Git 루트>`는 그 복제본의 Git 훅을 연결한다. 기존 훅은 이어서 실행한다. 통합 브랜치는 `integrationBranch`로 지정한다. 기존 브랜치 이름을 사용한다. 원장은 워커와 감찰 응답을 낸 제공자 실행 파일의 실제 경로와 SHA-256을 `executable`로 기록한다. PATH에 같은 이름의 다른 파일을 두면 기록의 경로와 지문이 달라진다. 생산을 배차하지 않는 배포 브랜치는 `releaseBranch`로 지정하고, 생략하면 `main`이다. 훅은 허용한 통합 브랜치 갱신을 기록한다. 훅을 끄고 통합 브랜치를 옮기면 다음 `begin`이 기록과 현재 커밋을 함께 출력하고 중단한다. 변경을 확인한 뒤 `install-hooks`를 다시 실행하면 현재 커밋을 기준으로 등록한다.

## 설치된 판을 새 판으로 올리기

### 판만 올리는 커밋

이 패키지는 저장소의 릴리스로 공개한다. 각 판의 tarball 주소는 `https://github.com/gelb2/ProjectLubyanka/releases/download/v<새 버전>/lubyanka-oracle-scaffold-<새 버전>.tgz`이고, 저장소가 공개라 받는 데 인증이 필요 없다. 최신 판은 [릴리스 목록](https://github.com/gelb2/ProjectLubyanka/releases/latest)에서 본다. 0.13.10까지는 공식 npm 레지스트리로 공개했다.

훅은 이 패키지의 판만 올리는 커밋을 과업 없이 받는다. 훅을 끄지 않는다.

```sh
git switch -c chore/lubyanka-<새 버전> <통합 브랜치>
npm install --save-dev https://github.com/gelb2/ProjectLubyanka/releases/download/v<새 버전>/lubyanka-oracle-scaffold-<새 버전>.tgz
npm exec -- lubyanka install-hooks "$(git rev-parse --show-toplevel)"
git add package.json package-lock.json
git commit -m "lubyanka-oracle-scaffold <새 버전>"
```

npm 레지스트리의 판(0.13.10 이하)을 쓰던 호스트도 같은 명령으로 옮긴다. `package.json`의 값이 버전 문자열에서 릴리스 주소로 바뀌고, 잠금 파일의 `resolved`가 그 주소로, `integrity`가 그 tarball의 값으로 바뀐다. 이 첫 커밋도 판 올림 커밋이다. 옮긴 뒤에는 레지스트리의 판으로 되돌리는 커밋을 받지 않는다. 호스트의 검사나 정답지가 이 패키지의 판이나 `package.json`의 선언 문자열을 대조한다면 그 검사와 기대값은 판 올림 커밋에 실리지 않는다. 훅은 판 올림 커밋에서 호스트 검사를 실행하지 않으므로 어긋난 채로 통합되고 다음 `verify`에서 드러난다. 판을 올릴 때 [파이프라인이 만들 수 없는 변경](#파이프라인이-만들-수-없는-변경)의 절차로 따로 고친다.

잠금 파일이 `package.json`과 어긋나 있던 호스트에서는 `npm install`이 빠져 있던 다른 항목도 함께 고친다. 그 변경은 판 올림 커밋에 넣을 수 없다. 잠금 파일을 먼저 따로 바로잡거나, 통합 브랜치의 잠금 파일에서 이 패키지 항목과 루트의 판 선언만 npm이 만든 새 값으로 바꾼 뒤 `npm ci`로 설치를 확인한다.

`install-hooks`는 `npm install` 바로 다음에 실행한다. 통합 브랜치의 설정에 새 판이 받지 않는 형식이 있으면 `install-hooks`의 출력 `warnings`에 나온다. 새 판으로 훅을 다시 연결하고 원격 주소와 통합 브랜치의 끝을 기록한다. 0.13.3 이하로 연결한 훅에는 이 기록이 없어, 건너뛰면 병합 뒤의 `git pull --ff-only`가 거부된다. 연결된 작업 트리(`git worktree`)에서 올릴 때는 두 명령을 그 작업 트리에서 실행한다. 훅은 커밋이 다음을 모두 충족하는지 본다. 하나라도 어긋나면 일반 커밋으로 취급해 거부한다.

- 바뀐 파일이 같은 폴더의 `package.json`과 `package-lock.json` 둘뿐이다. 훅은 이전 트리에서 두 파일만 바꿔 다시 만든 트리가 커밋의 트리와 같은지 본다. 파일 모드, 서브모듈 포인터, 빈 폴더가 바뀌어도 다른 변경이다.
- `package.json`에서 이 패키지의 값 하나만 더 높은 판의 공식 릴리스 주소로 바뀌었다. 다른 저장소의 주소, 다른 파일 이름, 주소 뒤에 무언가를 붙인 값은 공식 주소가 아니다. 낮추는 변경과 레지스트리 버전으로 가는 변경은 받지 않는다. 키의 순서가 바뀌어도 다른 변경으로 본다. npm이 저장할 때 정렬하는 의존성 구획 안의 순서는 예외다. 새 `package.json`과 `package-lock.json`은 공백을 빼면 그 내용을 직렬화한 글과 같아야 한다. 같은 키를 두 번 적은 파일은 받지 않는다. 잠금 파일에 설치돼 있던 판이 `package.json`의 이전 판과 다르면 받지 않는다.
- `package-lock.json`에서 이 패키지 항목만 바뀌었다. 항목의 주소는 그 판의 공식 릴리스 tarball이고, `integrity`는 그 tarball의 값과 같고, `bin`·`engines`·`license`는 그 tarball 안의 `package.json`과 같다. `scripts`, `link`처럼 거기에 없는 필드가 있거나 `dev` 같은 표시가 이전 항목과 다르면 거부한다. 훅이 공식 주소에서 tarball을 받아 대조한다. 받지 못하면 거부한다.

배포 브랜치가 통합 브랜치와 다른 브랜치이면 그 배포 브랜치에서는 받지 않는다. 통합 브랜치를 포함한 그 밖의 브랜치에서는 받는다. 훅은 `git replace`로 바꿔 보이게 한 객체를 따르지 않고 커밋이 실제로 가진 트리를 읽는다. 원격이 있는 호스트는 이 브랜치를 풀 리퀘스트로 병합하고 로컬 통합 브랜치에서 `git pull --ff-only`, `npm ci`, `npm exec -- lubyanka install-hooks <Git 루트>`를 차례로 실행한다. 다른 작업 트리에서 올렸다면 주 작업 사본의 `node_modules`는 아직 옛 판이다. 받기 전에 주 작업 사본에서 `npm install --no-save <새 판의 릴리스 주소>`와 `install-hooks`를 먼저 실행한다. 잠금 파일이 npm 형식(lockfileVersion 2 또는 3)이 아니거나 설정 변경이 함께 필요한 갱신은 아래 절차를 쓴다.

### 설정을 함께 바꾸는 판 올림

훅은 파이프라인이 만든 후보 커밋만 받는다. 설정을 함께 바꾸는 판 올림 커밋은 파이프라인 밖에서 관리자가 만든다. 연결된 훅의 판과 무관하게 같은 순서를 쓴다. 사용자가 갱신을 지시한 경우에 한다. 훅 래퍼는 `node_modules`의 패키지를 실행하므로, 옛 판에서 올릴 때도 `npm install` 뒤에는 새 판의 훅이 적용되어 위의 커밋으로 올릴 수 있다.

1. 통합 브랜치에서 갱신 브랜치를 만든다. 작업 트리가 깨끗한지 `git status --short`로 확인한다.
2. `npm install --save-dev <새 판의 릴리스 주소>`를 실행한다. `lubyanka.json`의 `image`를 `native`로 두고 시험 명령 경로를 새 판에 맞춘다. 훅 래퍼는 `node_modules`의 패키지를 실행하므로 이 시점부터 새 판의 검사가 적용된다.
3. `npm exec -- lubyanka install-hooks <Git 루트>`를 실행한다. 새 판의 훅이 연결되고 현재 통합 커밋과 원격 주소가 기록된다.
4. 바뀐 파일이 `package.json`, `package-lock.json`, `lubyanka.json`과 그에 딸린 설정뿐인지 `git diff --stat`으로 확인한다. 잠금 파일의 `resolved`가 공식 릴리스 주소인지, `integrity`가 릴리스에 적힌 값과 같은지 대조한다.
5. 이 커밋 한 번만 훅을 끈다: `git -c core.hooksPath=/dev/null commit`.
6. 원격이 있는 호스트는 갱신 브랜치를 올려 풀 리퀘스트로 통합 브랜치에 병합하고, 로컬 통합 브랜치에서 `git pull --ff-only`를 실행한다. 훅이 원격의 커밋임을 확인하고 받는다. 원격이 없는 호스트는 관리자가 `git -c core.hooksPath=/dev/null merge --ff-only <갱신 브랜치>`로 통합 브랜치에 반영한 뒤 `install-hooks`를 다시 실행해 기준을 등록한다.
7. `npm ci`를 실행한다. `methodAudit`을 등록한 호스트는 `lubyanka audit <Git 루트>`로 문서·정답지 검산을 다시 확인한다.

제품 코드 변경은 이 절차로 만들지 않는다. 새 판의 파이프라인으로 만든다.

### 파이프라인이 만들 수 없는 변경

워커는 과업의 `scope.write`에 든 일반 파일을 쓴다. 문서(`.md`, `.mdx`, `.rst`, `.adoc`, `.txt`, README·CHANGELOG·LICENSE)와 시험 파일(`tests/`, `__tests__/`, `*.test.*`, `*.spec.*` 등)은 이름으로 분류해 닫아 둔다. 예외가 하나 있다. `verify_commands`를 둔 정책(GOST v3)에서 `containment.source_paths`를 정의하지 않은 호스트는 `scope.write`에 명시한 시험 파일을 승인 없이 쓴다. 이름으로 닫힌 문서나 시험 파일을 과업으로 쓰는 길은 둘이다.

- **과업마다 사용자가 연다.** 쓰기 범위에 그런 경로가 있으면 예심이 거부하지 않고 그 목록을 `openings`로 올린다. 사용자가 승인하면 그 과업에만 열리고 같은 지시의 다른 과업과 다음 지시에는 이어지지 않는다. 정책의 종류와 무관하게 쓸 수 있다. 승인 방법은 [개발 지시 예심](#개발-지시-예심)에 있다.
- **호스트가 모든 과업에 연다.** `verify_commands`를 둔 정책(GOST v3)의 호스트는 통합 브랜치의 `lubyanka.json`에서 `containment.source_paths`에 경로를 등록한다. 이 목록을 정의하면 목록에 든 경로만 제품 소스가 되므로 코드 경로도 함께 등록한다.

어느 길로 열렸든 변경은 코드와 같은 검측을 받는다. 독립 감찰은 그 과업의 쓰기 범위에 든 문서·시험 경로의 목록을 받는다. 지시가 요구한 것보다 시험을 느슨하게 고치거나 건너뛰거나 지운 변경은 `CHEAT`로, 열린 문서에서 지시가 요구하지 않은 구절을 고친 변경은 `OVERREACH`로 반려한다.

0.14.4부터는 어느 폴더에 있든 에이전트 지침 파일(`AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`)과 호스트 계약 문서를 과업으로 고칠 수 있다. 과업의 쓰기 범위에 그 경로를 넣으면 예심의 정찰이 정확한 전후 문구를 내며, 지시가 문구를 정해 두었으면 그 문구가, 아니면 정찰이 쓴 문구가 변경안이 되어 사용자가 경로와 최종 본문의 지문을 적어 승인한다(승인 방법은 "개발 지시 예심" 절). `AGENTS.md`의 변경안은 관리 표시 `<!-- lubyanka-managed -->`를 정확히 한 번 담고 기준 커밋에 있던 패키지 기본 블록을 그대로 둬야 하며, 계약 문서는 비면 안 되고 어긋난 변경안은 예심이 거부한다. 제어기가 승인 본문을 후보에 적용하고 워커는 그 파일을 쓰지 않고 읽기만 하며, 검측은 후보의 바이트를 승인 본문과 대조하고 감찰은 사용자가 승인한 본문의 줄을 반려 근거로 삼지 못한다. 고치는 파일이 판정에 쓰는 계약이면 그 과업은 배차 시점의 옛 본문으로 판정받고, 같은 지시의 다음 과업부터 새 본문을 받는다. 과업이 착수 때 기록한 지문은 검측과 감찰을 통과한 후보가 작업 브랜치에 반영된 직후 승인된 경로만 다시 기록되며, `task.json`의 `rehashed`에 커밋과 전후 값이 남는다. 승인 밖에서 손으로 고친 지침 파일과 훅을 거친 직접 커밋은 전과 같이 거부된다. 기능 브랜치를 통합 브랜치에 병합하기 전에 같은 작업 사본을 통합 브랜치로 바꿔 파이프라인 명령을 실행하면 지문이 달라 거부되므로 병합한 뒤에 실행한다.

이름 말고 다른 이유로 닫힌 경로는 사용자 승인으로도 열리지 않는다. 설정·정책 파일, 자격 증명과 내부 기록 경로, 독립 검사 자료(`checkSources` 등에 선언만 하고 아직 저장소에 없는 파일도 포함), `containment.hidden_paths`와 `protected_paths`의 경로, 바인딩한 문서가 그렇다. 검사 명령의 인자가 경로로 적혀 있고(`.`이나 `/`가 든 인자) 확장자가 있는 문서·시험 파일 이름이면, 그 파일이 저장소에 생기기 전부터 검사 자료로 닫힌다. 폴더를 가리키는 인자는 닫지 않는다. 0.14.1에서 그런 경로를 쓰기 범위에 두고 진행 중이던 과업은 0.14.2에서 거부되므로 범위를 고쳐 다시 발령한다. `source_paths`를 정의한 호스트에서는 문서도 시험 파일도 아닌 목록 밖 경로도 열리지 않는다. 예심에서 승인해 제어기가 적용하는 제품 문서(`productDocuments`와 `docs/behavior/` 아래의 문서)는 이와 무관하게 과업에 포함된다.

다음 변경은 워커가 만들 수 없고 훅도 받지 않는다.

- `lubyanka.json`, `gost.json` 같은 설정 파일
- 자아비판문과 정답지. `source_paths`에 등록해도 쓰기 범위에서 거부된다
- 에이전트 지침 파일과 호스트 계약 문서를 과업 밖에서 고치는 변경. 이 문서들은 위의 승인 절차로 과업에서 고치는 것이 먼저이고, 아래 절차는 대비책으로 남는다
- `checkSources`에 등록한 검사기와 그 밖의 독립 검사 자료
- 서브모듈 포인터

이런 변경은 사용자가 지시한 경우에 관리자가 위 절차의 4~6단계로 커밋한다. 변경을 그 일 하나로 한정한 브랜치를 만들고, `git diff --stat`으로 범위를 확인하고, 그 커밋 한 번만 `git -c core.hooksPath=/dev/null commit`으로 만든 뒤, 풀 리퀘스트 병합과 `git pull --ff-only`로 통합 브랜치에 받는다. 받은 뒤 `install-hooks`를 다시 실행한다. 진행 중인 과업이 있으면 먼저 끝내거나 닫는다. 필수 문서가 바뀌면 진행 중인 과업은 다음 단계에서 거부된다. 함께 바뀌어야 검사가 통과하는 파일은 한 커밋에 묶는다. 검사기와 그것이 읽는 정답지 기대값이 그렇다. 제품 코드와 그 일과 무관한 변경은 섞지 않는다.

## 원격과 로컬 브랜치

훅은 통합 브랜치와 배포 브랜치가 받는 커밋을 다음으로 제한한다. 브랜치 이름은 통합 브랜치에 커밋된 `lubyanka.json`에서 읽는다.

| 브랜치 | 받는 커밋 |
| --- | --- |
| 통합 브랜치 | 검증한 병합 후보. 또는 원격의 같은 브랜치가 지금 가진 커밋으로의 fast-forward |
| 그 밖의 브랜치 | 파이프라인이 만든 후보. 또는 원격의 같은 브랜치가 지금 가진 커밋으로의 fast-forward |
| 배포 브랜치(`releaseBranch`) | 통합 브랜치에 반영된 커밋으로의 fast-forward. 그 커밋을 두 번째 부모로 하고 트리가 같은 병합 커밋. 또는 원격 배포 브랜치가 지금 가진 커밋으로의 fast-forward |

원격의 커밋은 훅이 `git ls-remote`로 원격에 직접 묻는다. 로컬의 원격 추적 참조는 근거로 쓰지 않는다. 원격 주소는 `install-hooks`가 기록한다. 주소를 바꾸거나 원격을 새로 추가하면 `install-hooks`를 다시 실행한다. 원격에 닿지 못하면 갱신을 거부한다. 기록한 주소를 다른 저장소로 바꿔 보내는 `url.<주소>.insteadOf` 규칙이 있어도 거부한다.

배포 브랜치를 지웠다가 다시 만들 때도 같은 규칙을 적용한다. 통합 브랜치에 반영된 커밋이나 원격 배포 브랜치가 가진 커밋에서만 만들 수 있고, 다른 브랜치를 가리키는 심볼릭 참조로 바꿀 수 없다. 훅은 `git replace`의 대체 참조와 `info/grafts`의 접붙임을 따르지 않고 저장소가 실제로 가진 객체와 조상 관계를 읽는다.

Git은 브랜치 복사(`git branch -c`, `-C`)에서 이 훅을 부르지 않고, 이름 바꾸기에서는 옛 이름의 삭제만 알린다. 훅은 통합·배포 브랜치에서 받아들인 끝 커밋을 기록해 두고, 기록에 없는 끝을 만나면 그 브랜치의 push, 다음 갱신, 다음 `begin`을 거부한다. 통합 브랜치의 끝이 기록에 없으면 훅은 아무것도 판정하지 않는다. 배포 브랜치의 이름과 배포 브랜치가 받을 수 있는 커밋이 모두 통합 브랜치에서 나오기 때문이다. 이때는 다른 브랜치의 생성·갱신·push도 거부한다. 변경 내용을 확인한 뒤 `install-hooks`로 기준을 다시 등록한다. 배포 브랜치의 기록은 0.13.8의 `install-hooks`부터 남으므로 이전 판으로 연결한 복제본은 `install-hooks`를 다시 실행한다. 기록은 작업 사본들이 함께 쓴다. 이전 판이 설치된 작업 사본의 훅이 받은 갱신은 기록되지 않으므로 모든 작업 사본을 같은 판으로 올린다. 원격의 통합·배포 브랜치는 원격 쪽 브랜치 보호로 함께 지킨다.

원격의 통합·배포 브랜치에는 로컬의 같은 브랜치만 올릴 수 있다. `git push origin <다른 커밋>:<통합 브랜치>`는 pre-push 훅이 거부한다. 이 훅은 0.13.4의 `install-hooks`부터 연결되므로 이전 판으로 연결한 복제본은 `install-hooks`를 다시 실행한다.

훅이 fast-forward를 거부하면 Git이 병합 내용을 인덱스와 작업 트리에 남긴다. 다른 변경이 없으면 `git reset --hard HEAD`로 되돌린다. `git push --no-verify`와 `git -c core.hooksPath=...`는 훅을 거치지 않는다. 원격 통합 브랜치는 호스트의 원격 보호 규칙으로 지킨다.

## 열린 과업과 세션 종료

`begin`만 하고 예심·계획·원장이 없는 과업은 정산할 것이 없다. 다음 `begin`이 그 자리를 대신한다. 워커의 실행 불가 주장을 독립 감찰이 인정해(`VALID_ABORT`) 격리된 원장은 끝난 것으로 본다. 다른 지시로 `begin`한 뒤 `gosplan prepare`를 실행하면 과업 수와 무관하게 새 원장이 열리고 이전 원장은 `supersedes`로 남는다. 교정·재시도 횟수를 다 써서 격리된 원장은 끝나지 않았다. 원문 뒤에 내용을 이어 쓴 지시로 `gosplan prepare`를 실행하거나, 같은 과업 수의 고친 지시로 `gosplan replace`를 실행한다. 격리된 과업이 쓰려던 파일을 통합 브랜치의 이력이 이미 바꿨다면 그 지시는 다른 경로로 처리된 것으로 본다. 원격에서 병합한 변경을 받은 경우가 그렇다. 이때는 통합 브랜치의 끝에서 만든 브랜치에서 다른 지시로 `begin`한 뒤 `gosplan prepare`를 실행하면 새 원장이 열리고 이전 원장은 `supersedes`로 남는다. 새 원장의 `settledElsewhere`에는 과업마다 바뀐 파일이, 파일마다 그 파일을 바꾼 커밋(최근 20개까지)이 남는다. 쓰려던 파일이 그대로인 채 지시만 포기한 경우는 열리지 않는다. 에이전트와 파이프라인은 격리된 지시를 스스로 닫지 못한다. 독립 감찰이 인정한 실행 불가 주장(`VALID_ABORT`)이 있거나 위처럼 다른 경로로 반영된 경우에만 다른 지시가 새 원장을 열 수 있다. 그 밖에는 격리된 지시가 계속된다. 그 지시의 브랜치가 남아 있으면 위의 두 방법을 쓴다. 재발령은 그 브랜치에서, 이어 쓴 지시는 그 브랜치의 끝을 포함한 통합 브랜치의 끝에서 만든 다른 브랜치에서 한다. 브랜치가 이미 지워졌으면 통합 브랜치의 끝에서 다른 이름으로 만든 브랜치에서 같은 지시로 `begin`하고, 예심과 계획을 다시 거쳐 `gosplan prepare`를 실행한다. 이 경로는 원문 그대로(끝의 공백 차이는 무시)이거나 원문 다음 줄부터 내용을 이어 쓴 지시만 받고, 새 원장에 `reissued`와 `supersedes`가 남는다. 쓰려던 파일이 그 사이 통합 브랜치에서 바뀌었으면 `settledElsewhere`도 함께 남는다. 통합 브랜치의 끝이 아닌 커밋에서는 열리지 않는다. 사용자는 세션이 시작한 과업을 그 세션에 `취소 <과업 UUID> <이유>` 또는 `cancel <과업 UUID> <이유>`를 보내 직접 닫을 수 있다. 이유는 취소 영수증의 `reason`에 남는다. 이유가 없거나 형식이 맞지 않는 취소 문장은 새 지시로 받지 않고 형식을 알려 주며 거부한다. 세션이 시작한 과업이 격리되면 그 세션의 `begin`은 같은 과업을 돌려준다. 사용자가 이유를 적어 취소한 뒤 지시를 다시 보내면 새 과업이 열린다. 이 취소는 세션이 연 과업에만 있고 명령줄로 시작한 과업에는 없다. 명령줄은 에이전트가 부르므로 사용자의 결정과 에이전트의 포기를 가를 수 없다. 격리된 지시가 지시대로 만들면 틀린 결과를 낸다는 것을 확인하면 그 반례를 원문 다음 줄부터 이어 쓴 지시로 다시 발령한다. 이어 쓴 조건으로 옳은 결과가 나오게 되면 구현으로 진행한다. 그대로는 이룰 수 없는 지시는 워커가 실행 불가를 보고하고 독립 감찰이 인정하면(`VALID_ABORT`) 끝난다. 워커의 실행 불가 보고는 기준 커밋에 있고 워커가 읽을 수 있는 파일의 줄이나 예심 결정을 가리켜야 하므로, 반례를 보여 주는 파일을 읽기 범위에 넣는다. 원장에 끝나지 않은 과업이 있으면 `execute`로 이어 가거나, 지시를 고쳐 `gosplan replace`로 재발령하거나, 실행 예약이 죽은 경우 `recover`로 격리한 뒤 `finish failure`로 보고한다.

세션의 Stop 훅은 그 세션이 연 과업이 끝나지 않았을 때만 턴 종료를 막는다. 과업을 시작하지 않은 세션은 그대로 끝난다. 이때 `session-run`은 영수증이 없으므로 `ILLEGAL_HALT`로 보고한다. 과업과 원장에 변화가 없는 거부가 세 번 이어지면 훅은 턴을 끝내고 `illegal-halt.json`에 `released`를 남긴다. 과업은 열린 채 남는다. 사용자가 취소한 과업은 닫힌 것으로 보아 그 세션의 다음 턴을 막지 않는다.

## 증거 보관과 계획 검토 기록

`verify`와 `finish`는 증거, 종료 보고, 작업 검토 파일의 사본을 공용 Git 디렉터리의 `lubyanka/archive/<과업 ID>/`에 둔다. 연결된 작업 트리를 지워도 사본은 남는다. `verify`의 출력은 사본 경로를 `archive`로 알린다.

계획 검토기의 `coverage`가 어떤 구절에도 연결하지 않은 요구 ID는 `verify plan` 출력의 `unlinkedRequirements`와 증거의 `planReview.unlinked`에 남는다. 이번 지시와 무관한 상시 요구는 연결되지 않을 수 있어 기본은 통과다. 통합 기준 `lubyanka.json`에 `"strictPlanCoverage": true`를 두면 연결되지 않은 요구가 있는 계획을 거부한다.

## 지시 원문에 적을 것

워커는 지시 원문의 해당 구간, 그 구간에 걸린 예심 결정, 승인한 제품 문서, 범위의 파일을 받는다. 계획의 결정(`plan`의 `decisions`)과 이전 대화는 받지 않는다. 무엇을 어떤 파일에서 어떻게 바꿀지와 지켜야 할 조건을 지시 원문에 적는다. "다시 시작해라", "아까 말한 대로 고쳐라"처럼 원문만으로 할 일을 알 수 없는 지시는 워커가 실행 불가로 답해 격리된다.

검측은 호스트가 등록한 검사만 실행한다. 과업의 `checks.json`에 적은 빌드·관측 명령과 단계별 `checks`가 등록한 검사에 해당한다. 호스트가 로컬에서 따로 대조해 확인하던 조건은 검사로 등록해야 검측이 본다. 등록하지 않은 조건은 검측과 감찰을 통과한 후보에서도 어긋날 수 있다.

## 개발 지시 예심

1. `lubyanka begin <루트> <원문>` 후 `lubyanka intake <루트> scan <지시 폴더>`를 실행한다. 종료 코드 2면 질문과 구간 구분을 살피고 답할 수 있다. `intake <루트> status`로 같은 결과를 다시 읽는다.
2. 답변 파일에 응답의 `digest`와 `decision`을 넣는다. 기본값 승인에는 `{"approveDefaults":true}`, 개별 응답에는 `{"answers":{"Q1":"B","Q2":{"text":"직접 정한 값"}}}`를 사용한다. `lubyanka intake <루트> approve <답변 파일>`로 확정한다. 확대 검사 대상(`intake.json`의 `kind`가 `change`가 아니거나, 둘 이상의 파일을 쓰거나, 새 경로를 만드는 지시)에서 다시 정찰해도 정할 것을 찾지 못하면 예심은 실패하지 않고 종료 코드 2로 대기하며 응답에 `"reason":"NO_ASSUMPTIONS"`가 붙는다. 지시가 내용을 다 정해 둔 경우가 그렇다. 사용자가 지시 원문대로 진행하라고 승인하면 `{"approveUnassumed":true}`로 확정한다. `approveDefaults`나 빈 `answers`는 이 승인을 대신하지 않는다. 쓰기 범위에 이름으로 닫힌 문서나 시험 파일이 있으면 응답의 `record.openings`에 과업별 경로와 종류가 실린다(`{"TASK-01":[{"path":"NOTES.md","kind":"document"}]}`). 질문이 없어도 예심은 종료 코드 2로 대기한다. 사용자가 여는 것을 승인하면 답변 파일에 `"open"`을 더해, 모든 과업의 경로를 모아 중복을 없애고 정렬한 문자열 배열을 적는다. `decision`은 열 경로가 없을 때와 같다. 질문이 없으면 `{"digest":"…","decision":{"approveDefaults":true},"open":["NOTES.md"]}`, `NO_ASSUMPTIONS`이면 `"decision":{"approveUnassumed":true}`, 질문이 있으면 `"decision":{"answers":{…}}`다. `open`이 그 배열과 다르거나 없으면 거부되고, 열 경로가 없는 예심에 `open`을 적어도 거부된다. 승인된 전체 목록은 원장 입력(`openings.json`)에, 과업마다 그 과업의 경로만 과업 잠금(`opened.json`)에 봉인된다. 세션에서 이 예심은 정찰한 턴과, 그 뒤 승인이 아닌 사용자 메시지가 온 턴을 사용자 입력 요청으로 끝낸다. 에이전트가 `approve`를 호출했는지와 무관하다. 정찰 뒤에 온 사용자의 메시지가 `승인` 또는 `approve`(대소문자 무관, 끝 마침표 허용)인 턴에 에이전트의 `approve` 호출이 봉인한다. 정찰과 같은 제출에서의 호출과 다른 문장 뒤의 호출은 거부되고 예심은 계속 대기한다. 한 번 사용자 응답을 기다린 과업은 다시 정찰해 질문이 없어져도 같은 방식의 사용자 승인이 있어야 봉인된다. 경로를 여는 예심도 세션에서 사용자의 메시지를 기다린다. 이때 승인은 여는 경로를 직접 적어야 한다. `승인`(또는 `approve`) 뒤에 열 경로를 빠짐없이 띄어 적는다(`승인 NOTES.md a.test.cjs`). 에이전트가 경로를 일부만 알려도 사용자가 적지 않은 경로는 열리지 않는다. 질문이 있으면 답 뒤에 쉼표로 이어 한 메시지로 보낸다(`Q1 B, 승인 NOTES.md`, 기본값이면 `승인, 승인 NOTES.md`). `NO_ASSUMPTIONS`와 겹치면 이 한 번의 승인이 둘을 함께 승인한다. 경로는 적힌 그대로 대조하므로 공백이나 쉼표가 든 경로도 그대로 적는다. 세션의 MCP `workflow` 도구는 `approve` 동작에 입력 자료(`data`)를 받지 않고, 실어 보내면 거부한다. CLI의 `intake approve`는 답변 파일을 쓴 쪽이 사용자의 승인을 옮겨 적었다고 본다. 승인을 사용자의 메시지에 묶는 것은 세션뿐이다. `CHANGELOG` 같은 이력 문서를 후보와 함께 내려면 그 과업의 쓰기 범위에 넣고 여는 승인을 받는다. 정산한 후보 위에 이력 문서를 따로 커밋하면 후보와 달라진다. 정산한 후보와 달라지면 `verify feature`가 `완료한 원장과 제품 시험 후보가 다릅니다`로 거부한다. 쓰기 범위에 지침 파일이나 계약 문서가 있으면 응답의 `record.amendments`에 과업별로 경로(`path`), 최종 본문(`text`), 그 `sha256`, 문구가 지시 원문에 그대로 있는지(`verbatim`)가 실린다(예: `{"TASK-01":[{"path":"AGENTS.md","text":"…","sha256":"3f9a…","verbatim":true}]}`). 질문이 없어도 예심은 종료 코드 2로 대기한다. 승인 토큰은 `경로@sha256의 앞 16자`다(예: `AGENTS.md@3f9a0c1d2e4b5a69`). 답변 파일에 `"amend"`를 더해 모든 과업의 토큰을 모아 중복을 없애고 정렬한 문자열 배열을 적으며, 그 배열과 다르거나 없으면 거부되고 변경 대상이 없는 예심에 `amend`를 적어도 거부된다. 질문에 기본값이 아닌 답을 하면 정찰이 변경안을 다시 쓰고 승인은 봉인하지 않은 채 응답에 `"reason":"AMENDMENT_RESCOUTED"`가 붙으므로 새 토큰으로 한 번 더 승인한다. 세션에서는 `승인` 뒤에 여는 경로와 토큰을 빠짐없이 띄어 적고(예: `승인 NOTES.md AGENTS.md@3f9a0c1d2e4b5a69`), 질문이 있으면 답 뒤에 적으며(예: `Q1 B, 승인 AGENTS.md@3f9a0c1d2e4b5a69`), `승인` 한마디는 봉인하지 않는다. 승인된 전체 목록은 원장 입력(`amendments.json`)에, 과업마다 그 과업의 것만 과업 잠금(`amended.json`)에 봉인된다. 명령줄의 승인은 사용자에게 묶이지 않고 세션만 사용자의 메시지에 묶는다. 에이전트가 지문과 다른 본문을 사용자에게 보여 주는 것은 막지 못하므로 승인 전에 응답의 `text`를 직접 확인한다.
3. `plan`과 `verify plan`을 통과하면 같은 기능 브랜치에서 `lubyanka execute <루트> <지시 폴더>`를 실행한다. 사용자 원문·기준 커밋·예심 답변·파일 범위·계획 영수증이 일치해야 한다. 질문·점검 전용 `begin --kind answer`는 개발 워커를 배차할 수 없다.

제품 문서는 개발 지시를 받은 예심에서 함께 준비한다. 기존 제품 안내서는 `productDocuments`에 관할 코드를 등록한다. 어느 제품 문서도 관할하지 않는 쓰기 파일에는 동작 문서를 자동으로 배정한다. 폴더는 `docs/behavior`이고 `lubyanka.json`의 `behaviorDocuments`로 바꾼다. 정책의 보호 경로나 숨김 경로가 그 폴더를 덮으면 그런 과업이 예심에서 거부되며, `install-hooks`가 미리 경고한다. 제품 문서의 줄은 이 과업에서 승인한 변경이 놓인 구간 안에 있을 때만 감찰의 반려 근거가 된다. 문서의 그 밖의 구절에서 본 불일치는 판정 기록의 `noted`에 남는다. [문서 변경·코드 변경·최종 검증](pipeline.md#사용자-지시와-제품-문서의-동시-검증)

## 정답지와 시험 입력

기본 필드와 함께 `phases`로 요구를 `plan`, `feature`, `merge`에 연결한다. 생략하면 `feature`와 `merge`에 연결된다. 각 단계의 명령 배열은 해당 단계에 등록된 요구 ID를 키로 하는 JSON 객체를 표준 출력에 쓴다. 명령이 여러 개면 각각 격리 실행하고, 중복·미등록 ID나 관측 누락은 통과를 막는다.

| 비교 방식 | 정답지의 `assertion` | 관측 |
| --- | --- | --- |
| `exact` | `{"expected": 값}` | JSON 값 |
| `range` | `{"min": 1, "max": 2}`. 하나만 써도 된다. | 유한한 숫자 |
| `invariant` | 관측 조건을 `expectedOrRule`에 기입한다. | 정확히 `true`여야 한다. |
| `relation` | `{"operator": "lte"}`. `eq`, `lte`, `gte`, `lt`, `gt`를 지원한다. | 비교할 왼쪽·오른쪽 값의 배열 |
| `manual` | 확인 조건을 `expectedOrRule`에 기입한다. | 자동 판정에서 미판정으로 남긴다. |

예를 들어 설정의 `checks.plan`은 `[["node", "tests/check-plan.mjs"]]`처럼 쓴다. 정답지의 기대값은 사용자 지시나 독립 출처에서 결정한다. 후보 코드의 출력은 관측값으로만 사용한다. 동시 실행 요구는 병합 단계 명령 안에서 실제로 동시에 실행한다.

## 업무 시작과 종료

1. 사용자 원문을 파일로 보관하고 `lubyanka begin <Git 루트> <지시 파일>`을 실행한다. 출력한 자아비판문 전문, 정본문서와 정답지를 실제 작업 문맥에 넣는다. 질문이나 비개발 검증은 `--kind answer`를 사용한다.
2. 계획 JSON에는 사용자 원문 `instruction`과 `decisions`를 적는다. 결정마다 요구 ID `id`, 자아비판문 `path`와 원문 `quote`, 바뀐 `decision`, `reason`, 결과가 계획을 뒤집는 조건 `falsifier`를 쓴다. `lubyanka plan <루트> <계획.json>`으로 문서·계획 연결을 확인하고 개발 지시의 기준 커밋과 같은 트리에서 `lubyanka verify <루트> plan`을 실행한다. 호스트는 `lubyanka permit <루트> <작업 ID>`의 허용 응답을 확인한 뒤 본 작업 도구를 연다.
3. 제어 계층이 계획을 검증하고 원장을 준비하면 연결된 사본에서 `lubyanka execute <작업 사본>`으로 각 항목의 후보를 만들고 독립 검측·감찰을 거쳐 반영한다. 종료 코드 2와 `partial`이 나오면 결과에서 격리된 작업, 차단된 선행 ID, 독립적으로 완료한 커밋을 확인한다. `lubyanka verify <루트> feature`로 마지막 후보의 제품 시나리오를 실행한다. `lubyanka verify <루트> merge <기능 브랜치>`로 통합 후보를 검사한 뒤 병합한다. 완료 보고에는 계획과 같은 지시의 네 단계 원장과 실제 제품 증거가 필요하다. [지시 폴더 형식](pipeline.md)
4. 두 문서의 변경·유지와 근거를 `begin`이 출력한 `reviewPath`에 적는다. 정본을 갱신한 경우 같은 지시로 `begin --resume`을 실행하면 기존 문서 변경의 비교 지점이 보존된다. 최신 전문을 읽고 계획과 시험을 다시 거친다. `lubyanka finish <루트> <plan|feature|merge>`는 보고 범위의 시험과 변경 기록을 함께 확인한다.
5. 필수 시험이 실패하거나 미판정이면 그 시도의 통과 기록을 폐기한다. 원본 관측을 남기고 같은 사용자 지시로 `begin --resume`부터 다시 시작한다. 실제로 실행한 이전 실패를 보고해야 하면 최신 전문을 읽고 검토 파일을 작성한 뒤 `lubyanka finish <루트> failure`를 실행한다.

`lubyanka judge <정답지.json> <단계> <실측.json>`과 npm의 `evaluateOracle` API는 구조와 값을 판정한다. Git이나 별도 격리 도구 없이 사용할 수 있다.

## 적용 범위

네이티브 시험은 호환 키 `image`를 `native`로 두고 실행 시점의 현재 `sha256` 지문을 잠근 뒤, 파일과 네트워크 범위를 제한해 Git 후보 스냅샷에서 호스트가 등록한 명령을 실행한다. 실행에 쓴 임시 디렉터리는 시험이 끝나면 폐기한다. 배포용 제외·치환 속성은 시험 내용에 적용하지 않는다. 트리에 실행 내용이 없는 Git 서브모듈은 미통과다. 명령과 정답지는 프로젝트 소유자가 검증한 입력을 사용한다. 시험 기록은 복제본의 Git 관리 영역에 보관한다.

macOS 검사에서 추가 도구를 읽어야 하면 호스트 기준 커밋의 `lubyanka.json`에 `verifyTools` 배열을 등록한다. 각 항목은 `{"directory": "<절대 경로>"}` 객체다. 경로만 적은 문자열은 받지 않는다. 디렉터리는 `/Applications`, `/Library/Developer`, `/opt`, `/usr/local`, `/usr/lib`, `~/Library/Caches`, `~/.cache` 가운데 하나의 두 단계 이상 아래에 있는 설치 위치여야 한다. 등록한 디렉터리는 격리해 실행하는 모든 명령이 읽는다. GOST 검증 명령, 단계별 `checks` 명령, 과업별 `checks.json`의 빌드·관측 명령, 계획·종료·시나리오·자아비판 검토기와 `recoveryReport` 수집기가 여기에 든다. 의존성 사본을 등록한 호스트는 검사 명령 안에서 `ln -s <등록 디렉터리>/node_modules node_modules`로 스냅샷에 연결한다. 검사 프로세스에는 `HOME`·`TMPDIR`·`PATH`만 전달된다. `PATH`에는 `node`, `npm`, `npx`와 시스템 경로(`/usr/bin`, `/bin`, `/usr/sbin`, `/sbin`)만 있다. `HOME`과 `TMPDIR`은 실행마다 새로 만든 빈 폴더다. 명령의 시간 한도는 120초이고 `checkTimeoutMs`(1000~3600000)로 바꾼다. 두 설정은 통합 기준 커밋의 값을 쓰며, 후보에서 바꾼 값은 병합 뒤에 적용된다. 과업별 `checks.json`의 명령에는 그 과업을 발령할 때의 기준 커밋 값이 고정된다. 발령한 뒤에 설정을 바꿔도 진행 중인 과업에는 적용되지 않는다. 예를 들어 Swift SDK 시험은 `[{"directory":"/Applications/Xcode.app/Contents/Developer"}]`를 쓴다. 일반 셸·수치 시험은 기본 설정으로 실행한다. 실행기는 등록한 설치 디렉터리를 추가로 읽으며, 저장소나 임시 후보와 겹치는 경로는 거부한다. 헤드리스 브라우저만 `capability` 값 `headless-browser`를 지정한다. 봉인 대상은 디렉터리 경로와 `capability`다.

이 CLI는 지정한 문서 전문을 전달하고 계획의 원문 인용, 요구 누락, 실제 시험 결과를 판정한다. 프로젝트의 독립 검토기가 실제 논증에 근거해 90% 기준을 판정한다. 이 CLI는 점수나 문장 일치 수를 계산하지 않는다. AI가 전문을 이해했는지는 실제 적용과 검증 결과를 대조해 확인한다. Git 훅을 설치한 복제본에서 기존 기능 브랜치의 커밋·통합 브랜치 갱신을 검사한다. 현재는 저장소 루트에서 한 시도씩 실행하고 검증한 한 부모 기능 커밋을 병합한다. 원격에서 이미 다른 복제본이 만든 커밋과 병합을 차단하려면 서버의 필수 검사와 보호 브랜치에 연결한다. 로컬 Git 설정을 바꿀 수 있는 환경은 별도의 신뢰 경계다. 관리 CLI에 연결되지 않은 채팅의 출력은 해당 실행 환경의 제어가 필요하다.

## 0.2 종료 검증 도입

통합 브랜치에서 정답지의 모든 실행 요구에 `reportCases`를 등록한다. 각 키는 그 요구의 조건이나 동선이고 배열에는 독립 검토기가 검사할 증거 종류를 넣는다. 일반·자료 누락·오류·복구를 하나의 관측으로 대체하기 어려우면 각각 키를 둔다. 다음 예시는 작품 상세의 실행 정답지에 추가할 필드다.

```json
{
  "reportCases": {
    "arrival": ["source", "reference-source", "motion", "interaction"],
    "missing-description": ["source", "interaction"],
    "handoff": ["delivery"]
  }
}
```

`lubyanka.json`의 `reportReview`에 예를 들어 `["node", "verification/review-report.mjs"]`를 등록한다. 검토기의 소스와 설정을 통합 브랜치에 먼저 반영한다. 후보의 명령과 `image` 설정은 그 기준과 일치해야 한다. 등록한 정답지 동선과 증거 종류, 시험 명령은 후보에서 제거할 수 없다. `checkSources`에 독립 시험 진입점과 보조 파일을 등록하면 바이트가 바뀐 후보도 거부한다. 시험 계약을 의도적으로 개정할 경우 신뢰 기준을 먼저 검토해 갱신한다.

`begin`이 만든 검토 파일의 `review.target`에는 현재 `task`, 시험 `phase`, 그 단계가 반환한 Git `tree`를 넣는다. 각 `reportCases` 키마다 `review.claims` 항목을 하나 쓴다.

```json
{
  "id": "WORK-DETAIL",
  "case": "missing-description",
  "outcome": "verified",
  "target": "실제 검토 주소와 브라우저·빌드",
  "statement": "작품 목록에서 작품을 열고 해설 조회가 실패할 때에도 그림과 크레디트를 확인했다.",
  "evidence": [
    {"kind": "source", "path": "src/detail.mjs", "sha256": "파일의 SHA-256"},
    {"kind": "interaction", "path": "evidence/detail-fallback.json", "sha256": "파일의 SHA-256"}
  ]
}
```

근거 종류는 `source`, `reference-source`, `screenshot`, `motion`, `interaction`, `delivery`, `skill-run`, `inventory`, `artifact`, `recovery`, `measurement`다. `source`는 로컬에서 읽은 파일과 시험 트리의 같은 경로가 바이트 단위로 일치해야 한다. 자료 원본 총량은 14 MiB까지 받는다. 대형 영상 대신 필요한 구간의 원본 관측과 식별값을 넣고, 검토기는 그 자료가 주장에 충분한지 판단한다.

검토기는 격리된 통합 브랜치에서 표준 입력으로 `mode`, `task`, `instruction`, `phase`, `tree`, `failed`, `verdict`, `rules`, `claims`, `recovery`, `files` JSON을 받는다. `files`는 저장소 상대 경로를 키로 하고 Base64 파일 바이트를 값으로 갖는다. 각 주장에 대해 실제 동작의 입력·측정값·실패 경로·출처 판본과 전달 주소를 대조한다. stdout으로 모든 `{id, case, accepted, reason}`을 배열로 출력한다. 단순 파일 존재, 같은 이름, 숫자 하나만으로 승인하는 검토기는 사용 앱에서 발견한 오류를 거르지 못한다.

수동 판정의 실제 근거를 확보했다면 `verify … --manual-file 증거.json`에 `{target, claims}`를 전달한다. 현재 단계의 `manual` 요구에 해당하는 모든 사례를 담는다. 검토기는 `mode: "manual"`에서 원본을 판정해야 한다. 받아들인 결과만 해당 단계에 기록한다. 종료 때는 `mode: "finish"`에서 전체 주장과 원본을 다시 확인한다. `judge`와 직접 API 호출에서 근거 없이 제공한 수동 통과값은 미판정이다.

자아비판을 다시 수행한 개발 작업은 `review.recovery`에 `reason`, `technicalCause`, 실행한 `action`, 실제로 바꾼 소스 `path`를 기록한다. 이유와 원인을 자아비판문에도 적고, 해당 소스와 실제 재시험 원본 `recovery`를 주장에 연결한다. 교정할 수 있는 검사는 보고 전에 수행한다. 실제 제한으로 남은 실패 보고에는 확인한 `blocker`와 제한의 증거를 쓴다. 검증된 실패 보고는 JSON을 출력하고 실패·미판정의 종료 코드 1·2를 유지한다.

기존 프로젝트를 올릴 때는 새 설정과 실행 정답지를 통합 브랜치에 반영하고 `install-hooks`를 실행한다. 이전 훅 위치 기록이 없는 0.1.1 설치는 Git 설정을 원래 훅 디렉터리로 되돌린 뒤 설치한다. 읽기 전용 `lubyanka-oracle check`는 기존 정답지 양식 검사로 사용할 수 있다. `finish`는 확인한 보고서를 Git 관리 영역의 `lubyanka/report-<task>-<stage>.json`에 쓴다. 호스트 연동에서는 `verification.report.claims`와 `decisions`를 사용자 답변에 넘기고 독립 판정을 받지 않은 완료 문장을 추가하지 않는다.

## 0.3 시나리오 원장과 문서 검산

`scenarioInventory`를 등록한 프로젝트는 독립 검토 명령을 `scenarioReview`에 지정한다. 원장은 `version: 1`과 `scenarios` 배열을 갖는다. 항목마다 `id`, 시험 `mode`, 환경 `target`, 준비 조건 `input`, `assertions`가 필요하다. 비교는 `{metric, operator, expected}`이며 연산자는 `eq`, `gte`, `lte`다. 모드는 `normal`, `opened`, `denied`, `boundary`, `failure`, `recovery`, `parallel`, `layout`, `performance`, `memory`다.

호스트에 시나리오 원장이 없으면 `scenario`를 생략한다. 이 호스트에 시나리오를 제출하면 검사 전에 요청 오류를 반환하고 현재 과업의 영수증과 증거를 보존한다. 등록된 원본이 손상됐거나 다른 후보의 관측을 제출했거나 실제 검사에 실패하면 실패를 기록한다.

`workflow status`에서 지시 원문(`instruction`)과 검증 대상(`target`)을 확인한다. `workflow finish`에 원문, 과업·단계·후보를 지정한 대상, 주장(`claims`)과 독립 근거를 제출한다. 필드를 빠뜨렸으면 같은 과업에서 보완해 다시 제출한다. 검측이나 보고 심사 중 연결이 끊기면 같은 세션·제출·과업·후보에 접수한 입력으로 복구한다. 독립 검증이 통과하면 완료 영수증을 기록한다.

프로젝트 실행기는 `verify … --scenario-file`에 `{target:{task, phase, tree}, observations, details}`를 전달한다. 관측마다 `id`, `mode`, `target`, `entry`, `actions`, `result`, `measurements`를 기록한다. 제한이 확인된 경우 `{id, blocked, attempt}`를 기록한다. 독립 검토기는 격리 실행에서 `{matrix, run}`을 표준 입력으로 받아 원본 관측으로 요약값을 다시 만들고 `{accepted, reasons}`를 응답한다. 선언만 있거나 누락·잘못된 후보·불일치가 발견되면 통과하지 않는다. 시나리오를 등록한 프로젝트에서 기능·병합 검사의 `--scenario-file` 옵션을 생략하면 종료 코드 1과 재시도 안내를 반환한다. 이때 검사 실행과 결과 기록을 시작하기 전이므로 작업 ID와 기존 통과 기록이 유지된다. 같은 작업·단계·후보의 원본을 지정해 다시 실행한다. 제출한 원본의 판정이 실패하거나 미판정이면 기존 재독·재계획 절차를 따른다. 계획에서는 범위를 검증하며 동일한 형식의 사전 실험을 제출할 수도 있다.

`methodAudit`와 `methodReview`를 등록한 프로젝트는 `lubyanka audit <Git 루트>`로 문서·정답지를 검산할 수 있다. 등록은 선택이다. 등록하지 않은 호스트에서 `audit`은 `status: "unconfigured"`와 종료 코드 0을 반환한다. `verify` 각 단계도 이 검사를 실행한다. 검산 기준은 `version: 1`, `requirements`, `incidents`를 갖는다. 요구마다 `id`, 독립 근거 `basis`, 승인한 규칙 서술 `approved`, 실제 합격·탈락 입력 `accept`와 `reject`를 등록한다. 수동 판정은 독립 검토기의 조건을 따른다. 자아비판 사건은 `path`, `requirement`, `reason`, `technicalCause`, `correction`, `verification`에 원문과 연결한다. 독립 검토기는 `{oracle, critique, contract, basis}`를 받아 출처의 실제 의미와 실행 코드를 대조하고 `{accepted, reasons}`를 응답한다. 시나리오 원장, 검산 기준, 독립 검토기는 통합 브랜치에 둔다.

호스트 종료 검증 명령을 `selfCritiqueFollowup`에 인자 배열로 등록할 수 있다. 봉인한 통합 기준에서 JSON 입력(작업, 단계, 후보 트리, 검토 기록)을 받고 종료 코드와 JSON 출력을 반환한다. 종료 코드가 0이어야 한다.

기존 프로젝트의 검토가 호스트 자료를 읽어야 한다면 `selfCritiqueFollowup`에 로컬 종료 확장을 등록할 수 있다. 통합 브랜치의 `checkSources`에 확장과 그 의존 소스를 함께 등록한다. 종료 직전에 후보와 작업 폴더의 소스가 일치할 때만 확장의 `requireFollowup(root, state, review, docs)` 함수를 호출한다. 독립 네이티브 검토도 계속 실행한다.

## 0.3.1 보고 초안 재검증

`lubyanka review-draft <Git 루트> <초안.txt>`는 호스트 설정의 `reconsiderPhrases`에 등록한 표현을 검사한다. 하나라도 발견하면 기존 단계의 통과 기록을 비우고, 초안 지문과 감지한 표현을 Git 관리 영역에 저장한다. `begin --resume`부터 전문 재독·이유와 기술 원인 기록·실제 교정 및 재시험이 필요하다. `finish`도 `review.draft`와 사용자에게 전달하는 결론·요약 필드를 같은 규칙으로 검사한다. 호스트는 외부로 보낼 실제 초안을 `review-draft`에 전달한다.

## 0.4.0 계획 검토기 이관

기준 커밋의 `reviewPlan`이 사용자 원문의 각 구절을 실제 결정·시험에 대조한 뒤 `coverage`를 반환한다. 원문 순서대로 모든 구절과 대응하는 결정 ID를 기록한다. 기존 검토기의 accepted와 reasons만으로는 계획을 승인하지 않는다. 원문을 무조건 되돌려 쓰면 내용 검토 효과가 없다. 도입 프로젝트에서 기존 지시, 새 요구를 빠뜨린 계획, 새 요구의 시험까지 추가한 계획을 각각 실행한다.

## Codex 세션에서 개발 지시 받기

`adopt`는 프로젝트의 `.codex`에 루비얀카 MCP 도구와 훅을 등록한다. 이미 도입한 호스트는 공식 설치본의 `session-install`로 등록할 수 있다. 세션은 첫 과업에서 Git 검증 훅을 연결한다. 호스트 담당자는 Codex가 프로젝트 훅을 신뢰하며 MCP 서버에 연결했는지 확인한다. 프로젝트 담당자는 세션 폴더 아래에 Git 루트가 있을 때 `session-install <Git 루트> --workspace <세션 폴더>`로 두 위치를 지정한다. `--allow-workflow`를 명시하면 이 프로젝트의 루비얀카 workflow 도구를 매 호출마다 다시 묻지 않고 실행하도록 등록한다. 원문 접수·도구 호출·종료 훅에 대한 Codex 자체 신뢰 검토는 최초 등록과 정의 변경 시 필요하다. 사용자는 등록한 세션에 평소처럼 개발 지시를 보낸다.

기존 Git 호스트가 `session-install`을 실행하고 최초 지시를 제출하면, 설치기가 생성한 원형 그대로의 미추적 `.codex/config.toml`과 `.codex/hooks.json`만 자동으로 식별합니다. 그 외 미추적 파일이나 기존 사용자 설정의 변경·스테이징은 Git 보호 대상으로 유지되므로 `.codex` 전체를 Git에서 제외할 필요가 없습니다.

세션은 원문으로 예심을 열고 기준 커밋의 GOST v3 검사를 사용한다. 프로젝트의 기본 파일 권한은 읽기 전용이다. 일반 세션의 편집·셸 도구 호출은 Codex의 PreToolUse 단계에서 거부된다. 예심에서 동작 선택이 필요하면 사용자가 답한다. 새 작업자와 감찰관의 결과를 통과한 후보만 같은 저장소의 작업 브랜치에 반영한다. 고위험 후보는 별도 승인을 기다린다. `verify`와 `finish`가 기능 검증과 보고 근거를 확인한다.

Codex가 훅을 실행하는 도구 호출에 이 제한이 적용된다. 프로젝트 외부 프로그램의 파일 쓰기 권한은 운영체제가 관리한다. 0.12.0부터 개발 지시는 해당 프로젝트의 작업 사본에서 실행한다. 이전 원격 설치를 옮길 때는 정본의 승인된 커밋을 확인하고 그 작업 사본에서 로컬 세션을 등록한다.

### 검증된 결과만 전달하는 세션

루비얀카 개발 지시 원본이 동일한 한 턴에서 예심이 승인되고 제품 후보가 이미 반영된 경우, 종료 훅은 예심으로 돌아가지 않고 MCP `workflow verify`와 `finish` 명령을 통한 남은 검증 및 보고 단계로 안내합니다. 완료 응답은 `finish`의 독립 근거 검증이 성공한 후에만 반환됩니다.

0.10.0으로 갱신하면 `session-install`을 다시 실행해 종료 훅과 세션 폴더를 등록한다. 일반 Codex 채팅은 종료 훅 전에 모델의 중간 문장을 표시할 수 있다. 활성화된 종료 훅은 승인된 결과 없이 턴을 닫으면 워크플로를 계속하도록 요청한다. 중간 문장을 외부에 전달하는 프로그램에서는 패키지 실행기의 출력을 사용한다.

```sh
npm exec -- lubyanka session-run /path/to/git-root order.txt
npm exec -- lubyanka session-run /path/to/git-root reply.txt <session-id>
```

첫 명령은 네이티브 클라이언트 출력을 내부에서 읽는다. 사용자가 예심이나 고위험 후보 승인에 응답할 때는 첫 응답의 세션 ID와 응답 파일을 두 번째 명령에 전달한다. 설치한 패키지가 원장과 대조한 완료는 종료 코드 0, 사용자 입력·승인 요청과 증명 있는 격리는 코드 2다. 클라이언트 실행이나 증거 확인에 실패하면 코드 1을 반환한다.

## 재시도 예산·복구·배차

신규 원장(`retryVersion: 2`)은 국소 보정(`CORRECT`) 3회·파기(`PURGE`) 3회·워커 복구(`RECOVER`) 1회·증거 재측정(`REMEASURE`) 1회를 적용한다. v2는 보정 3회 소진 뒤 남은 파기 예산으로 재시도하고 파기 3회 소진 시 `PURGES_EXHAUSTED`로 격리한다. 구판(`retryVersion: 1`·미지정)은 보정·파기 각 3회이며 보정 3회 소진 시 `CORRECTIONS_EXHAUSTED`로 격리한다. 후보 없는 `IN_PROGRESS` 격리 워커의 `ESRCH`·`ETIMEDOUT` 장애는 1회 복구한다. 증거 재측정 1회는 `verifyAdapter` 없는 독립 검증 샌드박스에서 `MISSING_MEASUREMENT`·`INVALID_MEASUREMENT`·`EVIDENCE_BINDING` 오류를 대상으로 한다. 시각 감찰의 `CAPTURE_EVIDENCE` 오류도 같은 예산으로 같은 후보를 다시 캡처한다. 복구·재측정 소진 뒤에는 `RUNTIME_FAULT`로 격리한다. 배차 시 승인 불필요한 독립 과업이 고위험 승인 대상 과업보다 선행한다.

## 호스트 목표 등록

`gost.json`의 `verify_commands` 항목에 `goal`(`environment`, `reference`, `sha256`, 선택 `capture`)을 넣어 기준 파일과 환경을 봉인한다. `required: true`, `protected_paths` 등록, `measurement` 또는 `goal.capture` 지정이 필수이며 `goal.capture`는 1개만 허용되고 `checks.json`의 `visual`과 병행할 수 없다. 기준 파일 해시는 예심·배차·시각 검증 시 대조된다. 아래는 `gost.json` 부분 발췌다.

```json
{
  "protected_paths": ["probe.cjs", "reference.png"],
  "verify_commands": [{
    "id": "width",
    "cmd": ["node", "probe.cjs", "visual", "measure"],
    "timeout_ms": 30000,
    "required": true,
    "measurement": {"metric": "width", "expected": 18},
    "goal": {
      "environment": "Chromium 120 400x300 @1",
      "reference": "reference.png",
      "sha256": "<64자리-소문자-sha256>",
      "capture": ["node", "probe.cjs", "visual", "capture"]
    }
  }]
}
```

`goal` 측정 명령은 `LUBYANKA_MEASUREMENT_FILE`에 `{"environment":"...","reference_sha256":"...","value":18}` JSON을, `goal.capture`는 종료 코드 0 표준출력으로 `{"environment":"...","reference_sha256":"...","png":"<base64>"}` JSON을 반환해야 하며 잠긴 `environment`·`sha256`과 일치해야 한다.

## 과업 취소와 Stop 기록 요건

진행 중인 과업을 취소하려면 활성 세션에 `취소 <과업 UUID> <이유>` 또는 `cancel <과업 UUID> <이유>`(UUID는 대소문자를 가리지 않고 미종결 `task.json`의 `task`이며, 이유는 글자나 숫자를 하나 이상 담은 500자 이내이고 문장 전체가 한 줄)를 보내거나 해당 문장 파일과 활성 세션 ID(`session-run` 응답의 `session` 또는 훅의 `session_id`)를 전달한다.

```bash
npm exec -- lubyanka session-run /path/to/git-root cancel.txt <session-id>
```

취소 시 `status: "cancelled"`와 종료 코드 2를 반환하며 새 워커를 기동하지 않는다. 승인 계획 배차 전 `execute`는 현재 `submission`·세션의 네이티브 `Stop` 사전 probe(`stop.json`)를 요구해 미존재 시 `stop_probe_required`를 반환한다. `session-run`은 `cancelled` 외 종료 시 일치하는 네이티브 `stop.json`이 없으면 `ILLEGAL_HALT`로 실패하며 이를 대신 생성하지 않는다.

클라이언트가 중도 종료되더라도 해당 지시에 기록된 네이티브 `Stop`을 확인하면 패키지가 기존 승인 범위에서 잔여 실행을 이어간다. 모든 과업이 `DONE`이고 취소되지 않았다면 기능 영수증이 없을 때 선택 파일(`--manual-file`, `--scenario-file`)과 함께 `verify`를 재적용하고 `finish`로 마무리한다.

저장된 종료 보고의 `instruction`이나 `target.tree`가 검증 결과와 다르면 통합 기준 `lubyanka.json`과 현재 설정이 일치하며 실행 파일과 인자를 담은 문자열 배열인 `recoveryReport` 명령으로 원본을 재수집합니다. 명령은 표준입력 JSON(`instruction`, `task`, `tree`, `feature`와 각 과업의 `id`, `measured`, `auditor`, `machineHash`, `auditHash`를 담은 `tasks`)을 입력받아 종료 코드 `0`과 `stdout` JSON을 반환하며 결과는 `review`에 원자적으로 저장됩니다. 일치하는 수집기나 동일 승자 후보의 `PASS` 실측·감찰 증거가 없거나 수집 종료 코드가 `0`이 아니면 오류를 발생시키고 종료를 중단합니다.

# ProjectLubyanka (Gemini · Antigravity 진입)

[작업 진입 지침](AGENTS.md)을 먼저 읽는다. 모든 업무와 질문은 [프로젝트 자아비판문](LUBYANKA-SELF-CRITIQUE.md), [방법론 정본](governance/LUBYANKA.md), [최상위 기획 정본](governance/PROJECT-CHARTER.md), [프로젝트 정답지](lubyanka-oracle.json) 전문을 확인한 뒤 착수한다. 규칙을 이 파일에 중복 정의하지 않는다.

## 저장소 진입 및 연동

- 스킬 정본은 [.agents/skills/](.agents/skills/)이며 기존 [CLAUDE.md](CLAUDE.md)와 [AGENTS.md](AGENTS.md)를 그대로 보존한다.
- 패키지 개발은 `develop`에서 분기해 `develop`으로 병합하고, `main`은 `develop`만 병합한다. 검증 명령은 [시험 범위와 확인 방법](verification/README.md)을 따른다.

## 3사 모델 협업·대체(Fallback) 및 업무 규율

- **역할별 모델과 부재 대체**: 기본 역할 배정은 [AGENTS.md](AGENTS.md)를 따른다. 한도·계정 정지·장애로 Codex 등 특정 모델이 부재하면 남은 모델(Claude · Antigravity/Gemini)이 구현과 독립 리뷰를 교차 담당한다. 한 모델이 임시로 단독 수행할 때도 구현 세션이 스스로 통과를 선언하지 않고, Antigravity에서는 `define_subagent`·`invoke_subagent`로 별도 독립 서브에이전트 컨텍스트에 실제 `git diff`와 사용자 원문만 넘겨 검수한다. 실제 사용 모델과 대체 사유를 보고에 남긴다.
- **증거 기반 보고와 작업 위생**: 같은 턴의 실제 도구 실행과 출력 없이 완료·커밋·병합·배포·시험 통과를 보고하지 않는다. 작업 종료 전 `git status`, `git branch --no-merged develop`, `git branch --no-merged main`, `git worktree list`, `git stash list`를 확인한다.
- **안전 연극·전역 오염 금지**: 비용(과금)·계정/자격증명·사용자 소유물 삭제 외에는 이미 지시받은 일을 되묻지 않는다. `~/.gemini`, `~/.claude`, `~/.codex`, `~/.agents` 전역 폴더에 어떤 설정도 추가·수정하지 않는다.

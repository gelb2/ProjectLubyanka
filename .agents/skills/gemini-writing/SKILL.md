---
name: gemini-writing
description: 사용자 원문을 Gemini에 보내 글을 작성·재작성·윤문한다. Antigravity CLI의 개인 Google 계정 구독 쿼터를 사용하며 모델 호출과 결과 확인을 담당한다.
---

# Gemini 글쓰기

사용자의 최신 요청과 피드백 원문을 그대로 전달한다. 근거, 글쓰기 규칙, 출력 형식은 별도 구획에 넣는다. 처음부터 쓰는 요청에는 이전 답안 대신 실제 원본과 공개가 허용된 자료를 넣는다.

개인 Google 계정으로 Antigravity CLI(`agy`)에 로그인한다. `agy usage --json`으로 쿼터를 확인하고 `agy models`에서 사용할 모델을 고른다. 첫 인증에는 대화형 `agy`에서 Google OAuth를 사용한다. 호출기는 API 키와 Cloud 인증 변수를 제거하며, 구독 한도 초과 시 추가 크레딧 사용을 끈다.

```sh
python3 <스킬경로>/scripts/draft.py --model gemini-4-neon-low --public-input < prompt.txt > draft.txt
```

`--public-input`은 공개 자료만 포함한 요청에 사용한다. CLI가 이 모드에서 프롬프트를 인자로 받으므로, 비공개 자료를 전달하도록 허용받은 경우에는 이 옵션을 생략한다. 기본 모드는 표준 입력으로 넘긴다. 호출기는 격리 폴더에서 실행하며, 완성 응답만 표준 출력에 쓴다.

Codex는 근거 일치와 형식을 검토하고, 수정할 내용은 Gemini에 다시 요청한다. 결과를 지정된 형식에 적용한다. 모델 호출에 실패하면 원인을 확인하고 사용자에게 실제 상태를 보고한다. 이 스킬은 파일 게시나 제출 권한을 부여하지 않는다.

이력서·입사지원서·자기소개에는 `--profile resume`을 지정한다. 호출기는 사실 중심 작성 조건을 덧붙이고, 검사에 걸린 후보는 표준 출력에 쓰기 전에 원래 요청에서 다시 생성한다. 재작성 후에도 반려되면 종료 코드 2로 실패한다.

```sh
python3 <스킬경로>/scripts/draft.py --profile resume --public-input < request.txt > draft.txt
python3 <스킬경로>/scripts/draft.py --check-resume < final-rendered-text.txt
```

최종 렌더링한 글도 검사한다. 지원동기를 자동으로 넣지 않는다. 회사 구조나 공고를 풀이한 뒤 포부를 덧붙이는 문단, 새 버전 개발과 배포 뒤 대응을 같은 역할로 맡고 싶다는 문단, 공용 기능을 개발하겠다는 문단은 삭제한다. 사용자가 반려한 뜻을 다른 표현으로 되살렸는지는 의미를 별도로 대조한다. 실제 수행 경력은 보존한다. 반려 문장을 다른 포부로 교체하지 않는다.

자기소개를 쓸 때는 자료의 문장 대신 사례별 상황·선택·결과와 사례 간 공통점·차이를 먼저 검토한다. 근거가 있는 강점과 그 강점이 드러난 장면을 모델에 전달한다. 독립 검토에서 경험 목록만 남거나 원문의 논점·표현을 답습했는지 확인한다. 복제 금지 요청에는 작성과 최종 검사에 `--source-text <검토할 원문>`을 추가한다. 이 옵션은 로컬에서 연속 12개 단어의 일치를 검사한다. 짧은 구절, 번역 및 문단 구성의 유사성은 별도로 검토한다.

[Antigravity 단일·스트리밍 호출](https://antigravity.google/docs/cli/headless/) · [구독 쿼터](https://antigravity.google/docs/plans)

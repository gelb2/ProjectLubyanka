import io
import json
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import patch

import draft
from resume_guard import violations


BAD_DRAFTS = (
    "올리브영 앱은 URL로 여러 웹 서비스의 화면 이동을 관리하고 필요한 iOS 기기 기능을 공통으로 제공합니다.",
    "이처럼 서비스가 달라도 같은 네이티브 기능을 쓰게 하는 앱 플랫폼 업무 자체를 맡고 싶어 지원했습니다.",
    "이미 고객이 사용하는 iOS 앱의 새 버전 개발과 출시 후 문제 대응을 한 역할에서 맡고 싶어 지원했습니다.",
    "운영 중인 iOS 앱에서 신규 버전 개발부터 배포 뒤 장애 대응까지 한 자리에서 담당하겠습니다.",
    "여러 웹 서비스가 공용 기능을 쓰게 하는 작업을 직접 맡겠습니다.",
    "그 경험을 이어가기 위해 지원했습니다.",
    "앞으로는 출시된 앱을 맡아 새 버전과 운영을 함께 담당하겠습니다.",
)

EVIDENCE = (
    "기능을 새 버전에 이식했고 배포 후 누락된 로그의 함수명을 복구했습니다.",
    "후보 소개 웹과 공약 검색을 구현해 선거 활동을 지원했습니다.",
    "파트너 팀과 서버 응답 및 장애 상황을 영어로 협의했습니다.",
    "공통 기능을 Swift Package로 분리하고 환자 앱과 병원 앱에 연결했습니다.",
    "운영 이후 확인한 장애 원인을 다음 버전에서 고쳤습니다.",
)


class ResumeGuardTests(unittest.TestCase):
    def test_rejects_originals_and_variations(self):
        for line in BAD_DRAFTS:
            with self.subTest(line=line):
                self.assertTrue(violations(line))

    def test_preserves_real_work(self):
        self.assertEqual(violations("\n".join(EVIDENCE)), [])

    def test_flags_a_reused_source_passage_even_with_different_punctuation(self):
        source = "운영 중 들어온 고객 요청을 읽고 같은 문제가 다시 생기는지 직접 확인한 뒤 화면을 고쳤습니다."
        candidate = '{"자기소개": "운영 중 들어온 고객 요청을 읽고, 같은 문제가 다시 생기는지 직접 확인한 뒤 화면을 고쳤습니다."}'
        self.assertEqual(violations(candidate, [source]), ["source-copy"])

    def test_preserves_inference_and_short_terms_grounded_in_the_sources(self):
        source = "밝은몰의 앱과 웹을 연결했고 테스트할 때 앱의 설정이 바뀌면 두 플랫폼의 요청 값을 함께 살폈다."
        candidate = "앱과 웹이 같은 변경을 각각 다르게 해석하는 문제를 발견하면 두 쪽이 따를 기준부터 정했습니다."
        self.assertEqual(violations(candidate, [source]), [])

    def test_checks_rendered_json_values_even_when_escaped(self):
        encoded = json.dumps({"자기소개": [BAD_DRAFTS[1].replace("맡고", "맡\u200b고")]})
        self.assertIn("invented-application-motive", violations(f"```json\n{encoded}\n```"))

    def cli(self, arguments, produced, source="경력 원본"):
        out, err = io.StringIO(), io.StringIO()
        with patch.object(draft.sys, "argv", ["draft.py", *arguments]), \
                patch.object(draft.sys, "stdin", io.StringIO(source)), \
                patch.object(draft, "generate", side_effect=produced) as generate, \
                redirect_stdout(out), redirect_stderr(err):
            status = draft.main()
        return status, out.getvalue(), err.getvalue(), generate

    def test_resume_rewrites_from_original_request(self):
        status, out, err, generate = self.cli(["--profile", "resume"], [BAD_DRAFTS[2], EVIDENCE[0]])
        self.assertEqual((status, out), (0, EVIDENCE[0]))
        self.assertIn("후보 반려", err)
        self.assertEqual(generate.call_count, 2)
        revised = generate.call_args.args[0]
        self.assertTrue(revised.startswith("경력 원본\n\n"))
        self.assertIn("이전 후보 반려 규칙", revised)
        self.assertNotIn(BAD_DRAFTS[2], revised)

    def test_repeated_rejection_returns_no_text(self):
        status, out, _, generate = self.cli(["--profile", "resume"], [BAD_DRAFTS[2]] * 3)
        self.assertEqual((status, out), (2, ""))
        self.assertEqual(generate.call_count, 3)

    def test_final_text_check_makes_no_model_call(self):
        status, out, _, generate = self.cli(["--check-resume"], [], BAD_DRAFTS[0])
        self.assertEqual((status, out), (2, ""))
        generate.assert_not_called()

    def test_general_drafting_keeps_its_current_contract(self):
        status, out, _, generate = self.cli([], [BAD_DRAFTS[0]])
        self.assertEqual((status, out), (0, BAD_DRAFTS[0]))
        generate.assert_called_once()


if __name__ == "__main__":
    unittest.main()

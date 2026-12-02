#!/usr/bin/env python3
"""Read one prompt from stdin and return only a complete Gemini draft."""

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from resume_guard import RESUME_INSTRUCTIONS, violations


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model', default='gemini-4-neon-low')
    parser.add_argument('--timeout', type=int, default=90, metavar='SECONDS')
    parser.add_argument('--public-input', action='store_true')
    parser.add_argument('--profile', choices=('general', 'resume'), default='general')
    parser.add_argument('--rewrites', type=int, default=2, metavar='COUNT')
    parser.add_argument('--check-resume', action='store_true')
    parser.add_argument('--source-text', type=Path, action='append', default=[])
    args = parser.parse_args()
    if not re.fullmatch(r'gemini-4-(neon|carbon|hydrogen)-(low|medium|high|xhigh)', args.model):
        parser.error('select a Gemini 4 model from agy models')
    if args.timeout <= 0:
        parser.error('--timeout must be positive')
    if not 0 <= args.rewrites <= 5:
        parser.error('--rewrites must be between 0 and 5')
    if args.source_text and not (args.profile == 'resume' or args.check_resume):
        parser.error('--source-text requires --profile resume or --check-resume')
    try:
        source_texts = [path.read_text(encoding='utf-8') for path in args.source_text]
    except (OSError, UnicodeError) as exc:
        return fail(f'이력서 원문을 읽지 못했습니다: {exc}')
    prompt = sys.stdin.read()
    if not prompt.strip():
        parser.error('read a nonempty UTF-8 prompt from stdin')
    if args.check_resume:
        findings = violations(prompt, source_texts)
        if findings:
            return fail('이력서 전달 차단: ' + ', '.join(findings), 2)
        return 0

    failures = []
    for _ in range(args.rewrites + 1):
        request = prompt
        if args.profile == 'resume':
            request += '\n\n' + RESUME_INSTRUCTIONS
        if failures:
            request += ('\n이전 후보 반려 규칙: ' + ', '.join(failures)
                        + '. 원본의 판단과 행동을 비교해 해당 문단의 논점과 표현을 다시 구성한다.')
        try:
            draft = generate(request, args)
        except RuntimeError as exc:
            return fail(str(exc))
        failures = violations(draft, source_texts) if args.profile == 'resume' else []
        if not failures:
            sys.stdout.write(draft)
            return 0
        print('이력서 후보 반려: ' + ', '.join(failures), file=sys.stderr)
    return fail('이력서 검사 실패: 적용할 원고를 출력하지 않았습니다', 2)


def generate(prompt, args):
    binary = shutil.which('agy') or str(Path.home() / '.local/bin/agy')
    env = os.environ.copy()
    for key in ('GEMINI_API_KEY', 'GOOGLE_API_KEY', 'AGY_ADC_AUTH',
                'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_GENAI_USE_VERTEXAI',
                'GOOGLE_CLOUD_QUOTA_PROJECT'):
        env.pop(key, None)
    settings = {'modelProvider': '', 'useG1Credits': False, 'agentMode': '',
                'toolPermission': 'strict', 'allowNonWorkspaceAccess': False}
    transport = ['-p', prompt, '--output-format', 'json'] if args.public_input else [
        '--input-format', 'stream-json', '--output-format', 'stream-json']
    event = {'event': 'user', 'message': {'content': prompt}}
    try:
        with tempfile.TemporaryDirectory(prefix='gemini-writing-', dir=env.get('FUNNEL_TASK_TMP')) as temp:
            folder = Path(temp)
            with (folder / 'request.ndjson').open('w+', encoding='utf-8') as request:
                if not args.public_input:
                    request.write(json.dumps(event, ensure_ascii=False) + '\n')
                    request.seek(0)
                result = subprocess.run(
                    [binary, *transport, '--model', args.model, '--sandbox', '--disable-slash-commands',
                     '--settings', json.dumps(settings), '--print-timeout', f'{args.timeout}s',
                     '--log-file', str(folder / 'agy.log')],
                    stdin=request, capture_output=True, text=True, encoding='utf-8',
                    timeout=args.timeout + 15, cwd=folder, env=env, check=False,
                )
    except subprocess.TimeoutExpired:
        raise RuntimeError('Antigravity timed out') from None
    except FileNotFoundError:
        raise RuntimeError('Antigravity CLI is not installed') from None
    stderr = result.stderr.lower()
    if any(flag in stderr for flag in ('resource_exhausted', 'quota exhausted', 'rate limit')):
        raise RuntimeError('Antigravity quota or rate limit; check agy usage --json')
    if any(flag in stderr for flag in ('deadline_exceeded', 'print timeout', 'partial output', 'response is partial')):
        raise RuntimeError('Antigravity timed out or returned a partial response')
    if 'authentication required' in stderr:
        raise RuntimeError('sign in with personal Google OAuth in agy')
    if result.returncode:
        raise RuntimeError(f'Antigravity exited with status {result.returncode}; check agy usage --json')
    try:
        if args.public_input:
            response = json.loads(result.stdout)
        else:
            events = [json.loads(line) for line in result.stdout.splitlines() if line.strip()]
            [response] = [item['result'] for item in events if item.get('event') == 'result']
        if response['status'] != 'SUCCESS' or response.get('error') or not response['response'].strip():
            raise RuntimeError('Antigravity did not return a complete draft')
    except (ValueError, KeyError, TypeError, AttributeError):
        raise RuntimeError('invalid response from Antigravity') from None
    return response['response']


def fail(message, status=1):
    print(message, file=sys.stderr)
    return status


if __name__ == '__main__':
    sys.exit(main())

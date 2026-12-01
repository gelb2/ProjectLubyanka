import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';

export function confined(provider, args, options, config) {
  if (!/^sha256:[a-f0-9]{64}$/u.test(config.image ?? '')) throw Error('감사 제공자 이미지의 고정 지문이 필요합니다.');
  const dir = realpathSync(options.cwd);
  const env = { ...process.env, HOME:dir, TMPDIR:'/tmp', CODEX_HOME:join(dir,'.codex'),
    CLAUDE_CONFIG_DIR:join(dir,'.claude'), DISABLE_AUTOUPDATER:'1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1' };
  mkdirSync(env.CODEX_HOME,{mode:0o700});
  mkdirSync(env.CLAUDE_CONFIG_DIR,{mode:0o700});
  const auth = join(process.env.CODEX_HOME || join(homedir(),'.codex'),'auth.json');
  if (provider === 'codex' && existsSync(auth)) copyFileSync(auth,join(env.CODEX_HOME,'auth.json'));
  const keys = ['HOME','TMPDIR','CODEX_HOME','CLAUDE_CONFIG_DIR','DISABLE_AUTOUPDATER','CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
    ...(provider === 'claude' ? ['ANTHROPIC_API_KEY','CLAUDE_CODE_OAUTH_TOKEN'] : ['OPENAI_API_KEY','CODEX_API_KEY'])];
  const name = process.env.LUBYANKA_RESERVED_CONTAINER || 'lubyanka-razbor-' + basename(dir).toLowerCase();
  const command = ['run','--rm','-i','--name',name,'--pull=never','--read-only','--cap-drop=ALL',
    '--security-opt=no-new-privileges','--pids-limit=128','--memory=1g','--user',String(process.getuid())+':'+String(process.getgid()),
    '--tmpfs=/tmp:rw,mode=1777','--mount','type=bind,src='+dir+',dst='+dir,'--workdir',dir];
  for (const key of keys) if (env[key] !== undefined) command.push('--env',key);
  try {
    return spawnSync('docker',[...command,'--entrypoint',provider,config.image,...args],{...options,cwd:dir,env});
  } finally { spawnSync('docker',['rm','-f',name],{stdio:'ignore',timeout:5000}); }
}

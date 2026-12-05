import {withProjectLock} from './src/core/control/halt.mjs';
import { constants } from 'node:fs';
import { access, chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command, gitText } from './src/core/shared/lab.mjs';
import { configName, hash, json, readProject, recordIntegrationTips, recordReleaseTips, recordRemotes, releaseBranchOf, save, stateDir, toolFolderProblems } from './src/core/shared/project.mjs';
import { readRegularFile } from './src/core/shared/lifecycle.mjs';
import { behaviorFolder } from './src/core/shared/pipeline-contract.mjs';
import { policyFiles, protectedPath } from './src/core/shared/ports.mjs';

const required = ['pre-commit', 'reference-transaction'];
// Installed from 0.13.4. A clone connected by an earlier version has no pre-push receipt.
const guarded = [...required, 'pre-push'];

function quote(value) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

async function executable(path) {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch (error) {
    if (['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) return false;
    throw error;
  }
}

export async function requireHooks(root, directory) {
  const target = join(directory, 'hooks');
  const configured = command('git', ['config', '--path', '--get', 'core.hooksPath'], root);
  try {
    const receipt = json(await readFile(join(directory, 'hook-receipt.json')), 'Git 훅');
    if (configured.status === 0 && configured.stdout.toString().trim() === target) {
      for (const name of guarded.filter(name => required.includes(name) || receipt[name])) {
        const path = join(target, name);
        if (!(await executable(path)) || hash((await readRegularFile(path, name)).content) !== receipt[name]) {
          throw new Error('실행 훅이 저장한 내용과 다릅니다.');
        }
      }
      return;
    }
  } catch {
    throw new Error('install-hooks로 현재 복제본의 커밋·참조 검사를 연결하세요.');
  }
  throw new Error('install-hooks로 현재 복제본의 커밋·참조 검사를 연결하세요.');
}

function hookConfigScope(root, common, directory) {
  const enabled = command('git',['config','--bool','--get','extensions.worktreeConfig'],root);
  if (enabled.status === 0 && enabled.stdout.toString().trim() === 'true') return '--worktree';
  const linked = directory !== join(common,'lubyanka');
  const worktrees = gitText(root,['worktree','list','--porcelain','-z']).split('\0').filter(row=>row.startsWith('worktree '));
  if (!linked && worktrees.length === 1) return '--local';
  // In legacy repositories Git applies these common options only to the main checkout.
  // Enabling per-worktree configuration must not change another checkout's working directory.
  const worktree = command('git',['config','--local','--get','core.worktree'],root);
  const bare = command('git',['config','--local','--bool','--get','core.bare'],root);
  if (![0,1].includes(worktree.status) || ![0,1].includes(bare.status) || worktree.status===0 || bare.stdout.toString().trim()==='true') {
    throw Error('기존 core.worktree 또는 bare 설정을 보존하려면 먼저 Git의 작업 트리별 설정으로 이전하세요.');
  }
  gitText(root,['config','--local','extensions.worktreeConfig','true']);
  return '--worktree';
}

export async function installHooks(root) {
  const directory = stateDir(root);
  return withProjectLock(root,directory, async () => {
    const { config } = await readProject(root);
    const tip=gitText(root, ['rev-parse', '--verify', `refs/heads/${config.integrationBranch}^{commit}`]);
    const warnings=baselineWarnings(root,tip);
    const target = join(directory, 'hooks');
    const configured = command('git', ['config', '--path', '--get', 'core.hooksPath'], root);
    if (![0, 1].includes(configured.status)) throw new Error('기존 Git 훅 경로를 확인할 수 없습니다.');
    const raw = configured.stdout.toString().trim();
    const originName = 'hook-origin.json';
    let previous = raw ? (isAbsolute(raw) ? raw : resolve(root, raw)) :
      gitText(root, ['rev-parse', '--path-format=absolute', '--git-path', 'hooks']);
    const common = gitText(root,['rev-parse','--path-format=absolute','--git-common-dir']);
    const scope = hookConfigScope(root,common,directory);
    if (previous !== target && previous === join(common,'lubyanka','hooks')) {
      // An older installation used the main checkout's wrapper as the shared hooksPath.
      // Compose its original host hooks with a wrapper bound to this checkout.
      const parent = json(await readFile(join(common,'lubyanka',originName)),originName);
      if (!isAbsolute(parent.previous) || parent.previous===previous) throw Error('원본 작업 트리의 기존 훅 경로를 확인하세요.');
      previous = parent.previous;
    }
    if (previous === target) {
      const origin = await readFile(join(directory, originName)).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (!origin) {
        await requireHooks(root, directory);
        await recordBaseline(root, config.integrationBranch, tip);
        return { status: 'installed', hooks: target, preserved: true, ...(warnings.length ? { warnings } : {}) };
      }
      ({ previous } = json(origin, originName));
      if (typeof previous !== 'string' || !isAbsolute(previous) || previous === target) {
        throw new Error('기존 Git 훅 경로 기록을 확인할 수 없습니다.');
      }
    } else {
      await save(directory, originName, { previous });
    }

    await mkdir(target, { recursive: true });
    // core.hooksPath may name a file such as /dev/null. Such a clone has no previous hooks.
    const files = await readdir(previous).catch(error => {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
      return [];
    });
    const entry = fileURLToPath(new URL('./managed.mjs', import.meta.url));
    const receipt = {};
    for (const name of new Set([...guarded, ...files])) {
      if (!/^[a-z][a-z-]+$/.test(name)) continue;
      const prior = join(previous, name);
      const hasPrior = await executable(prior);
      const args = [process.execPath, entry, '_hook', root, name, config.integrationBranch, hasPrior ? prior : ''].map(quote).join(' ');
      const script = guarded.includes(name) ? `exec ${args} "$@"` :
        hasPrior ? `exec ${quote(prior)} "$@"` : '';
      if (script) {
        const destination = join(target, name);
        const wrapper = `#!/bin/sh\n${script}\n`;
        await writeFile(destination, wrapper, { mode: 0o755 });
        await chmod(destination, 0o755);
        if (guarded.includes(name)) receipt[name] = hash(wrapper);
      }
    }
    gitText(root, ['config', scope, 'core.hooksPath', target]);
    await save(directory, 'hook-receipt.json', receipt);
    await requireHooks(root, directory);
    await recordBaseline(root, config.integrationBranch, tip);
    return { status: 'installed', hooks: target, preserved: true, ...(warnings.length ? { warnings } : {}) };
  });
}

// What the guards compare against from now on: the tips of both protected branches and the remote addresses.
// The release branch is the one the guards use, named by the configuration committed on the integration branch.
async function recordBaseline(root, integrationBranch, tip) {
  await recordIntegrationTips(root, [tip]);
  const release = releaseBranchOf(root, tip);
  if (release !== integrationBranch) {
    const tip = command('git', ['show-ref', '--verify', '--hash', `refs/heads/${release}`], root);
    await recordReleaseTips(root, release, tip.status === 0 ? [tip.stdout.toString().trim()] : []);
  }
  await recordRemotes(root);
}

// The warnings use the configuration and policies committed on the integration branch.
function baselineWarnings(root,tip) {
  const committed = name => {
    const shown=command('git',['show',`${tip}:${name}`],root,{env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1'}});
    if (shown.status===0) {
      try { return JSON.parse(shown.stdout); } catch { return undefined; }
    }
  };
  const baseline=committed(configName) ?? {};
  const warnings=toolFolderProblems(baseline);
  const folder=behaviorFolder(baseline);
  // The hash probe can match only wildcards, so a matching pattern blocks all generated names.
  const generated=folder+'/'+ '\0'.repeat(20)+'.md';
  const blocked=[baseline.containment?.hidden_paths,...policyFiles.map(name=>committed(name)?.protected_paths)];
  if (blocked.some(patterns=>Array.isArray(patterns) && patterns.some(pattern=>{
    try { return protectedPath(pattern,generated); } catch { return false; }
  }))) warnings.push('동작 문서 폴더 '+folder+'가 보호·숨김 경로와 겹칩니다. 관할 제품 문서가 없는 파일을 쓰는 과업은 예심에서 거부됩니다. behaviorDocuments에 다른 폴더를 지정하거나 productDocuments[].governs에 해당 파일을 등록하세요.');
  return warnings;
}

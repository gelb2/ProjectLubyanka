import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gitText } from '../shared/lab.mjs';

// The package's own defaults when nothing else is found: integrationBranch in project.mjs's default configuration, and main.
export const defaultBranches = { integrationBranch: 'dev', releaseBranch: 'main' };

export function recordFile(root) {
  return join(resolve(root, gitText(root, ['rev-parse', '--git-common-dir'])), 'lubyanka', 'session-guard', 'config.json');
}

function branchConfig(root, branch) {
  try {
    const config = JSON.parse(gitText(root, ['show', `refs/heads/${branch}:lubyanka.json`]));
    return config && typeof config === 'object' && !Array.isArray(config) ? config : undefined;
  } catch { return undefined; }
}

const named = value => typeof value === 'string' && value.trim() && !value.startsWith('-') ? value : undefined;
const has = (root, ref) => { try { return Boolean(gitText(root, ['rev-parse', '--verify', '--quiet', ref + '^{commit}'])); } catch { return false; } };
export const branchExists = (root, name) => has(root, `refs/heads/${name}`) || has(root, `refs/remotes/origin/${name}`);

// The integration and release branch names, and a warning for each that cannot be found. In order: the name given
// by hand, the committed lubyanka.json (HEAD, not the working copy), the branch origin/HEAD points to, then the usual
// names (develop, dev / main, master) that exist locally or on origin.
// -> { integrationBranch?, releaseBranch?, warnings }
export function discoverBranches(root, { integration, release } = {}) {
  let config;
  try { config = JSON.parse(gitText(root, ['show', 'HEAD:lubyanka.json'])); } catch { config = undefined; }
  let head;
  try { head = gitText(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).replace(/^origin\//u, ''); } catch { head = undefined; }
  const warnings = [], found = {};
  const pick = (label, explicit, committed, fromHead, usual) => {
    if (explicit !== undefined) {
      if (named(explicit) && branchExists(root, explicit)) return explicit;
      warnings.push(`${label} 브랜치 ${explicit}이 없어 기록하지 않는다.`);
      return undefined;
    }
    const name = [named(committed), named(fromHead), ...usual].find(candidate => candidate && branchExists(root, candidate));
    if (!name) warnings.push(`${label} 브랜치를 찾지 못해 기록하지 않는다.`);
    return name;
  };
  found.integrationBranch = pick('통합', integration, config?.integrationBranch, head, ['develop', 'dev']);
  found.releaseBranch = pick('배포', release, config?.releaseBranch, head === found.integrationBranch ? undefined : head, ['main', 'master']);
  return { ...found, warnings };
}

// The names guard-install recorded; when the record is missing or names a branch that is gone, the same search runs
// and one line goes to stderr. The rules come from that integration branch's tip. The working copy is not read.
// -> { config, integrationBranch, releaseBranch }
export function hostConfig(root) {
  let record;
  try { record = JSON.parse(readFileSync(recordFile(root), 'utf8')); } catch { record = undefined; }
  let integrationBranch = named(record?.integrationBranch), releaseBranch = named(record?.releaseBranch);
  if (!integrationBranch || !releaseBranch || !branchExists(root, integrationBranch) || !branchExists(root, releaseBranch)) {
    process.stderr.write('세션 감시 경고: 기록한 통합·배포 브랜치가 없거나 그 브랜치가 사라져 다시 찾는다.\n');
    const found = discoverBranches(root);
    integrationBranch = found.integrationBranch ?? defaultBranches.integrationBranch;
    releaseBranch = found.releaseBranch ?? defaultBranches.releaseBranch;
  }
  return { config: branchConfig(root, integrationBranch) ?? {}, integrationBranch, releaseBranch };
}

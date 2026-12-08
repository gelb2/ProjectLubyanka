import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hash, stateDir } from '../shared/project.mjs';

// The session's state files: where they live and how they are written and read. Nothing here knows a product.
export async function atomic(path, data) {
  const temp = path + '.' + randomUUID();
  await writeFile(temp, data, { flag: 'wx', mode: 0o600 });
  await rename(temp, path);
}
export const jsonFile = async (path) => JSON.parse(await readFile(path, 'utf8'));
export const sessionDir = (root, id) => {
  if (!/^[a-f0-9]{64}$/u.test(id)) throw Error('세션 식별자가 다릅니다.');
  return join(stateDir(root), 'sessions', id);
};

export function ticket(root, args) {
  const canonical = (value) =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, canonical(value[key])]),
          )
        : value;
  return join(sessionDir(root, args.session), 'tool-' + hash(JSON.stringify(canonical(args))) + '.json');
}

export async function optionalRecord(path) {
  try { return await jsonFile(path); }
  catch (error) { if (error.code==='ENOENT') return undefined; throw error; }
}

// A configuration file an installer reads before it merges into it.
export async function existing(path) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile()) throw Error('세션 설정은 일반 파일이어야 합니다 · ' + path);
    return { text: await readFile(path, 'utf8'), mode: stat.mode & 0o777 };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { missing: true, text: '', mode: 0o600 };
  }
}

// The file is replaced only if nobody else changed it since it was read.
export async function replace(path, prior, next) {
  if (prior.text === next) return;
  const temp = path + '.' + randomUUID();
  try {
    await writeFile(temp, next, { flag: 'wx', mode: prior.mode });
    if ((await existing(path)).text !== prior.text) throw Error('설치 중 세션 설정이 바뀌었습니다.');
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

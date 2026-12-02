#!/usr/bin/env node
import { generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command, gitText } from './src/core/shared/lab.mjs';
import { latest, recordDir } from './gosplan.mjs';
import { completedCampaign } from './fallback.mjs';
import { loadState, readProject, stateDir } from './src/core/shared/project.mjs';

const entry = fileURLToPath(import.meta.url);
const algorithm = 'lubyanka-integration-v1';
const option = 'lubyanka=';
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const issuerFile = root => join(stateDir(root), 'integration-issuer.json');

async function installOnce(path, content, mode) {
  const temp = await mkdtemp(join(dirname(path), '.lubyanka-install-'));
  try {
    const staged = join(temp, 'file');
    await writeFile(staged, content, {mode});
    await chmod(staged, mode);
    try { await link(staged, path); }
    catch (error) {
      if (error.code !== 'EEXIST' || await readFile(path, 'utf8') !== content) throw error;
    }
  } finally { await rm(temp, {recursive:true, force:true}); }
}

async function pair(root, remote) {
  if (!remote || remote.startsWith('-') || /[\r\n\0]/u.test(remote)) throw Error('고정 수신 저장소를 지정하세요.');
  const directory = stateDir(root);
  await mkdir(directory, {recursive:true, mode:0o700});
  const {config} = await readProject(root);
  const ref = 'refs/heads/' + config.integrationBranch;
  try {
    const existing = await readJson(issuerFile(root));
    if (existing.remote !== remote || existing.policy.ref !== ref) throw Error('이미 다른 통합 경로를 등록했습니다.');
    return existing.policy;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const {publicKey, privateKey} = generateKeyPairSync('ed25519', {
    publicKeyEncoding:{type:'spki',format:'pem'}, privateKeyEncoding:{type:'pkcs8',format:'pem'},
  });
  const policy = {algorithm, project:randomUUID(), ref, baseline:gitText(root,['rev-parse',ref]), publicKey};
  await installOnce(issuerFile(root), JSON.stringify({policy,privateKey,remote}), 0o600);
  return policy;
}

async function protect(root, policyPath) {
  const policy = await readJson(policyPath);
  if (gitText(root,['rev-parse','--is-bare-repository']) !== 'true' ||
      gitText(root,['rev-parse','--absolute-git-dir']) !== root ||
      policy.algorithm !== algorithm || !policy.ref?.startsWith('refs/heads/') ||
      !oid.test(policy.baseline) || typeof policy.publicKey !== 'string' || !policy.publicKey.startsWith('-----BEGIN PUBLIC KEY-----')) {
    throw Error('독립 bare 저장소와 발급한 공개 정책이 필요합니다.');
  }
  gitText(root,['check-ref-format',policy.ref]);
  const hooks = gitText(root,['rev-parse','--path-format=absolute','--git-path','hooks']);
  if (hooks !== join(root,'hooks')) throw Error('수신 저장소 전용 hooks 디렉터리가 필요합니다.');
  const policyFile = join(root, 'lubyanka-integration.json');
  const content = JSON.stringify(policy);
  try {
    if (await readFile(policyFile,'utf8') !== content) throw Error('기존 수신 정책이 다릅니다.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (gitText(root,['rev-parse',policy.ref]) !== policy.baseline) throw Error('수신 저장소의 최초 기준 커밋이 다릅니다.');
  }
  await mkdir(hooks, {recursive:true});
  await installOnce(join(hooks,'pre-receive'),receiveWrapper(root),0o755);
  await installOnce(policyFile,content,0o600);
  gitText(root,['config','--local','receive.denyNonFastForwards','true']);
  gitText(root,['config','--local','receive.advertisePushOptions','true']);
  return {status:'protected',ref:policy.ref};
}

function receiveWrapper(root) {
  return '#!/bin/sh\nexec ' + [process.execPath,entry,'check-receive',root].map(shellQuote).join(' ') + '\n';
}

// Optional SSH transport for a dedicated receiver. Fail before opening Git if its gate was removed.
async function serveGit(root) {
  const request = /^git-(receive-pack|upload-pack) '\/?integration'$/u.exec(process.env.SSH_ORIGINAL_COMMAND ?? '');
  if (!request) throw Error('등록된 통합 저장소의 Git 요청만 허용합니다.');
  const hook=join(root,'hooks','pre-receive');
  const stat=await lstat(hook);
  const policy=await readJson(join(root,'lubyanka-integration.json'));
  if (!stat.isFile() || !(stat.mode & 0o111) || await readFile(hook,'utf8')!==receiveWrapper(root) ||
      policy.algorithm!==algorithm || gitText(root,['rev-parse','--path-format=absolute','--git-path','hooks'])!==dirname(hook) ||
      gitText(root,['config','--bool','--get','receive.advertisePushOptions'])!=='true' ||
      gitText(root,['config','--bool','--get','receive.denyNonFastForwards'])!=='true') throw Error('수신 검증기가 준비되지 않았습니다.');
  const session=spawnSync('git',[request[1],root],{stdio:'inherit',cwd:root});
  if (session.error) throw session.error;
  process.exitCode=session.status ?? 1;
}

async function checkReceive(root) {
  const policy = await readJson(join(root,'lubyanka-integration.json'));
  const update = readFileSync(0,'utf8').trimEnd().split(' ');
  const token = process.env.GIT_PUSH_OPTION_0 ?? '';
  if (update.length !== 3 || process.env.GIT_PUSH_OPTION_COUNT !== '1' || !token.startsWith(option)) {
    throw Error('승인된 실행의 통합 서명 한 건이 필요합니다.');
  }
  const [old,next,ref] = update;
  if (!oid.test(old) || !oid.test(next) || ref !== policy.ref || /^0+$/u.test(old) || /^0+$/u.test(next)) {
    throw Error('수신 브랜치의 생성·삭제 또는 범위 밖 변경입니다.');
  }
  const [encoded,signature,...extra] = token.slice(option.length).split('.');
  const bytes = Buffer.from(encoded,'base64url');
  if (extra.length || !signature || !verify(null,bytes,policy.publicKey,Buffer.from(signature,'base64url'))) {
    throw Error('등록된 제어 계층의 서명이 필요합니다.');
  }
  const receipt = JSON.parse(bytes);
  if (receipt.algorithm !== algorithm || receipt.project !== policy.project || receipt.ref !== ref ||
      receipt.base !== old || receipt.head !== next || gitText(root,['cat-file','-t',next]) !== 'commit' ||
      receipt.tree !== gitText(root,['rev-parse',next+'^{tree}']) || !receipt.intake || !receipt.campaign) {
    throw Error('승인한 지시·대상·커밋과 푸시가 다릅니다.');
  }
}

export async function integrationIssuer(root) {
  try { return await readJson(issuerFile(root)); }
  catch (error) { if (error.code === 'ENOENT') throw Error('제어 계층의 통합 서명 경로를 먼저 등록하세요.'); throw error; }
}

export async function publishApproved(root, head) {
  const {policy, privateKey, remote} = await integrationIssuer(root);
  const state = await loadState(stateDir(root));
  let ledger = await latest(root);
  if (!ledger?.intakeSeal || !ledger.tasks.length) throw Error('예심과 배차 기록이 없습니다.');
  const tree = gitText(root,['rev-parse',head+'^{tree}']);
  const campaign = await completedCampaign(root,state,tree,head);
  const intake = ledger.intakeSeal;
  // completedCampaign verifies the hashes and settlements of the carried ledgers.
  while (ledger.carry) ledger = await readJson(join(recordDir(root,ledger.carry.revision),'ledger.json'));
  const base = ledger.originHead ?? ledger.plan.head;
  const receipt = {algorithm,project:policy.project,ref:policy.ref,base,head,tree,intake,campaign:campaign.campaign};
  const bytes = Buffer.from(JSON.stringify(receipt));
  const token = option + bytes.toString('base64url') + '.' + sign(null,bytes,privateKey).toString('base64url');
  const expected = head+'\t'+policy.ref;
  const remoteRef = () => gitText(root,['ls-remote','--refs','--',remote,policy.ref]);
  if (remoteRef() !== expected) {
    gitText(root,['push','--porcelain','--push-option='+token,'--',remote,head+':'+policy.ref]);
    if (remoteRef() !== expected) throw Error('수신 저장소의 통합 커밋이 다릅니다.');
  }
  return {ref:policy.ref,head,tree,proof:token};
}

const clientFile = root => join(stateDir(root), 'integration-client.json');

export async function clientBinding(root) {
  try {
    const binding = await readJson(clientFile(root));
    if (!binding?.alias || !binding.remote || binding.policy?.algorithm!==algorithm || !binding.policy.publicKey) {
      throw Error('기존 원격 실행 등록이 손상됐습니다.');
    }
    return binding;
  }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function connect(root, alias, remote, publicFile) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u.test(alias) || !remote || remote.startsWith('-')) throw Error('SSH 별칭과 수신 저장소가 필요합니다.');
  const policy = await readJson(publicFile);
  if (policy.algorithm !== algorithm || !policy.ref?.startsWith('refs/heads/') || !policy.publicKey) throw Error('발급한 공개 정책이 필요합니다.');
  await mkdir(stateDir(root),{recursive:true,mode:0o700});
  await installOnce(clientFile(root),JSON.stringify({alias,remote,policy}),0o600);
  return {status:'connected',ref:policy.ref};
}

export function requestRun(root,binding) {
  if (!binding) throw Error('실행 경로가 연결되지 않았습니다. lubyanka-integration connect로 등록하세요.');
  const {alias,remote,policy} = binding;
  const reply = command('ssh',['-T','-o','BatchMode=yes','-o','ClearAllForwardings=yes','--',alias,'run'],root,{timeout:0});
  if (![0,2].includes(reply.status)) throw Error(reply.stderr.toString().trim() || '승인된 실행 요청이 실패했습니다.');
  const result = JSON.parse(reply.stdout);
  if (reply.status === 2 && ['partial','pending'].includes(result.status)) {
    const tasks=result.status==='partial' ? result.tasks : [result];
    if (!Array.isArray(tasks) || tasks.some(row=>row.state==='QUARANTINED' &&
        (row.halt_proof?.type!=='FAULT' || row.halt_proof.task!==row.id || !row.halt_proof.evidence?.digest)))
      throw Error('원격 실행의 격리 증명이 없습니다.');
    return result;
  }
  if (reply.status !== 0 || result.status !== 'done' || !result.integration?.proof?.startsWith(option)) throw Error('통합 서명이 없습니다.');
  const [encoded,signature,...extra] = result.integration.proof.slice(option.length).split('.');
  const bytes=Buffer.from(encoded,'base64url');
  if (extra.length || !signature || !verify(null,bytes,policy.publicKey,Buffer.from(signature,'base64url'))) throw Error('통합 서명이 다릅니다.');
  const receipt=JSON.parse(bytes);
  if (receipt.algorithm!==algorithm || receipt.project!==policy.project || receipt.head!==result.head ||
      receipt.ref!==policy.ref || receipt.tree!==result.integration.tree || result.integration.ref!==policy.ref ||
      result.integration.head!==receipt.head ||
      gitText(root,['ls-remote','--refs','--',remote,policy.ref])!==receipt.head+'\t'+policy.ref) throw Error('서명과 수신 브랜치가 일치하지 않습니다.');
  return result;
}

if (process.argv[1] && await realpath(process.argv[1]) === entry) {
  try {
    const [action,path,arg,...extra] = process.argv.slice(2);
    const root = await realpath(path);
    if (action === 'connect' && extra.length === 2) {
      console.log(JSON.stringify(await connect(root,arg,...extra)));
    } else if (extra.length) throw Error('통합 명령 인수 오류');
    else if (action === 'check-receive' && !arg) await checkReceive(root);
    else if (action === 'serve' && !arg) await serveGit(root);
    else if (action === 'pair' && arg) console.log(JSON.stringify(await pair(root,isAbsolute(arg) ? resolve(arg) : arg)));
    else if (action === 'protect' && arg) console.log(JSON.stringify(await protect(root,arg)));
    else throw Error('lubyanka-integration pair <제어 저장소> <수신 URL> 또는 protect <bare 저장소> <공개 정책 파일>');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

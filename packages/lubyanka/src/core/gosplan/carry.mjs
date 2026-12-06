import { isDeepStrictEqual } from 'node:util';
import { hash } from '../shared/project.mjs';

// An intake draft and the user's approval carry over to a new begin of the same order only when nothing the draft read has changed.
export const carryVersion = 1;

export function treeRows(listing) {
  return listing.toString().split('\0').filter(Boolean).map(row=>{
    const tab=row.indexOf('\t'), [mode,type,oid]=row.slice(0,tab).split(' ');
    return {mode,type,oid,path:row.slice(tab+1)};
  });
}

// Names and modes of every tracked path, then the object id of each path the draft read. A folder is the list of what is under it.
export function basisOf({rows,paths,extras={},ledger=null}) {
  const byPath=new Map(rows.map(row=>[row.path,row]));
  const idOf=path=>{
    const row=byPath.get(path);
    if (row) return row.oid;
    const below=rows.filter(item=>item.path.startsWith(path.endsWith('/') ? path : path+'/'));
    return below.length ? hash(JSON.stringify(below.map(item=>[item.path,item.oid]))) : null;
  };
  const files={};
  for (const path of [...new Set(paths)].filter(path=>typeof path==='string' && path).sort()) files[path]=idOf(path);
  return {names:hash(JSON.stringify(rows.map(row=>[row.mode,row.path]))),files,extras:Object.fromEntries(Object.entries(extras).sort()),
    ledger:ledger ? {campaign:ledger.campaign ?? null,revision:ledger.revision ?? null} : null};
}

export const eligible = (archived,now) => Boolean(archived && archived.version===now.version && ['pending','approved'].includes(archived.status) &&
  archived.record?.scopeValidation===2 && isDeepStrictEqual(archived.record.inputs,now.inputs) && now.ancestor===true &&
  isDeepStrictEqual(archived.basis,now.basis) && !now.cancelled);

export const carriedRecord = (archived,{task,head}) => ({...archived.record,task,head});

export const archiveFor = ({state,record,status,basis,via='cli',approval}) => ({version:carryVersion,task:record.task,head:record.head,
  baseline:state.baseline,record,status,...(approval ? {approval} : {}),via,basis});

// The part of an approved result that the seal holds, as the approval that is written again.
export const approvalOf = ({decisions,documents,open,amend,openRead,actions}) => ({decisions,documents,
  ...(open ? {open} : {}),...(amend ? {amend} : {}),...(openRead ? {openRead} : {}),...(actions ? {actions} : {})});

// The reply that the approve step takes, rebuilt from the approval a user once gave.
export function replyFor(record,digest,approval) {
  const {decisions=[],open,amend,openRead,actions}=approval;
  const decision=record.draft.unassumed ? {approveUnassumed:true} :
    {answers:Object.fromEntries(decisions.map(({id,value,selection})=>[id,selection==='text' ? {text:value} : selection]))};
  return {digest,...(!record.amendmentDecision ? {decision} : {}),...(open ? {open} : {}),...(amend ? {amend} : {}),
    ...(openRead ? {openRead} : {}),...(actions ? {actions} : {})};
}

// What a session tells the user when the approval of an earlier task is taken over.
export function noticeFor(intake) {
  const picked=[...(intake.open ?? []),...(intake.openRead ?? []).map(path=>'read:'+path),...(intake.amend ?? []),
    ...Object.entries(intake.actions ?? {}).map(([id,choice])=>id+' '+(choice==='as-written' ? '원문대로' : choice.check))];
  return '이전에 승인한 내용과 같아 승인을 이어받았습니다 · 과업 '+intake.carried.task+(picked.length ? ' · '+picked.join(', ') : '');
}

import {executeNative,identify} from './native-runtime.mjs';
import {checkCancellation,executionContext,runLab} from './src/core/shared/lab.mjs';

export function runVerification(root,tree,checks,args,timeout) {
  if (checks.verifyAdapter===undefined) return runLab(root,tree,checks.image,args,undefined,{timeout,verifyTools:checks.verifyTools});
  if (!['macos','linux','native'].includes(checks.verifyAdapter)) throw Error('검증 어댑터 이름 오류');
  if ((checks.verifyAdapter==='macos' && process.platform!=='darwin') ||
      (checks.verifyAdapter==='linux' && process.platform!=='linux')) throw Error('검증 어댑터와 호스트 운영체제가 다릅니다.');
  identify(checks.image ?? 'native');
  checkCancellation();
  try {return executeNative({root,tree,args,timeout,verifyTools:checks.verifyTools,
    cancelFile:executionContext.getStore()?.marker ?? process.env.LUBYANKA_ACTIVE_CANCEL_FILE},{raw:true});}
  finally {checkCancellation();}
}

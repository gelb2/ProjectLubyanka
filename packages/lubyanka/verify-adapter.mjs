import {executeNative,identify} from './native-runtime.mjs';
import {checkCancellation,executionContext,runLab} from './src/core/shared/lab.mjs';

export function runVerification(root,tree,checks,args,timeout,{measure=false}={}) {
  if (measure && checks.measurementChannel!=='descriptor') throw Error('측정 통로 설정 오류 · 원인: 이 과업의 봉인된 검사에 서술자 측정 통로 표시가 없습니다 · 다음: 새 지시로 gosplan prepare부터 다시 발령해 검사를 새로 봉인하세요.');
  if (checks.verifyAdapter===undefined) return runLab(root,tree,checks.image,args,undefined,{timeout,verifyTools:checks.verifyTools,measure});
  if (!['macos','linux','native'].includes(checks.verifyAdapter)) throw Error('검증 어댑터 이름 오류');
  if ((checks.verifyAdapter==='macos' && process.platform!=='darwin') ||
      (checks.verifyAdapter==='linux' && process.platform!=='linux')) throw Error('검증 어댑터와 호스트 운영체제가 다릅니다.');
  identify(checks.image ?? 'native');
  checkCancellation();
  try {return executeNative({root,tree,args,timeout,verifyTools:checks.verifyTools,
    measure,cancelFile:executionContext.getStore()?.marker ?? process.env.LUBYANKA_ACTIVE_CANCEL_FILE},{raw:true});}
  finally {checkCancellation();}
}

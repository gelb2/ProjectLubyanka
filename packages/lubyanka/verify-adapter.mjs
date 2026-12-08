import {executeNative,identify} from './native-runtime.mjs';
import {SAME,refusal} from './src/core/shared/refusal.mjs';
import {checkCancellation,executionContext,runLab} from './src/core/shared/lab.mjs';

export function runVerification(root,tree,checks,args,timeout,{measure=false}={}) {
  if (measure && checks.measurementChannel!=='descriptor') {
    throw refusal('VERIFY-MEASUREMENT-CHANNEL', 'STATE', '측정 통로 설정 오류', {
      cause: '이 과업의 봉인된 검사에 서술자 측정 통로 표시가 없습니다',
      next: '새 지시로 gosplan prepare부터 다시 발령해 검사를 새로 봉인하세요. 명령은 lubyanka gosplan <Git 루트> prepare <지시 폴더>입니다.',
    });
  }
  if (checks.verifyAdapter===undefined) return runLab(root,tree,checks.image,args,undefined,{timeout,verifyTools:checks.verifyTools,measure});
  if (!['macos','linux','native'].includes(checks.verifyAdapter)) throw refusal('VERIFY-ADAPTER-NAME', 'POLICY', '검증 어댑터 이름 오류', {
    cause: '봉인된 검사의 verifyAdapter가 macos, linux, native 중 하나가 아닙니다.',
    next: '통합 브랜치의 lubyanka.json에서 verifyAdapter를 macos, linux, native 중 하나로 고쳐 반영한 뒤 lubyanka gosplan <Git 루트> prepare <지시 폴더>로 다시 발령하세요.',
  });
  if ((checks.verifyAdapter==='macos' && process.platform!=='darwin') ||
      (checks.verifyAdapter==='linux' && process.platform!=='linux')) {
    throw refusal('VERIFY-ADAPTER-PLATFORM', 'ENVIRONMENT', '검증 어댑터와 호스트 운영체제가 다릅니다.', {
      cause: `봉인된 검사의 verifyAdapter(${checks.verifyAdapter})는 ${checks.verifyAdapter==='macos' ? 'macOS' : 'Linux'}에서만 실행됩니다.`,
      next: `${checks.verifyAdapter==='macos' ? 'macOS' : 'Linux'} 호스트에서 같은 명령을 다시 실행하거나, 통합 브랜치의 lubyanka.json에서 verifyAdapter를 native로 고쳐 반영한 뒤 다시 발령하세요.`,
    });
  }
  identify(checks.image ?? 'native');
  checkCancellation();
  try {return executeNative({root,tree,args,timeout,verifyTools:checks.verifyTools,
    measure,cancelFile:executionContext.getStore()?.marker ?? process.env.LUBYANKA_ACTIVE_CANCEL_FILE},{raw:true});}
  finally {checkCancellation();}
}

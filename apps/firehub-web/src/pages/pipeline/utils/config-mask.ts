/**
 * 서버가 설정(apiConfig·aiConfig)을 가린 스텝인가(WD-1313).
 *
 * 열람 권한 없는 데이터셋을 다루는 API_CALL·AI_CLASSIFY 스텝은 스크립트가 아니라 설정을 통째로 가려 보낸다.
 * 패널(안내만 보임)과 저장(설정을 null 로 보내 서버가 저장본을 유지)이 같은 판정을 쓰도록 한 곳에 둔다.
 */
export function isConfigMasked(step: { scriptMasked?: boolean; scriptType: string }): boolean {
  return !!step.scriptMasked && (step.scriptType === 'API_CALL' || step.scriptType === 'AI_CLASSIFY');
}

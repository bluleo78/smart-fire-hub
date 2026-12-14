import axios from 'axios';

import { extractApiError, isRetryableLoadError } from './api-error';

// AiCredential.incompleteMessage()에서 내려주는 미설정 사유의 첫 문장.
const MISSING_CREDENTIAL_REASONS = [
  'AI API 키 또는 OAuth 토큰이 설정되지 않았습니다.',
  'Claude CLI OAuth 토큰이 설정되지 않았습니다.',
  'AI API 키가 설정되지 않았습니다.',
];

export function classifyProactiveTemplateGenerationError(error: unknown): {
  message: string;
  credentialSetupRequired: boolean;
  retryable: boolean;
} {
  const message = extractApiError(error, '리포트 양식 자동 생성에 실패했습니다.');
  const credentialSetupRequired =
    axios.isAxiosError(error) &&
    error.response?.status === 409 &&
    MISSING_CREDENTIAL_REASONS.some((reason) => message.startsWith(reason));

  return { message, credentialSetupRequired, retryable: isRetryableLoadError(error) };
}

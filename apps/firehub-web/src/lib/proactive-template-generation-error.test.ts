import { describe, expect, it } from 'vitest';

import { classifyProactiveTemplateGenerationError } from './proactive-template-generation-error';

function responseError(status: number, message: string) {
  return { isAxiosError: true, response: { status, data: { message } } };
}

describe('classifyProactiveTemplateGenerationError', () => {
  it.each([
    'AI API 키 또는 OAuth 토큰이 설정되지 않았습니다. 관리자 설정에서 등록하세요.',
    'Claude CLI OAuth 토큰이 설정되지 않았습니다. 관리자 설정에서 토큰을 등록하세요.',
    'AI API 키가 설정되지 않았습니다. 관리자 설정에서 API 키를 등록하세요.',
  ])('classifies a 409 with missing credentials: %s', (message) => {
    expect(classifyProactiveTemplateGenerationError(responseError(409, message))).toEqual({
      message,
      credentialSetupRequired: true,
      retryable: false,
    });
  });

  it.each([
    '이미 같은 이름의 리포트 양식이 있습니다.',
    'AI API 키 또는 OAuth 토큰이 만료되었습니다.',
    '리포트 양식이 설정되지 않았습니다. AI API 키를 확인하세요.',
  ])('preserves a 409 with another cause: %s', (message) => {
    expect(classifyProactiveTemplateGenerationError(responseError(409, message))).toEqual({
      message,
      credentialSetupRequired: false,
      retryable: false,
    });
  });

  it('requires HTTP 409 to classify a missing credential message as a setup issue', () => {
    const message = 'AI API 키가 설정되지 않았습니다. 관리자 설정에서 API 키를 등록하세요.';
    expect(classifyProactiveTemplateGenerationError(responseError(503, message))).toEqual({
      message,
      credentialSetupRequired: false,
      retryable: true,
    });
  });

  it.each([408, 429, 500, 504])('allows retrying HTTP %i', (status) => {
    expect(classifyProactiveTemplateGenerationError(responseError(status, '일시적인 오류입니다.')).retryable).toBe(true);
  });

  it.each([400, 403, 404, 422])('does not allow retrying HTTP %i', (status) => {
    expect(classifyProactiveTemplateGenerationError(responseError(status, '요청을 처리할 수 없습니다.')).retryable).toBe(false);
  });

  it('uses a fallback and allows retrying when the network fails', () => {
    expect(classifyProactiveTemplateGenerationError({ isAxiosError: true, code: 'ERR_NETWORK' })).toEqual({
      message: '리포트 양식 자동 생성에 실패했습니다.',
      credentialSetupRequired: false,
      retryable: true,
    });
  });
});

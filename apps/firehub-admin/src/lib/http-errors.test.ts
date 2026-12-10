import { describe, expect, it, vi } from 'vitest';

import { applyServerFieldErrors, errorCode, listLoadErrorMessage, serverFieldErrors, serverMessage } from './http-errors';

/** axios.isAxiosError 가 인정하는 최소 모양. */
const axiosError = (status: number, message?: string) => ({
  isAxiosError: true,
  response: { status, data: { status, error: 'x', message } },
});

describe('serverMessage', () => {
  it('기본은 400 만 서버 메시지를 돌려준다(기존 호출 호환)', () => {
    expect(serverMessage(axiosError(400, '잘못된 요청'))).toBe('잘못된 요청');
    expect(serverMessage(axiosError(409, '충돌'))).toBeUndefined();
  });

  it('상태 목록을 주면 그 상태들의 메시지를 돌려준다', () => {
    expect(
      serverMessage(axiosError(409, '운영자 계정은 비활성화할 수 없습니다'), [400, 409]),
    ).toBe('운영자 계정은 비활성화할 수 없습니다');
    expect(serverMessage(axiosError(500, '서버 오류'), [400, 409])).toBeUndefined();
  });

  it('axios 에러가 아니면 undefined', () => {
    expect(serverMessage(new Error('x'), [400, 409])).toBeUndefined();
  });
});

describe('errorCode (WD-1237 리뷰 후속)', () => {
  it('axios 에러면 응답의 기계용 코드를 돌려준다', () => {
    const error = {
      isAxiosError: true,
      response: { status: 422, data: { status: 422, error: 'x', message: '접속 실패', code: 'DATA_STORE_PROVISIONING_FAILED' } },
    };
    expect(errorCode(error)).toBe('DATA_STORE_PROVISIONING_FAILED');
  });

  it('코드가 없거나 axios 에러가 아니거나 응답이 없으면 undefined', () => {
    expect(errorCode(axiosError(400, '잘못된 요청'))).toBeUndefined();
    expect(errorCode(new Error('x'))).toBeUndefined();
    expect(errorCode({ isAxiosError: true })).toBeUndefined();
  });

  it('문자열이 아닌 코드는 undefined', () => {
    expect(errorCode({ isAxiosError: true, response: { status: 422, data: { code: 422 } } })).toBeUndefined();
  });
});

describe('serverFieldErrors (WD-311)', () => {
  const withErrors = (status: number, errors?: Record<string, string>) => ({
    isAxiosError: true,
    response: { status, data: { status, error: 'x', message: 'Validation failed', errors } },
  });

  it('400 의 필드 오류 맵을 돌려준다', () => {
    expect(serverFieldErrors(withErrors(400, { name: '공백일 수 없습니다' }))).toEqual({
      name: '공백일 수 없습니다',
    });
  });

  it('필드 오류가 없거나 400 이 아니면 undefined', () => {
    expect(serverFieldErrors(withErrors(400))).toBeUndefined();
    expect(serverFieldErrors(withErrors(400, {}))).toBeUndefined();
    expect(serverFieldErrors(withErrors(422, { name: 'x' }))).toBeUndefined();
    expect(serverFieldErrors(new Error('x'))).toBeUndefined();
  });
});

describe('applyServerFieldErrors (WD-654)', () => {
  const validation400 = (errors: Record<string, string>) => ({
    isAxiosError: true,
    response: { status: 400, data: { status: 400, error: 'x', code: 'VALIDATION_FAILED', message: 'm', errors } },
  });
  type Form = { name: string; slug: string };
  /**
   * `knownFields` 에 `ownerUserId` 까지 넣으려면 폼 타입에도 그 칸이 있어야 타입 체크가 통과한다(WD-1217).
   * 이 테스트는 `ownerUserId` 오류에 대해서는 단언하지 않고 name·slug 와 칸 밖 키만 본다.
   */
  type WideForm = Form & { ownerUserId: string };

  it('아는 칸은 setError, 칸 밖 키(_global·모르는 필드)는 이어서 돌려준다', () => {
    const setError = vi.fn();
    const rest = applyServerFieldErrors<Form>(
      validation400({ name: '이름 오류', _global: '전체 오류', extra: '서버 칸 오류' }),
      setError,
      ['name', 'slug'],
      { shouldFocus: true },
    );
    expect(setError).toHaveBeenCalledTimes(1);
    expect(setError).toHaveBeenCalledWith('name', { message: '이름 오류' }, { shouldFocus: true });
    expect(rest).toBe('전체 오류 서버 칸 오류');
  });

  it('칸 밖 문구가 없으면 빈 문자열, 검증 400 이 아니면 undefined', () => {
    const setError = vi.fn();
    expect(applyServerFieldErrors<Form>(validation400({ slug: 's' }), setError, ['name', 'slug'])).toBe('');
    expect(setError).toHaveBeenCalledWith('slug', { message: 's' }, { shouldFocus: false });
    expect(applyServerFieldErrors<Form>(new Error('x'), setError, ['name'])).toBeUndefined();
  });

  it('dropFields 로 고른 칸의 문구는 칸에도 폼 아래 줄에도 붙이지 않는다(WD-1217)', () => {
    const setError = vi.fn();
    const rest = applyServerFieldErrors<WideForm>(
      validation400({
        name: '이름이 중복됩니다.',
        slug: '이미 사용 중인 식별자입니다: hanbit',
        'dataStore.host': '호스트를 입력하세요.',
      }),
      setError,
      ['name', 'slug', 'ownerUserId'],
      { dropFields: ['slug'] },
    );
    // 남은 name 은 칸에, 칸 밖 키는 줄에 그대로 — drop 은 slug 만 삼킨다.
    expect(setError).toHaveBeenCalledTimes(1);
    expect(setError).toHaveBeenCalledWith('name', { message: '이름이 중복됩니다.' }, { shouldFocus: false });
    expect(rest).toBe('호스트를 입력하세요.');
  });

  it('dropFields 가 없으면 기존 동작 그대로다(WD-1217 회귀)', () => {
    const setError = vi.fn();
    const rest = applyServerFieldErrors<Form>(
      validation400({ slug: '이미 사용 중인 식별자입니다: hanbit' }),
      setError,
      ['name', 'slug'],
    );
    expect(setError).toHaveBeenCalledWith('slug', { message: '이미 사용 중인 식별자입니다: hanbit' }, { shouldFocus: false });
    expect(rest).toBe('');
  });

  it('dropFields 에 든 칸 밖 키는 폼 아래 줄에도 남지 않는다 — 달라진 칸 밖 키도 버린다(WD-1235)', () => {
    const setError = vi.fn();
    const rest = applyServerFieldErrors<Form>(
      validation400({
        slug: '이미 사용 중인 식별자입니다: hanbit',
        'dataStore.host': '호스트를 입력하세요.',
      }),
      setError,
      ['name', 'slug'],
      // 호출부(staleServerFieldKeys)가 보낸 값과 비교해 낡다고 본 칸 밖 키를 dropFields 로 넘긴다.
      { dropFields: ['dataStore.host'] },
    );
    expect(setError).toHaveBeenCalledTimes(1);
    expect(setError).toHaveBeenCalledWith('slug', { message: '이미 사용 중인 식별자입니다: hanbit' }, { shouldFocus: false });
    expect(rest).toBe('');
  });

  it('dropFields 에 없는 칸 밖 키는 폼 아래 줄에 남는다 — 낡지 않은 문구가 통째로 사라지지 않는다(리뷰 후속 #1548 지적 3)', () => {
    const setError = vi.fn();
    const rest = applyServerFieldErrors<Form>(
      validation400({
        slug: '이미 사용 중인 식별자입니다: hanbit',
        'dataStore.host': '호스트를 입력하세요.',
      }),
      setError,
      ['name', 'slug'],
      // dropFields 는 호출자가 낡다고 본 키만 담는다 — 여기서는 바꾼 적 없는 slug 만 낡다.
      { dropFields: ['slug'] },
    );
    expect(setError).not.toHaveBeenCalled();
    expect(rest).toBe('호스트를 입력하세요.');
  });
});

describe('listLoadErrorMessage (WD-1351)', () => {
  const fallback = '테넌트 목록을 불러오지 못했습니다.';

  it('서버 사유가 있으면 상태와 무관하게 그대로 돌려준다', () => {
    expect(listLoadErrorMessage(axiosError(500, 'DB 연결 실패'), '테넌트')).toBe('DB 연결 실패');
    expect(listLoadErrorMessage(axiosError(404, '없음'), '테넌트')).toBe('없음');
  });

  it('서버 사유가 비어 있거나 없으면 대체 문구', () => {
    expect(listLoadErrorMessage(axiosError(500, ''), '테넌트')).toBe(fallback);
    expect(listLoadErrorMessage(axiosError(500), '테넌트')).toBe(fallback);
  });

  it('axios 오류가 아니면 대체 문구', () => {
    expect(listLoadErrorMessage(new Error('x'), '테넌트')).toBe(fallback);
  });
});

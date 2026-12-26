import { describe, expect, it } from 'vitest';

import { signupSchema } from './auth';

/** 가입 이름(WD-2073) — 보이는 글자가 없는 값은 서버가 거절하므로 폼에서 먼저 막는다. */
const valid = { username: 'a@acme.io', password: 'Abcdefg2', confirmPassword: 'Abcdefg2', name: '홍길동', email: '' };

const nameErrors = (name: string) =>
  (signupSchema.safeParse({ ...valid, name }).error?.issues ?? []).filter((i) => i.path[0] === 'name').map((i) => i.message);

describe('signupSchema name', () => {
  it.each(['', '   ', '\u200B', ' \u3164\u200B '])('보이는 글자가 없으면 필수 문구 하나만: %j', (name) => {
    expect(nameErrors(name)).toEqual(['이름을 입력하세요']);
  });

  it('보이는 글자가 있으면 폭 없는 문자가 섞여도 값 그대로 통과한다', () => {
    expect(signupSchema.parse({ ...valid, name: '홍\u200B길동' }).name).toBe('홍\u200B길동');
  });
});

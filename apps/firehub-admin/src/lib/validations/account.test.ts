import { describe, expect, it } from 'vitest';

import { createAccountSchema } from './account';

/** 계정 생성·테넌트 멤버 새 계정 이름(WD-2073) — 보이는 글자가 없는 값은 폼에서 먼저 막는다. */
const valid = { email: 'a@acme.io', name: '홍길동', temporaryPassword: 'Abcdefg2' };

const nameErrors = (name: string) =>
  (createAccountSchema.safeParse({ ...valid, name }).error?.issues ?? []).filter((i) => i.path[0] === 'name').map((i) => i.message);

describe('createAccountSchema name', () => {
  it.each(['', '   ', '\u200B', ' \u3164\u200B '])('보이는 글자가 없으면 필수 문구 하나만: %j', (name) => {
    expect(nameErrors(name)).toEqual(['이름은 필수입니다']);
  });

  it('보이는 글자가 있으면 폭 없는 문자가 섞여도 값 그대로 통과한다', () => {
    expect(createAccountSchema.parse({ ...valid, name: '홍\u200B길동' }).name).toBe('홍\u200B길동');
  });
});

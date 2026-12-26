import { describe, expect, it } from 'vitest';

import { addExistingMemberSchema, updateProfileSchema } from './user';

/** 프로필 이름(WD-2073) — 보이는 글자가 없는 값은 서버가 거절하므로 폼에서 먼저 막는다. */
const nameErrors = (name: string) =>
  (updateProfileSchema.safeParse({ name, email: '' }).error?.issues ?? []).filter((i) => i.path[0] === 'name').map((i) => i.message);

describe('updateProfileSchema name', () => {
  it.each(['', '   ', '\u200B', ' \u3164\u200B '])('보이는 글자가 없으면 필수 문구 하나만: %j', (name) => {
    expect(nameErrors(name)).toEqual(['이름을 입력하세요']);
  });

  it('보이는 글자가 있으면 폭 없는 문자가 섞여도 값 그대로 통과한다', () => {
    expect(updateProfileSchema.parse({ name: '홍\u200B길동', email: '' }).name).toBe('홍\u200B길동');
  });
});

describe('addExistingMemberSchema name', () => {
  // 기존 계정 추가는 이름 칸을 숨기고 보내지도 않으므로 남은 값이 제출을 막으면 안 된다
  it.each(['', '\u200B'])('숨긴 이름 칸의 값은 검사하지 않는다: %j', (name) => {
    expect(addExistingMemberSchema.safeParse({ email: 'a@acme.io', name, temporaryPassword: '', roleIds: [] }).success).toBe(true);
  });
});

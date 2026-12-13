import { describe, expect, it } from 'vitest';

import { createRoleSchema, updateRoleSchema } from './role';

/** 역할 이름 검사가 실제로 위반한 규칙만 오류로 내는지 본다(WD-1525) — 두 규칙을 하나의 정규식으로 묶어
 * 「허용 문자」 오류만 나오던 때는 `1ABC` 처럼 허용 문자만 쓴 값도 거절당해 무엇을 고쳐야 할지 몰랐다.
 * 오류는 항상 정확히 하나여야 한다(가드가 지워져도 메시지만 보고 개수를 놓치지 않도록 여기서 함께 단언한다). */
function nameError(name: string): string | undefined {
  const result = createRoleSchema.safeParse({ name });
  if (result.success) return undefined;
  expect(result.error.issues).toHaveLength(1);
  return result.error.issues[0]?.message;
}

describe('역할 이름 오류 문구 (WD-1525)', () => {
  it('첫 글자만 어긋난 입력에는 첫 글자 규칙 오류를 낸다', () => {
    expect(nameError('1ABC')).toBe('역할 이름은 대문자로 시작해야 합니다');
    expect(nameError('_ABC')).toBe('역할 이름은 대문자로 시작해야 합니다');
  });

  it('허용 문자를 벗어난 입력에는 문자 집합 오류를 낸다', () => {
    expect(nameError('AB-C')).toBe('역할 이름은 대문자, 숫자, 밑줄만 허용됩니다');
    expect(nameError('editor')).toBe('역할 이름은 대문자, 숫자, 밑줄만 허용됩니다');
    expect(nameError('my_role')).toBe('역할 이름은 대문자, 숫자, 밑줄만 허용됩니다');
  });

  it('두 규칙이 다 어긋나도 오류는 하나다', () => {
    const result = createRoleSchema.safeParse({ name: 'a-c' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues).toHaveLength(1);
  });

  it('빈 값은 입력 안내 오류만 낸다', () => {
    // nameError 가 오류 개수까지 단언하므로, 빈 값 가드(`if (!value) return;`)가 지워져도 이 시험이 깨진다.
    expect(nameError('')).toBe('역할 이름을 입력하세요');
    expect(nameError('   ')).toBe('역할 이름을 입력하세요');
  });

  it('규칙에 맞는 이름은 오류 없이 통과한다', () => {
    expect(createRoleSchema.safeParse({ name: 'DATA_EDITOR' }).success).toBe(true);
    expect(createRoleSchema.safeParse({ name: 'A' }).success).toBe(true);
  });

  it('50자 초과는 길이 오류를 낸다', () => {
    expect(nameError('A'.repeat(51))).toBe('역할 이름은 50자 이하여야 합니다');
  });

  it('50자를 넘긴 규칙 위반 입력도 오류는 하나다', () => {
    const result = createRoleSchema.safeParse({ name: 'a'.repeat(51) });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toHaveLength(1);
      expect(result.error.issues[0].message).toBe('역할 이름은 50자 이하여야 합니다');
    }
  });

  it('편집 스키마도 같은 검사를 쓴다', () => {
    const result = updateRoleSchema.safeParse({ name: '1ABC' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.message).toBe('역할 이름은 대문자로 시작해야 합니다');
  });
});

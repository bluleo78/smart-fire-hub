import { describe, expect, it } from 'vitest';

import { countEmailRecipients, externalEmailError, normalizeEmail } from './email-recipients';
import { channelConfigSchema } from './validations/proactive-job';

describe('email-recipients (WD-299)', () => {
  it('normalizeEmail 은 공백을 빼고 소문자로 맞춘다', () => {
    expect(normalizeEmail('  QA@Example.COM ')).toBe('qa@example.com');
  });

  it('대소문자만 다른 외부 이메일과 등록 사용자 주소와 같은 외부 이메일은 한 사람으로 센다', () => {
    // 이슈 재현 config — 등록 사용자 1(qa267low) + 외부 4건 = 실제 3명
    expect(
      countEmailRecipients(
        [28],
        ['QA@Example.COM', 'qa@example.com', 'workloop@example.com', 'qa267low@example.com'],
        ['qa267low@example.com'],
      ),
    ).toBe(3);
  });

  it('등록 사용자 주소를 아직 모르면 외부 이메일끼리만 합친다', () => {
    expect(countEmailRecipients([28], ['a@x.com', 'A@X.com'], [])).toBe(2);
  });

  it('수신자가 없으면 0', () => {
    expect(countEmailRecipients([], [], [])).toBe(0);
  });

  it('외부 이메일로 넣을 수 없는 이유를 알리고, 넣을 수 있으면 빈 문자열이다 (WD-1934)', () => {
    expect(externalEmailError('boss@example', [], [])).toBe('올바른 이메일 형식이 아닙니다');
    expect(externalEmailError(' A@x.com ', ['a@X.com'], [])).toBe('이미 추가된 이메일입니다');
    expect(externalEmailError('A@x.com', [], ['a@x.com'])).toBe('등록 사용자로 이미 선택된 주소입니다');
    expect(externalEmailError(' b@x.com ', ['a@x.com'], ['c@x.com'])).toBe('');
  });

  it.each([
    ['boss@example.com', true],
    ["o'neil@x.com", true],
    ['A.B+c@Ex-ample.co.kr', true],
    ['boss@example.com,', false],
    ['boss@example.com;', false],
    ['<boss@example.com>', false],
    ['홍길동@example.com', false],
    ['a..b@example.com', false],
    ['boss@example', false],
  ])('칸과 저장이 %s 를 같게 판정한다 (WD-1937)', (email, ok) => {
    const channel = { type: 'EMAIL', recipientUserIds: [], recipientEmails: [email] };
    expect(externalEmailError(email, [], [])).toBe(ok ? '' : '올바른 이메일 형식이 아닙니다');
    expect(channelConfigSchema.safeParse(channel).success).toBe(ok);
  });
});

import { describe, expect, it } from 'vitest';

import { flushPendingAllowedIp, IP_INPUT_ERROR, ipFormatError, withoutBlankAllowedIps } from './allowedIps';

// WD-882: 편집 창이 불러올 때 allowedIps 공백 원소를 서버(TriggerService.isBlankEntry — Java trim)와 같은 규칙으로 거른다.
describe('withoutBlankAllowedIps', () => {
  it('공백뿐인 원소(빈 문자열·공백·탭)는 빼고 유효 원소는 순서·모양 그대로 둔다', () => {
    expect(withoutBlankAllowedIps({ allowedIps: ['', ' ', '\t', ' 10.0.0.1', '10.0.0.0/8'] })).toEqual({
      allowedIps: [' 10.0.0.1', '10.0.0.0/8'],
    });
  });

  it('Java trim 이 자르지 않는 유니코드 공백(U+3000·U+00A0)은 서버가 제한으로 보므로 남긴다', () => {
    expect(withoutBlankAllowedIps({ allowedIps: ['　', ' '] })).toEqual({ allowedIps: ['　', ' '] });
  });

  it('Java trim 이 자르는 제어 문자뿐인 원소(U+0001)는 뺀다', () => {
    expect(withoutBlankAllowedIps({ allowedIps: ['\u0001'] })).toEqual({ allowedIps: [] });
  });

  it('문자열이 아닌 원소가 있으면 거르지 않는다 — 서버가 모든 호출을 막는 목록을 「제한 없음」으로 바꾸지 않게', () => {
    const config = { allowedIps: ['', null, '10.0.0.0/8'] };
    expect(withoutBlankAllowedIps(config)).toBe(config);
  });

  it('allowedIps 가 없으면(WD-109) 그대로 둔다', () => {
    const config = { other: 1 };
    expect(withoutBlankAllowedIps(config)).toBe(config);
  });
});

// WD-1193: 제출 시점(Enter 키·추가 버튼)에 입력한 IP 를 목록에 반영하는 순수 함수 — 원본 config 는 절대 변형하지 않는다.
describe('flushPendingAllowedIp / ipFormatError', () => {
  it('flushPendingAllowedIp — 형식이 맞는 입력은 목록 끝에 반영한다 (WD-1193)', () => {
    expect(flushPendingAllowedIp({ allowedIps: ['192.168.1.1'] }, ' 10.0.0.0/8 ')).toEqual({
      config: { allowedIps: ['192.168.1.1', '10.0.0.0/8'] },
      error: null,
    });
  });
  it('flushPendingAllowedIp — 공백 입력은 config 를 그대로 둔다', () => {
    expect(flushPendingAllowedIp({ allowedIps: [] }, '   ')).toEqual({ config: { allowedIps: [] }, error: null });
  });
  it('flushPendingAllowedIp — 형식 오류는 config 를 바꾸지 않고 오류를 준다', () => {
    const config = { allowedIps: [] };
    expect(flushPendingAllowedIp(config, '999.1.1.1')).toEqual({ config, error: IP_INPUT_ERROR });
  });
  it('flushPendingAllowedIp — 이미 있는 값은 중복 추가하지 않는다', () => {
    expect(flushPendingAllowedIp({ allowedIps: ['10.0.0.0/8'] }, '10.0.0.0/8')).toEqual({
      config: { allowedIps: ['10.0.0.0/8'] },
      error: null,
    });
  });
  it('flushPendingAllowedIp — allowedIps 키가 없으면 새 목록을 만든다 (WD-109)', () => {
    expect(flushPendingAllowedIp({}, '10.0.0.1')).toEqual({ config: { allowedIps: ['10.0.0.1'] }, error: null });
  });
  it('ipFormatError — 빈 값과 올바른 값은 null, 잘못된 값은 오류 문구', () => {
    expect(ipFormatError('')).toBeNull();
    expect(ipFormatError('10.0.0.0/33')).toBe(IP_INPUT_ERROR);
    expect(ipFormatError('192.168.1.1')).toBeNull();
  });
});

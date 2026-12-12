/**
 * WD-1475: 상세 폼의 anomaly.enabled 기본값 — 키가 없는 기존 설정을 폼이 false 로 채워 저장하면 서버 폴러(명시적 false 만 건너뜀)가
 * 그 작업의 이상 탐지를 조용히 끈다. 트리거 유형이 ANOMALY·BOTH 이면 키 없음은 켜짐으로 채운다.
 */
import { describe, expect, it } from 'vitest';

import { buildDefaultValues } from './buildDefaultValues';

const job = (triggerType: string, anomaly: Record<string, unknown>) => ({
  name: 'n',
  prompt: 'p',
  templateId: null,
  cronExpression: null,
  timezone: 'Asia/Seoul',
  triggerType,
  config: { channels: ['CHAT'], anomaly },
});

/** WD-1485: 채널이 없는 작업의 편집 폼은 읽기 보기와 같이 서버 기본값(채팅)을 채운다. */
describe('buildDefaultValues channels 기본값 (WD-1485)', () => {
  const chatDefault = [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }];

  it.each([
    ['키 없음', {}],
    ['null', { channels: null }],
    ['빈 목록', { channels: [] }],
  ])('channels %s 이면 채팅 한 칸을 채운다', (_name, config) => {
    expect(buildDefaultValues({ ...job('SCHEDULE', {}), config }).config.channels).toEqual(chatDefault);
  });

  it.each([
    ['문자열', { channels: 'CHAT' }],
    ['맵', { channels: {} }],
  ])('channels 가 %s 이면 기본값을 채우지 않는다', (_name, config) => {
    expect(buildDefaultValues({ ...job('SCHEDULE', {}), config }).config.channels).toEqual([]);
  });
});

/** WD-1487: null·비객체 항목이 섞인 옛 channels 도 편집 폼 기본값이 던지지 않고 읽을 수 있는 항목만 남긴다. */
describe('buildDefaultValues channels 의 읽을 수 없는 항목 (WD-1487)', () => {
  it.each([
    ['[null]', [null], []],
    ['[null, "CHAT"]', [null, 'CHAT'], ['CHAT']],
    ['[42]', [42], []],
    ['[[]]', [[]], []],
  ])('channels 가 %s 이면 던지지 않고 읽을 수 있는 항목만 남긴다', (_name, channels, expectedTypes) => {
    const result = buildDefaultValues({ ...job('SCHEDULE', {}), config: { channels } }).config.channels;
    expect(result.map((c) => c.type)).toEqual(expectedTypes);
    for (const c of result) {
      expect(c.recipientUserIds).toEqual([]);
      expect(c.recipientEmails).toEqual([]);
    }
  });
});

/** WD-1489: 편집 폼도 서버처럼 목록 아닌 수신자 필드는 빈 목록, 목록이면 숫자·문자열만 읽는다. */
describe('buildDefaultValues 수신자 필드 (WD-1489)', () => {
  const channelsOf = (channel: Record<string, unknown>) =>
    buildDefaultValues({ ...job('SCHEDULE', {}), config: { channels: [channel] } }).config.channels;

  it('목록 아닌 recipientUserIds·recipientEmails(문자열·숫자)는 빈 목록으로 채운다', () => {
    expect(channelsOf({ type: 'CHAT', recipientUserIds: '12', recipientEmails: 7 })).toEqual([
      { type: 'CHAT', recipientUserIds: [], recipientEmails: [] },
    ]);
  });

  it('목록이면 userIds 는 숫자만, emails 는 문자열만 남긴다', () => {
    expect(channelsOf({ type: 'EMAIL', recipientUserIds: [1, 'a', null], recipientEmails: ['a@b.c', 3] })).toEqual([
      expect.objectContaining({ recipientUserIds: [1], recipientEmails: ['a@b.c'] }),
    ]);
  });
});

describe('buildDefaultValues anomaly.enabled', () => {
  it.each([
    ['ANOMALY', true],
    ['BOTH', true],
    ['SCHEDULE', false],
  ])('키가 없고 트리거가 %s 면 enabled=%s 로 채운다', (triggerType, expected) => {
    expect(buildDefaultValues(job(triggerType, { metrics: [] })).config.anomaly?.enabled).toBe(expected);
  });

  it.each([
    ['ANOMALY', true],
    ['BOTH', true],
    ['SCHEDULE', false],
  ])('anomaly 객체가 없고 트리거가 %s 면 기본 설정을 채운다(%s)', (triggerType, filled) => {
    const values = buildDefaultValues({ ...job(triggerType, {}), config: { channels: ['CHAT'] } });
    expect(values.config.anomaly !== undefined).toBe(filled);
    if (filled) {
      expect(values.config.anomaly).toMatchObject({ enabled: true, metrics: [], sensitivity: 'medium', cooldownMinutes: 30 });
    }
  });

  it('명시된 false 는 트리거와 상관없이 그대로 둔다', () => {
    expect(buildDefaultValues(job('ANOMALY', { enabled: false, metrics: [] })).config.anomaly?.enabled).toBe(false);
  });
});

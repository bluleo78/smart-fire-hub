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

  // WD-1488: 옛 기대는 「목록이 아닌 값이면 빈 목록」이었으나, 편집기가 채팅을 항상 켜 보이므로 폼 값에도 채팅을 보정한다.
  it.each([
    ['문자열', { channels: 'CHAT' }],
    ['맵', { channels: {} }],
  ])('channels 가 %s 이면 채팅만 채운다(WD-1488)', (_name, config) => {
    expect(buildDefaultValues({ ...job('SCHEDULE', {}), config }).config.channels).toEqual(chatDefault);
  });
});

/** WD-1488: 편집기는 채팅을 항상 켜 보이므로 폼 값에도 채팅이 항상 들어 있어야 저장 값과 어긋나지 않는다. */
describe('buildDefaultValues 채팅 보정 (WD-1488)', () => {
  const chat = { type: 'CHAT', recipientUserIds: [], recipientEmails: [] };
  const build = (channels: unknown) =>
    buildDefaultValues({ ...job('SCHEDULE', {}), config: { channels } }).config.channels;

  it('이메일만 있으면 채팅을 맨 앞에 더하고 이메일의 수신자·모르는 키는 보존한다', () => {
    const email = { type: 'EMAIL', recipientUserIds: [3], recipientEmails: ['a@b.c'], attachPdf: true };
    expect(build([email])).toEqual([chat, email]);
  });

  it('채팅이 이미 있으면(옛 문자열 형식 포함) 중복 없이 그대로 둔다', () => {
    expect(build(['CHAT'])).toEqual([chat]);
    expect(build([' chat '])).toEqual([chat]);
    const c = { type: 'CHAT', recipientUserIds: [7], recipientEmails: [] };
    expect(build([c])).toEqual([c]);
  });

  it('채팅이 뒤쪽에 있으면 순서를 유지하고 앞에 더하지 않는다', () => {
    const email = { type: 'EMAIL', recipientUserIds: [], recipientEmails: [] };
    const c = { type: 'CHAT', recipientUserIds: [7], recipientEmails: [] };
    expect(build([email, c])).toEqual([email, c]);
  });

  it('모르는 type 만 있어 정규화 뒤 빈 목록이면 채팅만 남는다', () => {
    expect(build([{ foo: 1 }, 5])).toEqual([chat]);
  });

  it('새 작업 기본값은 그대로 채팅 하나다', () => {
    expect(buildDefaultValues().config.channels).toEqual([chat]);
  });
});

/**
 * WD-1487: null·비객체 항목이 섞인 옛 channels 도 편집 폼 기본값이 던지지 않고 읽을 수 있는 항목만 남긴다.
 * WD-1488 이후 편집 폼은 채팅이 없으면 채팅을 맨 앞에 더하므로, 읽을 항목이 없는 경우의 기대값은 채팅 하나다.
 */
describe('buildDefaultValues channels 의 읽을 수 없는 항목 (WD-1487)', () => {
  it.each([
    ['[null]', [null], ['CHAT']],
    ['[null, "CHAT"]', [null, 'CHAT'], ['CHAT']],
    ['[42]', [42], ['CHAT']],
    ['[[]]', [[]], ['CHAT']],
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
    // WD-1488: 채팅이 없으면 편집 폼이 채팅을 맨 앞에 더하므로 EMAIL 항목만 골라 본다
    const email = channelsOf({ type: 'EMAIL', recipientUserIds: [1, 'a', null], recipientEmails: ['a@b.c', 3] }).find(
      (c) => c.type === 'EMAIL',
    );
    expect(email).toEqual(expect.objectContaining({ recipientUserIds: [1], recipientEmails: ['a@b.c'] }));
  });
});

/** WD-2097 리뷰 후속: 폴링 주기 키가 없는 메트릭은 서버 폴러와 같은 300초로 채우고, 있는 값은 하한보다 작아도 그대로 둔다. */
describe('buildDefaultValues 메트릭 폴링 주기 (WD-2097)', () => {
  it.each([
    ['키 없음', {}, 300],
    ['null', { pollingInterval: null }, 300],
    ['30', { pollingInterval: 30 }, 30],
    ['120', { pollingInterval: 120 }, 120],
  ])('%s 이면 %s 를 폼 값으로 쓴다', (_name, metric, expected) => {
    const values = buildDefaultValues(job('SCHEDULE', { metrics: [{ id: 'm-1', name: '메트릭', source: 'system', ...metric }] }));
    expect(values.config.anomaly?.metrics).toEqual([{ id: 'm-1', name: '메트릭', source: 'system', pollingInterval: expected }]);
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

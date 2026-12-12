import { describe, expect, it } from 'vitest';

import { hasNoDeliverableChannel, hasUnsupportedChannel, resolveChannelList } from './default-channels';

const DEFAULT_CHANNELS = [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }];

describe('resolveChannelList (WD-1485)', () => {
  it('config 가 없거나 channels 가 없음·null·빈 배열이면 서버 기본값인 채팅 채널과 isDefault=true 를 준다', () => {
    expect(resolveChannelList(null)).toEqual({ channels: DEFAULT_CHANNELS, isDefault: true });
    expect(resolveChannelList(undefined)).toEqual({ channels: DEFAULT_CHANNELS, isDefault: true });
    expect(resolveChannelList({})).toEqual({ channels: DEFAULT_CHANNELS, isDefault: true });
    expect(resolveChannelList({ channels: null })).toEqual({ channels: DEFAULT_CHANNELS, isDefault: true });
    expect(resolveChannelList({ channels: [] })).toEqual({ channels: DEFAULT_CHANNELS, isDefault: true });
  });

  it('읽을 수 있는 배열은 항목을 그대로(type 만 정규화) 돌려주고 isDefault=false 이다', () => {
    const channels = ['CHAT', { type: 'EMAIL', recipientEmails: ['a@b.c'] }];
    expect(resolveChannelList({ channels })).toEqual({ channels, isDefault: false });
  });

  it('type 은 trim·대문자로 읽는다(서버 normalizeType 과 같게, WD-1486)', () => {
    expect(resolveChannelList({ channels: ['webhook', ' chat '] }).channels).toEqual(['WEBHOOK', 'CHAT']);
    expect(resolveChannelList({ channels: [{ type: ' email ', recipientEmails: ['a@b.c'] }] }).channels).toEqual([
      { type: 'EMAIL', recipientEmails: ['a@b.c'] },
    ]);
  });

  it('읽을 항목이 하나도 없는 비어 있지 않은 목록은 채널 없음(기본값 아님)이다 — 서버는 아무 데도 보내지 않는다', () => {
    for (const channels of [[{}], [{ type: null }], [{ recipientUserIds: [] }], [42], [null], [''], [' '], [{ type: ' ' }]]) {
      expect(resolveChannelList({ channels })).toEqual({ channels: [], isDefault: false });
    }
  });

  it('읽을 수 없는 항목은 버리고 읽을 수 있는 항목만 남긴다', () => {
    expect(resolveChannelList({ channels: [{}, 'email', 7, { type: 'chat' }] }).channels).toEqual(['EMAIL', { type: 'CHAT' }]);
  });

  it('null·빈 배열 항목이 섞여도 던지지 않고 읽을 수 있는 항목만 남긴다 (WD-1487)', () => {
    expect(resolveChannelList({ channels: [null, 'chat'] })).toEqual({ channels: ['CHAT'], isDefault: false });
    expect(resolveChannelList({ channels: [[]] })).toEqual({ channels: [], isDefault: false });
  });

  // WD-1489: 서버는 모르는 type 을 어느 채널로도 보내지 않으므로 화면도 숨긴다
  it('모르는 type(문자열·객체)은 버리고, 모르는 type 뿐이면 채널 없음(기본값 아님)이다', () => {
    expect(resolveChannelList({ channels: ['SMS'] })).toEqual({ channels: [], isDefault: false });
    expect(resolveChannelList({ channels: [{ type: 'SMS' }] })).toEqual({ channels: [], isDefault: false });
    expect(resolveChannelList({ channels: ['SMS', 'chat'] }).channels).toEqual(['CHAT']);
    // Object 프로토타입 키도 모르는 type 이다
    expect(resolveChannelList({ channels: ['constructor', { type: 'toString' }] }).channels).toEqual([]);
  });

  it('목록 아닌 recipientUserIds·recipientEmails 는 빈 목록으로 읽는다', () => {
    expect(resolveChannelList({ channels: [{ type: 'CHAT', recipientUserIds: '12' }] }).channels).toEqual([
      { type: 'CHAT', recipientUserIds: [] },
    ]);
    expect(resolveChannelList({ channels: [{ type: 'EMAIL', recipientEmails: { a: 1 } }] }).channels).toEqual([
      { type: 'EMAIL', recipientEmails: [] },
    ]);
  });

  it('수신자 목록은 userIds 는 숫자만, emails 는 문자열만 남기고 다른 속성은 유지한다', () => {
    const { channels } = resolveChannelList({
      channels: [{ type: 'EMAIL', recipientUserIds: [1, 'a', null], recipientEmails: ['a@b.c', 3], attachPdf: true }],
    });
    expect(channels).toEqual([{ type: 'EMAIL', recipientUserIds: [1], recipientEmails: ['a@b.c'], attachPdf: true }]);
  });

  it('배열이 아닌 값(문자열·맵)은 기본값으로 보지 않고 빈 목록으로 읽는다', () => {
    expect(resolveChannelList({ channels: 'CHAT' })).toEqual({ channels: [], isDefault: false });
    expect(resolveChannelList({ channels: { type: 'CHAT' } })).toEqual({ channels: [], isDefault: false });
  });
});

describe('hasNoDeliverableChannel (WD-1492)', () => {
  it.each([
    ['SLACK 만', { channels: ['SLACK'] }],
    ['모르는 type 만', { channels: ['SMS'] }],
    ['빈 객체 항목', { channels: [{}] }],
    ['숫자 항목', { channels: [42] }],
    ['WEBHOOK 객체', { channels: [{ type: 'WEBHOOK' }] }],
    ['KAKAO 만', { channels: ['KAKAO'] }],
  ])('%s 이면 true — 서버가 채팅·이메일 어느 쪽으로도 보내지 않는다', (_n, config) => {
    expect(hasNoDeliverableChannel(config)).toBe(true);
  });

  it.each([
    ['channels 없음', {}],
    ['빈 목록', { channels: [] }],
    ['null 설정', null],
    ['CHAT', { channels: ['CHAT'] }],
    ['EMAIL', { channels: ['EMAIL'] }],
    ['CHAT 객체', { channels: [{ type: 'CHAT' }] }],
    ['소문자 혼합', { channels: ['slack', 'email'] }],
  ])('%s 이면 false', (_n, config) => {
    expect(hasNoDeliverableChannel(config as Record<string, unknown> | null)).toBe(false);
  });
});

describe('hasUnsupportedChannel (WD-1492 리뷰 후속)', () => {
  it.each([
    ['Slack 문자열', { channels: ['SLACK'] }],
    ['카카오 객체', { channels: [{ type: 'KAKAO' }] }],
    ['채팅과 섞인 Slack', { channels: [{ type: 'CHAT' }, { type: 'SLACK' }] }],
    ['소문자 type', { channels: ['kakao'] }],
  ])('%s 이면 true', (_n, config) => {
    expect(hasUnsupportedChannel(config as Record<string, unknown>)).toBe(true);
  });

  it.each([
    ['config 없음', null],
    ['channels 없음(기본값 채팅)', {}],
    ['CHAT·EMAIL', { channels: ['CHAT', { type: 'EMAIL' }] }],
    ['웹훅만', { channels: [{ type: 'WEBHOOK' }] }],
    ['읽을 수 없는 항목', { channels: [null, 3, {}] }],
  ])('%s 이면 false', (_n, config) => {
    expect(hasUnsupportedChannel(config as Record<string, unknown> | null)).toBe(false);
  });
});

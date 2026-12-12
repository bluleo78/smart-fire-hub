import { describe, expect, it } from 'vitest';

import { resolveChannelList } from './default-channels';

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

  it('배열이 아닌 값(문자열·맵)은 기본값으로 보지 않고 빈 목록으로 읽는다', () => {
    expect(resolveChannelList({ channels: 'CHAT' })).toEqual({ channels: [], isDefault: false });
    expect(resolveChannelList({ channels: { type: 'CHAT' } })).toEqual({ channels: [], isDefault: false });
  });
});

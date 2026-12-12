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

  it('비어 있지 않은 배열은 그대로, isDefault=false 로 돌려준다', () => {
    const channels = ['CHAT', { type: 'EMAIL', recipientEmails: ['a@b.c'] }];
    const result = resolveChannelList({ channels });
    expect(result.channels).toBe(channels);
    expect(result.isDefault).toBe(false);
  });

  it('배열이 아닌 값(문자열·맵)은 기본값으로 보지 않고 빈 목록으로 읽는다', () => {
    expect(resolveChannelList({ channels: 'CHAT' })).toEqual({ channels: [], isDefault: false });
    expect(resolveChannelList({ channels: { type: 'CHAT' } })).toEqual({ channels: [], isDefault: false });
  });
});

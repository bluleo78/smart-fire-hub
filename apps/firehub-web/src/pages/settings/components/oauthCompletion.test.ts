import { describe, expect, it } from 'vitest';

import type { ChannelSetting, ChannelType } from '@/api/channels';

import { isOAuthCompleted } from './oauthCompletion';

/**
 * 시험용 채널 설정을 만든다. 적지 않은 칸은 연결 안 됨·재인증 불필요·워크스페이스 없음이다.
 */
function setting(
  channel: ChannelType,
  over: Partial<Omit<ChannelSetting, 'channel'>> = {},
): ChannelSetting {
  return {
    channel,
    enabled: true,
    connected: false,
    needsReauth: false,
    displayAddress: null,
    oauthStartUrl: null,
    slackLink: null,
    workspaceId: null,
    ...over,
  };
}

describe('isOAuthCompleted (WD-2033)', () => {
  // 표의 각 행: 이름, 앞 설정, 뒤 설정(undefined 면 응답에 채널 없음), 기대값
  it.each<[string, ChannelSetting, ChannelSetting | undefined, boolean]>([
    ['카카오 새 연결', setting('KAKAO'), setting('KAKAO', { connected: true }), true],
    [
      '카카오 재연결',
      setting('KAKAO', { needsReauth: true }),
      setting('KAKAO', { connected: true }),
      true,
    ],
    [
      '만료된 카카오 그대로',
      setting('KAKAO', { needsReauth: true }),
      setting('KAKAO', { needsReauth: true }),
      false,
    ],
    [
      '연결됐지만 재인증 필요',
      setting('KAKAO', { needsReauth: true }),
      setting('KAKAO', { connected: true, needsReauth: true }),
      false,
    ],
    [
      '카카오 전후 같음',
      setting('KAKAO', { connected: true }),
      setting('KAKAO', { connected: true }),
      false,
    ],
    ['슬랙 설치(개인 연결 전)', setting('SLACK'), setting('SLACK', { workspaceId: 7 }), true],
    [
      '슬랙 다른 워크스페이스',
      setting('SLACK', { workspaceId: 7, needsReauth: true }),
      setting('SLACK', { workspaceId: 8, needsReauth: true }),
      true,
    ],
    [
      '슬랙 재인증 풀림',
      setting('SLACK', { connected: true, needsReauth: true, workspaceId: 7 }),
      setting('SLACK', { connected: true, workspaceId: 7 }),
      true,
    ],
    [
      '슬랙 전후 같음',
      setting('SLACK', { needsReauth: true, workspaceId: 7 }),
      setting('SLACK', { needsReauth: true, workspaceId: 7 }),
      false,
    ],
    [
      '슬랙 앱 제거로 풀림',
      setting('SLACK', { needsReauth: true, workspaceId: 7 }),
      setting('SLACK'),
      false,
    ],
    [
      '연결된 슬랙 전후 같음',
      setting('SLACK', { connected: true, workspaceId: 7 }),
      setting('SLACK', { connected: true, workspaceId: 7 }),
      false,
    ],
    [
      '슬랙 재인증 풀림(연결 없이 워크스페이스만)',
      setting('SLACK', { needsReauth: true, workspaceId: 7 }),
      setting('SLACK', { workspaceId: 7 }),
      true,
    ],
    [
      '슬랙 재인증 풀림(워크스페이스 없이 연결만)',
      setting('SLACK', { connected: true, needsReauth: true }),
      setting('SLACK', { connected: true }),
      true,
    ],
    ['응답에 채널 없음', setting('KAKAO'), undefined, false],
  ])('%s', (_name, before, after, expected) => {
    expect(isOAuthCompleted(before, after)).toBe(expected);
  });
});

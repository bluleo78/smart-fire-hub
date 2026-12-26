import { client } from './client';

/** 채널 종류 */
export type ChannelType = 'CHAT' | 'EMAIL' | 'KAKAO' | 'SLACK';

/**
 * 채널 설정 응답 타입 — 백엔드 ChannelSettingResponse DTO와 일치
 *
 * - workspaceId: SLACK 전용 식별자. 워크스페이스 OAuth 설치가 완료되었으나 사용자 binding이 없는 상태에서
 *   계정 연동 칸(SlackLinkPanel)이 어느 워크스페이스로 link-user 호출할지 결정하기 위해 노출된다.
 *   설치 전·다른 채널·일반 환경에서는 null.
 */
export interface ChannelSetting {
  channel: ChannelType;
  enabled: boolean;
  connected: boolean;
  needsReauth: boolean;
  displayAddress: string | null;
  oauthStartUrl: string | null;
  workspaceId: number | null;
  /** SLACK 본인 확인 진행 상태(WD-2017) — 워크스페이스가 있는 미연결 Slack 만 값이 있다 */
  slackLink: SlackLinkState | null;
}

/** Slack 본인 확인 진행 상태 — 백엔드 ChannelSettingResponse.SlackLinkState 와 일치 */
export interface SlackLinkState {
  /** 예전 연결이 본인 확인을 기다리는지 — 확인 전까지 알림·AI 대화가 멈춘다 */
  needsVerification: boolean;
  /** 그 연결에 적어 둔 회원 ID */
  slackUserId: string | null;
  /** 보내 놓고 아직 쓸 수 있는 코드 — 새로고침해도 코드 단계를 이어 가게 한다 */
  pendingCode: { slackUserId: string; expiresAt: string } | null;
}

/**
 * 전체 채널 설정 목록 조회
 * GET /api/v1/channels/settings
 */
export async function getChannelSettings() {
  return client.get<ChannelSetting[]>('/channels/settings');
}

/**
 * 채널 활성화 여부 변경
 * PATCH /api/v1/channels/settings/{channel}/preference
 */
export async function updateChannelPreference(channel: ChannelType, enabled: boolean) {
  return client.patch<void>(`/channels/settings/${channel}/preference`, { enabled });
}

/**
 * 채널 OAuth 연결 해제
 * DELETE /api/v1/channels/settings/{channel}
 */
export async function disconnectChannel(channel: ChannelType) {
  return client.delete<void>(`/channels/settings/${channel}`);
}

/**
 * OAuth 인증 URL 조회 — 팝업이 Bearer 헤더를 전달할 수 없으므로, 먼저 이 API를 호출하여
 * 실제 OAuth 인증 URL을 받은 뒤 해당 URL을 팝업으로 직접 연다.
 */
export async function getOAuthUrl(path: string) {
  return client.get<{ url: string }>(path.replace('/api/v1', ''));
}

/** 채널 테스트 발송 응답 — 백엔드 ChannelTestResult DTO와 일치 */
export interface ChannelTestResponse {
  success: boolean;
  message: string;
}

/**
 * 채널 테스트 발송
 * POST /api/v1/channels/settings/{channel}/test
 *
 * 200 OK + success: true/false 형태로 반환된다.
 * SMTP 테스트(/admin/settings 이메일 탭)와 동일한 응답 형태로 통일.
 */
export async function testChannel(channel: ChannelType) {
  return client.post<ChannelTestResponse>(`/channels/settings/${channel}/test`);
}

/**
 * Slack 연결 1단계 — 입력한 회원 ID 의 Slack DM 으로 6자리 확인 코드를 보낸다(WD-2017).
 * POST /api/v1/oauth/slack/link-user
 *
 * 응답의 slackUserId 는 서버가 정규화한 값이라 확인 요청에 그대로 쓴다. 실패는 4xx/503 + 안내 문구.
 */
export async function requestSlackLinkCode(workspaceId: number, slackUserId: string) {
  return client.post<{ slackUserId: string; expiresAt: string }>('/oauth/slack/link-user', {
    workspaceId,
    slackUserId,
  });
}

/**
 * Slack 연결 2단계 — DM 으로 받은 코드가 맞으면 서버가 연결을 저장한다(WD-2017).
 * POST /api/v1/oauth/slack/link-user/confirm (204)
 */
export async function confirmSlackLinkCode(workspaceId: number, slackUserId: string, code: string) {
  return client.post<void>('/oauth/slack/link-user/confirm', { workspaceId, slackUserId, code });
}

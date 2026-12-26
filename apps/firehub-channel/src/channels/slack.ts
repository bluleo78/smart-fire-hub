import axios from 'axios';

const SLACK_API = 'https://slack.com/api';

/**
 * 토큰이 폐기·비활성되어 더 이상 쓸 수 없음을 뜻하는 Slack 오류 코드 집합.
 * 재시도해도 복구되지 않으므로 일시 장애(503)가 아니라 401 auth_error 로 답해
 * API 가 워크스페이스를 「재인증 필요」로 표시하게 한다.
 * API 의 SlackOAuthService.TOKEN_REVOKED_ERRORS 와 같은 목록이어야 한다 — 한쪽을 바꾸면 다른 쪽도 바꾼다(WD-2035).
 */
const SLACK_AUTH_ERRORS: ReadonlySet<string> = new Set([
  'token_revoked',
  'account_inactive',
  'invalid_auth',
  'token_expired',
  'not_authed',
]);

interface SendMessageParams {
  botToken: string;
  channel: string;
  text: string;
  threadTs?: string;
  blocks?: unknown[];
}

interface ReactionParams {
  botToken: string;
  channel: string;
  timestamp: string;
  name: string;
}

interface EphemeralParams {
  botToken: string;
  channel: string;
  user: string;
  text: string;
}

export async function sendSlackMessage(params: SendMessageParams): Promise<{ ok: boolean; ts?: string }> {
  const { data } = await axios.post(
    `${SLACK_API}/chat.postMessage`,
    {
      channel: params.channel,
      text: params.text,
      ...(params.threadTs ? { thread_ts: params.threadTs } : {}),
      ...(params.blocks ? { blocks: params.blocks } : {}),
    },
    { headers: { Authorization: `Bearer ${params.botToken}`, 'Content-Type': 'application/json' } },
  );
  if (!data.ok) {
    const code: string = data.error ?? 'slack_error';
    if (SLACK_AUTH_ERRORS.has(code)) {
      // 봇 토큰 원문은 로그에 남기지 않고 Slack 오류 코드만 남긴다.
      console.warn(`[slack] 인증 오류로 발송 실패: ${code}`);
      throw new Error('auth_error');
    }
    throw new Error(code);
  }
  return data as { ok: boolean; ts?: string };
}

export async function addSlackReaction(params: ReactionParams): Promise<void> {
  const { data } = await axios.post(
    `${SLACK_API}/reactions.add`,
    { channel: params.channel, timestamp: params.timestamp, name: params.name },
    { headers: { Authorization: `Bearer ${params.botToken}`, 'Content-Type': 'application/json' } },
  );
  if (!data.ok && data.error !== 'already_reacted') throw new Error(data.error ?? 'reaction_error');
}

export async function postSlackEphemeral(params: EphemeralParams): Promise<void> {
  const { data } = await axios.post(
    `${SLACK_API}/chat.postEphemeral`,
    { channel: params.channel, user: params.user, text: params.text },
    { headers: { Authorization: `Bearer ${params.botToken}`, 'Content-Type': 'application/json' } },
  );
  if (!data.ok) throw new Error(data.error ?? 'ephemeral_error');
}

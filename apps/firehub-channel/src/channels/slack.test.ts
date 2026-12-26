import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import nock from 'nock';
import { sendSlackMessage, addSlackReaction, postSlackEphemeral } from './slack.js';

const BOT_TOKEN = 'xoxb-test';
const CHANNEL = 'C123';

beforeEach(() => nock.cleanAll());
afterEach(() => { if (!nock.isDone()) throw new Error('nock pending: ' + nock.pendingMocks()); });

describe('sendSlackMessage', () => {
  it('DM 전송 성공', async () => {
    nock('https://slack.com')
      .post('/api/chat.postMessage')
      .reply(200, { ok: true, ts: '123.456' });

    await expect(sendSlackMessage({ botToken: BOT_TOKEN, channel: CHANNEL, text: '안녕' })).resolves.toMatchObject({ ok: true });
  });

  it('스레드 답글 전송', async () => {
    nock('https://slack.com')
      .post('/api/chat.postMessage')
      .reply(200, { ok: true, ts: '123.789' });

    await expect(sendSlackMessage({ botToken: BOT_TOKEN, channel: CHANNEL, text: '답글', threadTs: '123.456' })).resolves.toMatchObject({ ok: true });
  });

  it('Slack API 오류 → 에러 throw', async () => {
    nock('https://slack.com')
      .post('/api/chat.postMessage')
      .reply(200, { ok: false, error: 'channel_not_found' });

    await expect(sendSlackMessage({ botToken: BOT_TOKEN, channel: CHANNEL, text: '실패' })).rejects.toThrow('channel_not_found');
  });
});

describe('addSlackReaction', () => {
  it('reaction 추가 성공', async () => {
    nock('https://slack.com')
      .post('/api/reactions.add')
      .reply(200, { ok: true });

    await expect(addSlackReaction({ botToken: BOT_TOKEN, channel: CHANNEL, timestamp: '123.456', name: 'eyes' })).resolves.toBeUndefined();
  });
});

describe('postSlackEphemeral', () => {
  it('ephemeral 전송 성공', async () => {
    nock('https://slack.com')
      .post('/api/chat.postEphemeral')
      .reply(200, { ok: true });

    await expect(postSlackEphemeral({ botToken: BOT_TOKEN, channel: CHANNEL, user: 'U123', text: '안내' })).resolves.toBeUndefined();
  });
});

describe('sendSlackMessage 인증 오류', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { warnSpy.mockRestore(); });

  // 토큰이 폐기·비활성된 경우 Slack 이 주는 코드들 — 재시도해도 소용없는 끊김이다.
  it.each(['token_revoked', 'account_inactive', 'invalid_auth', 'token_expired', 'not_authed'])(
    '%s → auth_error 로 throw, 토큰 없이 코드만 로그',
    async (code) => {
      nock('https://slack.com')
        .post('/api/chat.postMessage')
        .reply(200, { ok: false, error: code });

      await expect(sendSlackMessage({ botToken: BOT_TOKEN, channel: CHANNEL, text: '실패' })).rejects.toThrow(/^auth_error$/);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(code));
      expect(warnSpy.mock.calls.flat().join(' ')).not.toContain(BOT_TOKEN);
    },
  );

  // 인증 오류가 아닌 Slack 오류(권한 부족 등)는 원래 코드를 그대로 던져 일시 장애(503)로 남긴다.
  it('missing_scope → 원래 코드 그대로 throw', async () => {
    nock('https://slack.com')
      .post('/api/chat.postMessage')
      .reply(200, { ok: false, error: 'missing_scope' });

    await expect(sendSlackMessage({ botToken: BOT_TOKEN, channel: CHANNEL, text: '실패' })).rejects.toThrow('missing_scope');
  });
});

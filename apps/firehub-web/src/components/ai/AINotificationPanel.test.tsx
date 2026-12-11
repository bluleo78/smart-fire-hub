/**
 * AINotificationPanel — 열 수 없는 리포트 알림 제목 회귀 테스트 (WD-1442)
 *
 * 리포트 등급이 내 보안 등급보다 높으면 서버가 AI 가 지은 제목 대신 작업 이름을 title 로 내려준다.
 * 화면이 제목을 가공하지 않고 그대로 그리는지(목록 항목 글자·접근성 이름) 실제 요청(MSW)으로 확인한다.
 */
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import type { ProactiveMessage } from '../../api/proactive';
import { REPORT_LEVEL_BLOCKED_MESSAGE } from '../../lib/api-error';
import { AINotificationPanel } from './AINotificationPanel';

/** 등급 때문에 막힌 메시지 — 서버가 내려주는 모양(title·content.title 이 작업 이름, summary 없음) */
const blockedMessage: ProactiveMessage = {
  id: 11,
  userId: 1,
  jobId: 7,
  executionId: 70,
  jobName: '주간 감사 리포트',
  title: '주간 감사 리포트',
  content: { title: '주간 감사 리포트' },
  messageType: 'REPORT',
  read: true,
  createdAt: '2026-11-09T00:00:00',
  canViewReport: false,
  reportLevelBlocked: true,
};

describe('AINotificationPanel 열 수 없는 리포트 제목 (WD-1442)', () => {
  it('막힌 알림은 목록에서 작업 이름 제목·등급 안내로 보이고 항목 이름도 그 제목이다', async () => {
    renderScreen(<AINotificationPanel onClose={() => {}} onAskAI={() => {}} />, {
      handlers: [
        http.get('/api/v1/proactive/messages', () => HttpResponse.json([blockedMessage])),
        // 헤더 배지용 안 읽음 집계 — 이 메시지는 읽음이라 0
        http.get('/api/v1/proactive/messages/unread-count', () => HttpResponse.json({ count: 0 })),
      ],
    });

    // 항목의 접근성 이름이 작업 이름 제목을 쓴다(읽음 상태라 「안 읽음」 접미사 없음)
    const item = await screen.findByRole('button', { name: 'AI 인사이트: 주간 감사 리포트' });
    expect(item).toHaveTextContent('주간 감사 리포트');
    // 미리보기 자리에는 요약 대신 등급 안내
    expect(item).toHaveTextContent(REPORT_LEVEL_BLOCKED_MESSAGE);
    // AI 가 지은 제목 문구는 어디에도 없다
    expect(screen.queryByText('AI가 지은 비밀 제목')).toBeNull();
    expect(screen.queryByRole('button', { name: /AI가 지은 비밀 제목/ })).toBeNull();
  });
});

/**
 * ActivityFeedCard 빈 상태 버튼 분기 시험 (WD-1506)
 *
 * 활동이 없을 때 버튼은 「파이프라인이 있는가」로 갈린다 — 0개면 「새 파이프라인」(쓰기 권한 필요),
 * 있으면 「파이프라인 목록」, 조회 권한이 없으면 버튼 없음. 옛 「파이프라인 실행하기」는 어디에도 없어야 한다.
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import { ActivityFeedCard } from './ActivityFeedCard';

type Props = Parameters<typeof ActivityFeedCard>[0];

/** 활동 0건 응답 */
const emptyActivity = http.get('/api/v1/dashboard/activity', () => HttpResponse.json({ items: [], totalCount: 0, hasMore: false }));

/** 활동 0건 핸들러(emptyActivity)를 얹어 렌더하고 빈 상태 문구가 뜰 때까지 기다린다 */
async function renderEmpty(props: Props) {
  const view = renderScreen(<ActivityFeedCard {...props} />, { handlers: [emptyActivity] });
  await screen.findByText('활동 내역이 없습니다.');
  return view;
}

describe('ActivityFeedCard 빈 상태 버튼 (WD-1506)', () => {
  it('파이프라인 0개 + 조회·쓰기 권한이면 「새 파이프라인」이 /pipelines/new 로 이동한다', async () => {
    const { user, location } = await renderEmpty({ canReadPipeline: true, canWritePipeline: true, pipelineTotal: 0 });
    await user.click(screen.getByRole('button', { name: '새 파이프라인' }));
    await waitFor(() => expect(location()).toBe('/pipelines/new'));
    expect(screen.queryByRole('button', { name: '파이프라인 실행하기' })).toBeNull();
  });

  it('파이프라인 0개 + 조회만이면 버튼이 없다', async () => {
    await renderEmpty({ canReadPipeline: true, canWritePipeline: false, pipelineTotal: 0 });
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
    expect(screen.queryByRole('button', { name: '파이프라인 목록' })).toBeNull();
    expect(screen.queryByRole('button', { name: '파이프라인 실행하기' })).toBeNull();
  });

  it('파이프라인이 있으면 「파이프라인 목록」이 /pipelines 로 이동한다', async () => {
    const { user, location } = await renderEmpty({ canReadPipeline: true, canWritePipeline: true, pipelineTotal: 3 });
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
    await user.click(screen.getByRole('button', { name: '파이프라인 목록' }));
    await waitFor(() => expect(location()).toBe('/pipelines'));
  });

  it('개수를 아직 모르면(undefined) 「파이프라인 목록」을 보인다', async () => {
    await renderEmpty({ canReadPipeline: true, canWritePipeline: true, pipelineTotal: undefined });
    expect(screen.getByRole('button', { name: '파이프라인 목록' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
  });

  it('조회 권한이 없으면 버튼이 없다', async () => {
    await renderEmpty({ canReadPipeline: false, canWritePipeline: true, pipelineTotal: 0 });
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
    expect(screen.queryByRole('button', { name: '파이프라인 목록' })).toBeNull();
    expect(screen.queryByRole('button', { name: '파이프라인 실행하기' })).toBeNull();
  });

  it('필터 때문에 비면 「필터 초기화」가 보이고 파이프라인 버튼은 없다', async () => {
    const { user } = renderScreen(
      <ActivityFeedCard canReadPipeline canWritePipeline pipelineTotal={0} />,
      { handlers: [emptyActivity] },
    );
    await screen.findByText('활동 내역이 없습니다.');
    await user.click(screen.getByRole('button', { name: '파이프라인' }));
    await screen.findByRole('button', { name: '필터 초기화' });
    expect(screen.queryByRole('button', { name: '새 파이프라인' })).toBeNull();
    expect(screen.queryByRole('button', { name: '파이프라인 목록' })).toBeNull();
  });
});

/**
 * 활동 행 제목 줄 수 제한 시험 (WD-1534)
 *
 * 긴 제목이 3줄 이상으로 늘어나 행 높이가 들쭉날쭉해지던 문제 — 제목은 2줄로 자르고(line-clamp-2)
 * 잘린 전체 제목은 title(hover)로 보인다. 설명은 기존대로 한 줄 truncate + title 을 유지한다.
 */
describe('ActivityFeedCard 행 제목 (WD-1534)', () => {
  const longTitle = '데이터셋 「' + '아주긴이름'.repeat(20) + '」 가져오기 완료';
  const shortTitle = '파이프라인 실행 성공';

  /** 긴 제목·짧은 제목 두 항목을 돌려주는 활동 응답 */
  const twoItems = http.get('/api/v1/dashboard/activity', () =>
    HttpResponse.json({
      items: [
        { id: 1, eventType: 'DATASET_CREATED', title: longTitle, description: '설명', occurredAt: '2026-04-06T10:00:00', isResolved: true },
        { id: 2, eventType: 'DATASET_CREATED', title: shortTitle, description: '짧은 설명', occurredAt: '2026-04-06T09:00:00', isResolved: true },
      ],
      totalCount: 2,
      hasMore: false,
      listVersion: 'v1',
    }),
  );

  it('긴 제목은 2줄로 제한(line-clamp-2)되고 전체 제목이 title 로 붙는다', async () => {
    renderScreen(<ActivityFeedCard canReadPipeline canWritePipeline pipelineTotal={1} />, { handlers: [twoItems] });
    const title = await screen.findByText(longTitle);
    expect(title).toHaveAttribute('title', longTitle);
    expect(title).toHaveClass('line-clamp-2');
    // 공백 없는 긴 단어도 칸 밖으로 넘치지 않게 break-words 는 유지
    expect(title).toHaveClass('break-words');
  });

  it('짧은 제목에도 title 이 붙는다', async () => {
    renderScreen(<ActivityFeedCard canReadPipeline canWritePipeline pipelineTotal={1} />, { handlers: [twoItems] });
    const title = await screen.findByText(shortTitle);
    expect(title).toHaveAttribute('title', shortTitle);
  });

  it('설명은 한 줄 말줄임(truncate)과 title 을 그대로 유지한다', async () => {
    renderScreen(<ActivityFeedCard canReadPipeline canWritePipeline pipelineTotal={1} />, { handlers: [twoItems] });
    const description = await screen.findByText('설명');
    expect(description).toHaveClass('truncate');
    expect(description).toHaveAttribute('title', '설명');
  });
});

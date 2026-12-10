import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import type { ReportTemplateSummary } from '@/api/proactive';
import * as formatters from '@/lib/formatters';

import { CustomTemplateCard } from './CustomTemplateCard';

/** 테스트용 커스텀 양식 — 카드가 쓰는 필드만 채운다 */
const template: ReportTemplateSummary = {
  id: 7,
  name: '주간 통계 리포트',
  description: '주간 요약',
  sectionCount: 2,
  builtin: false,
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2024-01-02T00:00:00Z',
};

describe('CustomTemplateCard', () => {
  it('이름 링크는 상세 경로를 가리키고, 카드 클릭만 onOpen 을 부른다', () => {
    const onOpen = vi.fn();
    render(
      <MemoryRouter>
        <CustomTemplateCard template={template} onOpen={onOpen} />
      </MemoryRouter>,
    );
    const link = screen.getByRole('link', { name: '주간 통계 리포트' });
    expect(link).toHaveAttribute('href', '/ai-insights/templates/7');

    // 링크 클릭은 번지지 않아 카드 onClick(onOpen)이 불리지 않는다(이중 이동 방지)
    fireEvent.click(link);
    expect(onOpen).not.toHaveBeenCalled();

    // 카드 본문(설명) 클릭은 onOpen(id) 를 부른다
    fireEvent.click(screen.getByText('주간 요약'));
    expect(onOpen).toHaveBeenCalledWith(7);
  });

  it('같은 template·onOpen 참조로 다시 렌더해도 카드는 다시 그려지지 않는다(memo)', () => {
    const onOpen = vi.fn();
    // 카드가 렌더될 때마다 한 번 부르는 formatDateTimeMinute 로 카드 렌더 횟수를 센다.
    // (React.Profiler 는 부모 쪽 Profiler 자체의 재렌더에도 onRender 가 불려 memo 건너뜀을 구분하지 못한다)
    const spy = vi.spyOn(formatters, 'formatDateTimeMinute');
    // 매번 새 엘리먼트를 만든다 — 같은 엘리먼트 객체를 다시 넘기면 memo 와 무관하게 React 가 렌더를 건너뛴다.
    // 부모 재렌더(검색어 입력)를 흉내 내되 template·onOpen 참조는 그대로 둔다.
    const ui = () => (
      <MemoryRouter>
        <CustomTemplateCard template={template} onOpen={onOpen} />
      </MemoryRouter>
    );
    try {
      const { rerender } = render(ui());
      const first = spy.mock.calls.length;
      expect(first).toBeGreaterThan(0);

      rerender(ui());
      expect(spy.mock.calls.length).toBe(first);
    } finally {
      // 단언이 실패해도 spy 가 다음 테스트로 새지 않게 복원한다
      spy.mockRestore();
    }
  });
});

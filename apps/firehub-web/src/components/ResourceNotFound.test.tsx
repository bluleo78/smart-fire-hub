import { fireEvent, render, screen } from '@testing-library/react';
import { FileX } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';

import { ResourceNotFound } from './ResourceNotFound';

/**
 * ResourceNotFound 단위 시험 (WD-1221).
 * 제목이 앱 표준 제목 크기(PageHeading)이고, 이유·다음 행동을 알리는 설명 한 줄이 제목 아래에 있는지 확인한다.
 */
const DEFAULT_DESCRIPTION = '주소가 틀렸거나 이미 삭제되었을 수 있습니다. 목록에서 다시 찾아 주세요.';

describe('ResourceNotFound', () => {
  it('기본 설명 문구를 제목 아래에 보인다', () => {
    render(<ResourceNotFound icon={FileX} message="대시보드를 찾을 수 없습니다." onBackToList={() => {}} />);

    const heading = screen.getByRole('heading', { level: 1, name: '대시보드를 찾을 수 없습니다.' });
    expect(heading.className).toContain('text-[28px]');
    expect(heading.className).toContain('font-semibold');
    expect(screen.getByText(DEFAULT_DESCRIPTION)).toBeInTheDocument();
  });

  it('message 가 이유를 담고 있으면(reasonInMessage) 설명은 다음 행동 한 줄뿐이다', () => {
    render(
      <ResourceNotFound
        icon={FileX}
        message="역할을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다."
        reasonInMessage
        onBackToList={() => {}}
      />,
    );

    expect(screen.getByText('목록에서 다시 찾아 주세요.')).toBeInTheDocument();
    expect(screen.queryByText(DEFAULT_DESCRIPTION)).toBeNull();
  });

  it('목록으로를 누르면 onBackToList 를 부른다', () => {
    const onBack = vi.fn();
    render(<ResourceNotFound icon={FileX} message="x" onBackToList={onBack} />);

    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

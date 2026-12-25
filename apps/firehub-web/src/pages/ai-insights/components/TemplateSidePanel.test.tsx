/** 리포트 양식 옆 패널(TemplateSidePanel) — 가이드/미리보기 탭 전환과 초점 가드 (WD-1902) */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { pressTabThenReturnFocus } from '@/test/tabPress';

import { TemplateSidePanel } from './TemplateSidePanel';

/** 탭 목록 밖에 초점을 둘 버튼과 함께 그린다 — 잘못된 JSON 이라 미리보기 탭에는 안내 문구가 나온다 */
function renderPanel() {
  render(
    <>
      <button type="button">밖</button>
      <TemplateSidePanel jsonValue="{" />
    </>,
  );
  return { guide: screen.getByRole('tab', { name: '가이드' }), preview: screen.getByRole('tab', { name: '미리보기' }) };
}

const INVALID_JSON = 'JSON 형식이 올바르지 않습니다.';

describe('TemplateSidePanel — 탭', () => {
  it('처음에는 가이드이고 「미리보기」를 누르면 미리보기가 열린다', async () => {
    const { guide, preview } = renderPanel();
    expect(guide).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(preview);
    expect(preview).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(INVALID_JSON)).toBeInTheDocument();
  });

  it('토스트가 되돌린 초점이 누른 탭을 되돌리지 않는다 (WD-1902)', () => {
    const { guide, preview } = renderPanel();
    pressTabThenReturnFocus(screen.getByRole('button', { name: '밖' }), preview, guide);
    expect(preview).toHaveAttribute('aria-selected', 'true');
    expect(preview).toHaveFocus();
    expect(screen.getByText(INVALID_JSON)).toBeInTheDocument();
  });

  it('섹션이 없으면 미리보기가 왼쪽 에디터에서 추가하라고 안내한다 (WD-1949)', async () => {
    render(<TemplateSidePanel jsonValue={'{"sections":[]}'} />);
    await userEvent.click(screen.getByRole('tab', { name: '미리보기' }));
    expect(screen.getByText('왼쪽 에디터에서 섹션을 추가해보세요.')).toBeInTheDocument();
  });
});

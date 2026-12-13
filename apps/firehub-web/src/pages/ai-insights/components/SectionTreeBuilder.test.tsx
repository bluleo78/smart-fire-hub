import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { TemplateSection } from '@/api/proactive';

import type { FlatItem } from '../hooks/useSectionTree';
import { SectionTreeBuilder } from './SectionTreeBuilder';

/** 시험용 섹션 — 필요한 필드만 채운다 */
function sec(key: string, label: string, children?: TemplateSection[]): TemplateSection {
  return { key, type: children ? 'group' : 'text', label, required: false, static: false, instruction: '', children } as TemplateSection;
}

/** 모두 펼친 상태의 보이는 행 목록 */
function flatten(sections: TemplateSection[], base: number[] = [], depth = 0): FlatItem[] {
  return sections.flatMap((section, i) => {
    const path = [...base, i];
    return [
      { section, depth, parentKey: null, path } as FlatItem,
      ...flatten(section.children ?? [], path, depth + 1),
    ];
  });
}

function renderBuilder(sections: TemplateSection[], onRemove = vi.fn()) {
  const view = render(
    <SectionTreeBuilder
      sections={sections}
      selectedRowId={null}
      collapsedRowIds={new Set()}
      flatItems={flatten(sections)}
      onSelect={vi.fn()}
      onMove={vi.fn()}
      onAdd={vi.fn()}
      onRemove={onRemove}
      onToggleCollapse={vi.fn()}
    />,
  );
  return { onRemove, ...view };
}

describe('SectionTreeBuilder 섹션 삭제 확인 (WD-1382)', () => {
  it('삭제 버튼은 바로 지우지 않고 확인 창을 연다', async () => {
    const user = userEvent.setup();
    const { onRemove } = renderBuilder([sec('a', '첫 섹션'), sec('b', '둘째 섹션')]);
    await user.click(screen.getByRole('button', { name: '첫 섹션 섹션 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/"첫 섹션" 섹션을 정말 삭제하시겠습니까/)).toBeInTheDocument();
    expect(onRemove).not.toHaveBeenCalled();
  });

  it('취소하면 onRemove 를 부르지 않는다', async () => {
    const user = userEvent.setup();
    const { onRemove } = renderBuilder([sec('a', '첫 섹션')]);
    await user.click(screen.getByRole('button', { name: '첫 섹션 섹션 삭제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
    expect(onRemove).not.toHaveBeenCalled();
  });

  it('삭제를 확정하면 그 행의 경로로 onRemove 를 부르고 삭제 안내를 남긴다', async () => {
    const user = userEvent.setup();
    const { onRemove } = renderBuilder([sec('a', '첫 섹션'), sec('b', '둘째 섹션')]);
    await user.click(screen.getByRole('button', { name: '둘째 섹션 섹션 삭제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledWith([1]);
    expect(screen.getByTestId('section-delete-announce')).toHaveTextContent('"둘째 섹션" 섹션을 삭제했습니다. 남은 섹션 1개.');
  });

  it('그룹은 확인 창에 하위 섹션 수를, 삭제 안내에 하위 포함을 알린다', async () => {
    const user = userEvent.setup();
    const { onRemove } = renderBuilder([sec('g', '그룹', [sec('c1', '자식1'), sec('c2', '자식2')])]);
    await user.click(screen.getByRole('button', { name: '그룹 섹션 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByTestId('section-delete-descendants')).toHaveTextContent('하위 섹션 2개도 함께 삭제됩니다');
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    expect(onRemove).toHaveBeenCalledWith([0]);
    expect(screen.getByTestId('section-delete-announce')).toHaveTextContent('(하위 섹션 2개 포함). 남은 섹션 0개.');
  });

  it('하위가 없는 행의 확인 창에는 하위 안내가 없다', async () => {
    const user = userEvent.setup();
    renderBuilder([sec('a', '첫 섹션')]);
    await user.click(screen.getByRole('button', { name: '첫 섹션 섹션 삭제' }));
    await screen.findByRole('alertdialog');
    expect(screen.queryByTestId('section-delete-descendants')).toBeNull();
  });

  it('같은 문구의 삭제 안내를 연달아 내도 안내 영역을 다시 마운트해 다시 읽히게 한다', async () => {
    const user = userEvent.setup();
    // onRemove 가 받기만 하는 목이라 행이 그대로 남아 두 번 지워도 안내 문구가 같다 — 그때도 key 로 새로 마운트되는지 본다
    const { container } = renderBuilder([sec('a', '첫 섹션'), sec('b', '둘째 섹션')]);
    const confirmDelete = async () => {
      await user.click(screen.getByRole('button', { name: '둘째 섹션 섹션 삭제' }));
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
    };

    await confirmDelete();
    const firstAnnounce = screen.getByTestId('section-delete-announce');
    expect(firstAnnounce).toHaveAttribute('role', 'status');
    expect(firstAnnounce).toHaveTextContent('"둘째 섹션" 섹션을 삭제했습니다. 남은 섹션 1개.');

    await confirmDelete();
    const secondAnnounce = screen.getByTestId('section-delete-announce');
    expect(secondAnnounce).toHaveTextContent('"둘째 섹션" 섹션을 삭제했습니다. 남은 섹션 1개.');
    // 같은 DOM 노드면 브라우저가 변경을 감지하지 못해 스크린리더가 다시 읽지 않는다 — 반드시 새로 마운트돼야 한다
    expect(secondAnnounce).not.toBe(firstAnnounce);
    expect(container).toBeInTheDocument();
  });
});

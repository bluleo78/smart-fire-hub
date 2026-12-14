import { fireEvent, render, screen, within } from '@testing-library/react';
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

function renderBuilder(sections: TemplateSection[], onRemove = vi.fn(), onMove = vi.fn()) {
  const view = render(
    <SectionTreeBuilder
      sections={sections}
      selectedRowId={null}
      collapsedRowIds={new Set()}
      flatItems={flatten(sections)}
      onSelect={vi.fn()}
      onMove={onMove}
      onAdd={vi.fn()}
      onRemove={onRemove}
      onToggleCollapse={vi.fn()}
    />,
  );
  return { onRemove, onMove, ...view };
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

describe('SectionTreeBuilder 순서 바꾸기 낭독 (WD-1551)', () => {
  /** 키를 누른다 — 시작은 손잡이에, 이후는 dnd-kit 이 문서에 단 리스너로 가므로 한 틱 뒤 문서로 보낸다 */
  async function press(target: HTMLElement | Document, key: string) {
    fireEvent.keyDown(target, { key, code: key === ' ' ? 'Space' : key });
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  it('사용법 안내는 한국어이고 dnd-kit 기본 영문은 없다', () => {
    renderBuilder([sec('a', '첫 섹션'), sec('b', '둘째 섹션')]);
    const handle = screen.getByRole('button', { name: '첫 섹션 순서 바꾸기' });
    const el = document.getElementById(handle.getAttribute('aria-describedby') ?? '');
    expect(el?.textContent).toContain('Esc');
    expect(el?.textContent).toContain('섹션 순서를 바꾸려면');
    expect(el?.textContent).not.toContain('To pick up');
  });

  it('키보드로 옮기면 한국어 결과만 알리고 영문 낭독은 비운다', async () => {
    const { onMove } = renderBuilder([sec('a', '첫 섹션'), sec('b', '둘째 섹션')]);
    const handle = screen.getByRole('button', { name: '첫 섹션 순서 바꾸기' });
    handle.focus();
    await press(handle, ' ');
    await press(document, 'ArrowDown');
    await press(document, ' ');
    const result = await screen.findByTestId('section-drop-result-announce');
    await vi.waitFor(() => expect(result.textContent).toBe('"첫 섹션" 섹션을 옮겼습니다.'));
    expect(onMove).toHaveBeenCalled();
    // dnd-kit 낭독 영역은 있되 비어 있어야 한다(기본 「Picked up …」·「Draggable item …」 모두 꺼짐)
    const live = document.querySelector('[role="status"][aria-live="assertive"]');
    expect(live).not.toBeNull();
    expect(live?.textContent).toBe('');
  });

  it('끌기를 시작했다가 옮기지 않고 놓으면 제자리 안내를 알리고 onMove 를 부르지 않는다', async () => {
    const { onMove } = renderBuilder([sec('a', '첫 섹션'), sec('b', '둘째 섹션')]);
    const handle = screen.getByRole('button', { name: '첫 섹션 순서 바꾸기' });
    handle.focus();
    await press(handle, ' ');
    await press(document, ' ');
    await vi.waitFor(() => expect(screen.getByTestId('section-drop-result-announce').textContent).toContain('제자리에 두었습니다'));
    expect(onMove).not.toHaveBeenCalled();
  });

  it('같은 결과를 연달아 알려도 안내 영역을 다시 마운트해 다시 읽히게 한다', async () => {
    renderBuilder([sec('a', '첫 섹션'), sec('b', '둘째 섹션')]);
    const handle = screen.getByRole('button', { name: '첫 섹션 순서 바꾸기' });
    const dropInPlace = async () => {
      handle.focus();
      await press(handle, ' ');
      await press(document, ' ');
      await vi.waitFor(() => expect(screen.getByTestId('section-drop-result-announce').textContent).toContain('제자리에 두었습니다'));
    };
    await dropInPlace();
    const first = screen.getByTestId('section-drop-result-announce');
    const text = first.textContent;
    await dropInPlace();
    const second = screen.getByTestId('section-drop-result-announce');
    expect(second.textContent).toBe(text);
    // 같은 DOM 노드면 스크린리더가 변경을 감지하지 못해 다시 읽지 않는다 — 새로 마운트돼야 한다
    expect(second).not.toBe(first);
  });

  it('키보드로 집으면 집은 섹션을 한국어로 알린다', async () => {
    renderBuilder([sec('a', '첫 섹션'), sec('b', '둘째 섹션')]);
    const handle = screen.getByRole('button', { name: '첫 섹션 순서 바꾸기' });
    handle.focus();
    await press(handle, ' ');
    await vi.waitFor(() =>
      expect(screen.getByTestId('section-drop-result-announce').textContent).toBe('"첫 섹션" 섹션을 집었습니다.'),
    );
    await press(document, 'Escape');
  });

  it('Esc 로 취소하면 취소 안내를 알리고 onMove 를 부르지 않는다', async () => {
    const { onMove } = renderBuilder([sec('a', '첫 섹션'), sec('b', '둘째 섹션')]);
    const handle = screen.getByRole('button', { name: '첫 섹션 순서 바꾸기' });
    handle.focus();
    await press(handle, ' ');
    await press(document, 'Escape');
    await vi.waitFor(() =>
      expect(screen.getByTestId('section-drop-result-announce').textContent).toBe('"첫 섹션" 섹션 옮기기를 취소했습니다.'),
    );
    expect(onMove).not.toHaveBeenCalled();
  });
});

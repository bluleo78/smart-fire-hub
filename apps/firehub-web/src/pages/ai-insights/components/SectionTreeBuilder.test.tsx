import { EditorView } from '@codemirror/view';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import type { ReportTemplate, TemplateSection } from '@/api/proactive';
import { captureRequests } from '@/test/screenAssertions';

import { createTemplate, createTemplateSection } from '../../../../e2e/factories/ai-insight.factory';
import { holdRequest, PROACTIVE, renderAiInsight, stubBrowserApis } from '../aiInsightsTest.test-helpers';
import type { FlatItem } from '../hooks/useSectionTree';
import ReportTemplateDetailPage from '../ReportTemplateDetailPage';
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

function renderBuilder(sections: TemplateSection[], canEdit: () => boolean = () => true) {
  const onRemove = vi.fn();
  const onMove = vi.fn();
  const onAdd = vi.fn();
  const view = render(
    <SectionTreeBuilder
      sections={sections}
      selectedRowId={null}
      collapsedRowIds={new Set()}
      flatItems={flatten(sections)}
      onSelect={vi.fn()}
      onMove={onMove}
      onAdd={onAdd}
      onRemove={onRemove}
      onToggleCollapse={vi.fn()}
      locked={false}
      canEdit={canEdit}
    />,
  );
  return { onRemove, onMove, onAdd, ...view };
}

/** 키를 누른다 — 시작은 손잡이에, 이후는 dnd-kit 이 문서에 단 리스너로 가므로 한 틱 뒤 문서로 보낸다 */
async function press(target: HTMLElement | Document, key: string) {
  fireEvent.keyDown(target, { key, code: key === ' ' ? 'Space' : key });
  await new Promise((resolve) => setTimeout(resolve, 20));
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

/**
 * 양식 상세 화면 안의 섹션 트리 편집(WD-1438) — E2E ai-insights-section-tree·section-tree-builder·section-tree-dnd 중
 * 포인터·키보드·기하 없이 판정되는 추가·삭제·이름 바꾸기·접기·선택·저장 payload 를 옮겼다.
 * 끌어 놓기·키보드 순서 바꾸기·포커스·크기는 E2E 에 @input·@layout 으로 남아 있다.
 */
describe('섹션 트리 편집 — 양식 상세 화면 통합 (WD-1438)', () => {
  stubBrowserApis();

  /** 커스텀 양식(id 30)을 열어 편집 모드로 들어가 트리가 그려질 때까지 기다린다 */
  async function openEditor(sections: TemplateSection[], extra: RequestHandler[] = []) {
    const template: ReportTemplate = createTemplate({ id: 30, name: '섹션 트리 테스트 템플릿', builtin: false, sections });
    const put = captureRequests('put', '/proactive/templates/30', () => HttpResponse.json(template));
    const view = renderAiInsight(<ReportTemplateDetailPage />, {
      path: '/ai-insights/templates/30',
      route: '/ai-insights/templates/:id',
      handlers: [
        ...extra,
        put.handler,
        http.get(PROACTIVE + '/templates/30', () => HttpResponse.json(template)),
        http.get(PROACTIVE + '/templates', () => HttpResponse.json([template])),
        http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
      ],
    });
    await view.user.click(await screen.findByRole('button', { name: '편집' }));
    await screen.findByPlaceholderText('리포트 양식 이름');
    return { ...view, put };
  }

  const s = (key: string, label: string, type: string = 'text', children?: TemplateSection[]) =>
    ({ ...createTemplateSection({ key, type: type as TemplateSection['type'], label }), ...(children ? { children } : {}) }) as TemplateSection;

  /** 트리 행의 라벨을 화면 순서대로 */
  const labels = () => screen.getAllByTestId('section-tree-item').map((el) => within(el).getByTestId('section-tree-label').textContent);
  /** 헤더의 「N개」 */
  const count = () => screen.getByText(/^\d+개$/).textContent;
  const labelInput = () => screen.getByLabelText('Label') as HTMLInputElement;

  it.each([
    ['Text', '새 text 섹션', 'text_1', 3, [s('summary', '요약 섹션'), s('details', '상세 목록', 'list')]],
    ['Divider', '구분선', 'divider_1', 2, [s('s1', '기본 섹션')]],
    ['Chart', '새 chart 섹션', 'chart_1', 1, []],
  ])('「섹션 추가」로 %s 를 추가하면 개수가 늘고 새 행이 선택돼 속성 편집기에 key 가 보인다', async (menu, label, key, total, sections) => {
    const { user } = await openEditor(sections as TemplateSection[]);
    expect(count()).toBe(`${(sections as TemplateSection[]).length}개`);

    await user.click(screen.getByRole('button', { name: /섹션 추가/ }));
    await user.click(await screen.findByRole('menuitem', { name: new RegExp(menu) }));

    expect(count()).toBe(`${total}개`);
    expect(labels().at(-1)).toBe(label);
    expect(await screen.findByText(new RegExp(`key:\\s*${key}`))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: label, pressed: true })).toBeInTheDocument();
  });

  it('「그룹 추가」는 끝에 「새 그룹」을 만들고 선택한다', async () => {
    const { user } = await openEditor([s('summary', '요약 섹션'), s('details', '상세 목록', 'list')]);
    await user.click(screen.getByRole('button', { name: /그룹 추가/ }));

    expect(labels()).toEqual(['요약 섹션', '상세 목록', '새 그룹']);
    expect(count()).toBe('3개');
    expect(screen.getByText(/key:\s*group_1/)).toBeInTheDocument();
  });

  it('섹션이 없는 양식은 0개로 시작한다', async () => {
    await openEditor([]);
    expect(count()).toBe('0개');
    expect(screen.queryAllByTestId('section-tree-item')).toHaveLength(0);
  });

  it('섹션을 고르면 그 행만 aria-pressed 이고 속성 편집기 Label 이 그 섹션 값이다', async () => {
    const { user } = await openEditor([s('s1', '첫 번째 섹션'), s('s2', '두 번째 섹션')]);

    await user.click(screen.getByText('두 번째 섹션', { exact: true }));
    expect(labelInput()).toHaveValue('두 번째 섹션');
    expect(screen.getByRole('button', { name: '두 번째 섹션', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '첫 번째 섹션', pressed: false })).toBeInTheDocument();

    await user.click(screen.getByText('첫 번째 섹션', { exact: true }));
    expect(labelInput()).toHaveValue('첫 번째 섹션');
    expect(screen.getByRole('button', { name: '첫 번째 섹션', pressed: true })).toBeInTheDocument();
  });

  it('Label 을 고치면 트리 라벨이 즉시 바뀌고 옛 라벨은 사라진다', async () => {
    const { user } = await openEditor([s('summary', '요약 섹션'), s('details', '상세 목록', 'list')]);
    await user.click(screen.getByText('요약 섹션', { exact: true }));
    expect(screen.getByText(/key:\s*summary/)).toBeInTheDocument();

    await user.clear(labelInput());
    await user.type(labelInput(), '수정된 요약');

    expect(labels()).toEqual(['수정된 요약', '상세 목록']);
    expect(screen.queryByText('요약 섹션', { exact: true })).toBeNull();
  });

  it('중첩 그룹 안 자식의 Label 을 고치면 자식만 바뀌고 그룹은 그대로다', async () => {
    const { user } = await openEditor([s('grp1', '분석 그룹', 'group', [s('child1', '자식 텍스트')])]);
    await user.click(screen.getByText('자식 텍스트', { exact: true }));
    await user.clear(labelInput());
    await user.type(labelInput(), '변경된 자식');
    expect(labels()).toEqual(['분석 그룹', '변경된 자식']);
  });

  it('Key 를 바꿔도 편집 패널의 선택이 유지된다 (#535)', async () => {
    const { user } = await openEditor([s('summary', '요약 섹션'), s('details', '상세 목록', 'list')]);
    await user.click(screen.getByText('요약 섹션', { exact: true }));
    const key = screen.getByLabelText('Key');
    await user.clear(key);
    await user.type(key, 'my_unique_key_123');

    expect(screen.queryByText('섹션을 선택하세요')).toBeNull();
    expect(screen.getByText(/key:\s*my_unique_key_123/)).toBeInTheDocument();
    expect(labelInput()).toHaveValue('요약 섹션');
  });

  /** 행 삭제 — 확인 창을 거쳐 지운다 */
  async function removeRow(user: ReturnType<typeof userEvent.setup>, label: string) {
    await user.click(screen.getByRole('button', { name: `${label} 섹션 삭제` }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
  }

  it('섹션을 삭제하면 개수가 줄고 그 행만 사라진다', async () => {
    const { user } = await openEditor([s('summary', '요약 섹션'), s('details', '상세 목록', 'list')]);
    await removeRow(user, '요약 섹션');
    expect(count()).toBe('1개');
    expect(labels()).toEqual(['상세 목록']);
  });

  it('중첩 그룹 안 자식을 삭제하면 그룹은 남고 자식만 사라진다', async () => {
    const { user } = await openEditor([s('grp1', '분석 그룹', 'group', [s('child1', '삭제될 자식')])]);
    expect(count()).toBe('2개');
    await removeRow(user, '삭제될 자식');
    expect(count()).toBe('1개');
    expect(labels()).toEqual(['분석 그룹']);
  });

  it('그룹 토글은 접힘·펼침을 aria-expanded 와 이름으로 알리고 자식 행을 숨기고 보인다', async () => {
    const { user } = await openEditor([s('grp1', '분석 그룹', 'group', [s('child1', '자식 섹션')])]);
    const collapse = screen.getByRole('button', { name: '분석 그룹 접기' });
    expect(collapse).toHaveAttribute('aria-expanded', 'true');
    await user.click(collapse);

    expect(count()).toBe('1개');
    expect(screen.queryByText('자식 섹션', { exact: true })).toBeNull();
    const expand = screen.getByRole('button', { name: '분석 그룹 펼치기' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    await user.click(expand);
    expect(count()).toBe('2개');
    expect(labels()).toEqual(['분석 그룹', '자식 섹션']);
  });

  it('여러 그룹은 각각 독립적으로 접고 펼친다', async () => {
    const { user } = await openEditor([
      s('grp1', '그룹 A', 'group', [s('c1', '자식 A1')]),
      s('grp2', '그룹 B', 'group', [s('c2', '자식 B1')]),
    ]);
    expect(count()).toBe('4개');
    await user.click(screen.getByRole('button', { name: '그룹 A 접기' }));
    expect(labels()).toEqual(['그룹 A', '그룹 B', '자식 B1']);
    await user.click(screen.getByRole('button', { name: '그룹 B 접기' }));
    expect(labels()).toEqual(['그룹 A', '그룹 B']);
    await user.click(screen.getByRole('button', { name: '그룹 A 펼치기' }));
    expect(labels()).toEqual(['그룹 A', '자식 A1', '그룹 B']);
  });

  it('접은 그룹을 지운 뒤 편집을 취소하면 되돌아온 그룹은 펼쳐져 있다 (WD-1265 리뷰 후속)', async () => {
    const { user } = await openEditor([s('grp1', '분석 그룹', 'group', [s('child1', '자식 섹션')]), s('tail', '마지막 섹션')]);
    await user.click(screen.getByRole('button', { name: '분석 그룹 접기' }));
    expect(screen.queryByText('자식 섹션', { exact: true })).toBeNull();
    await removeRow(user, '분석 그룹');
    expect(labels()).toEqual(['마지막 섹션']);

    // 변경이 있어 취소는 이탈 확인을 거친다
    await user.click(screen.getAllByRole('button', { name: '취소' })[0]);
    await user.click(await screen.findByRole('button', { name: '이탈' }));
    await user.click(await screen.findByRole('button', { name: '편집' }));
    await screen.findByPlaceholderText('리포트 양식 이름');
    expect(labels()).toEqual(['분석 그룹', '자식 섹션', '마지막 섹션']);
    expect(count()).toBe('3개');
  });

  it('그룹 행의 「하위 섹션 추가」는 그 그룹 안에 새 섹션을 만든다', async () => {
    const { user } = await openEditor([s('grp1', '분석 그룹', 'group', []), s('summary', '요약 섹션')]);
    await user.click(screen.getByRole('button', { name: '하위 섹션 추가' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Text' }));
    expect(count()).toBe('3개');
    expect(labels()).toEqual(['분석 그룹', '새 text 섹션', '요약 섹션']);
  });

  it('최대 깊이 그룹에는 하위 섹션 추가 버튼이 없다 (WD-1261 리뷰 후속)', async () => {
    await openEditor([s('a', '1단계 그룹', 'group', [s('b', '2단계 그룹', 'group', [s('c', '3단계 그룹', 'group', [])])])]);
    const items = screen.getAllByTestId('section-tree-item');
    expect(items).toHaveLength(3);
    expect(within(items[0]).queryAllByRole('button', { name: '하위 섹션 추가' })).toHaveLength(1);
    expect(within(items[1]).queryAllByRole('button', { name: '하위 섹션 추가' })).toHaveLength(1);
    expect(within(items[2]).queryAllByRole('button', { name: '하위 섹션 추가' })).toHaveLength(0);
  });

  it('저장하면 섹션 추가·그룹 추가 결과가 PUT 의 sections 에 순서대로 실린다', async () => {
    const { user, put } = await openEditor([s('summary', '요약 섹션'), s('details', '상세 목록', 'list')]);
    await user.click(screen.getByRole('button', { name: /그룹 추가/ }));
    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    const body = put.calls[0].body as { sections: { key: string; type: string }[] };
    expect(body.sections.map((x) => [x.key, x.type])).toEqual([
      ['summary', 'text'],
      ['details', 'list'],
      ['group_1', 'group'],
    ]);
  });

  it('바꾸지 않고 저장해도 기존 섹션이 그대로 PUT 에 실린다', async () => {
    const { user, put } = await openEditor([s('s1', '기존 섹션')]);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { sections: { key: string }[] }).sections.map((x) => x.key)).toEqual(['s1']);
  });

  it('집어 둔 섹션을 저장을 기다리는 동안 놓으면 옮기지 않고 취소로 알린다 (WD-1932)', async () => {
    // 키보드 끌기는 문서의 keydown 을 들어 inert 로 막히지 않는다 — 옮겨지면 보낸 저장에 없는 순서라 성공 뒤 말없이 사라진다
    const put = holdRequest('put', '/proactive/templates/30', () =>
      HttpResponse.json({ status: 500, message: '저장 실패' }, { status: 500 }),
    );
    const { user } = await openEditor([s('a', '첫 섹션'), s('b', '둘째 섹션')], [put.handler]);
    const handle = screen.getByRole('button', { name: '첫 섹션 순서 바꾸기' });
    handle.focus();
    await press(handle, ' ');
    await press(document, 'ArrowDown');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));

    await press(document, ' ');
    await waitFor(() =>
      expect(screen.getByTestId('section-drop-result-announce').textContent).toBe('"첫 섹션" 섹션 옮기기를 취소했습니다.'),
    );
    expect(labels()).toEqual(['첫 섹션', '둘째 섹션']);

    put.release();
    await screen.findByRole('button', { name: '저장' });
    expect(labels()).toEqual(['첫 섹션', '둘째 섹션']);
  });

  it('JSON 탭에 갔다 빌더 탭으로 돌아와도 고르던 섹션의 편집 칸과 선택이 남는다 (WD-1265)', async () => {
    const { user } = await openEditor([s('s1', '첫 섹션'), s('s2', '둘째 섹션'), s('s3', '셋째 섹션')]);
    await user.click(screen.getByText('둘째 섹션', { exact: true }));
    expect(labelInput()).toHaveValue('둘째 섹션');

    await user.click(screen.getByRole('tab', { name: 'JSON' }));
    const editor = await screen.findByRole('textbox', { name: '양식 JSON 편집' });
    expect(EditorView.findFromDOM(editor)).not.toBeNull();
    await user.click(screen.getByRole('tab', { name: '빌더' }));

    await waitFor(() => expect(labelInput()).toHaveValue('둘째 섹션'));
    expect(screen.getByRole('button', { name: '둘째 섹션', pressed: true })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { pressed: true }).filter((el) => el.dataset.testid === 'section-tree-item')).toHaveLength(1);
  });

  it('행 이름은 섹션 이름뿐이고 종류·필수·정적은 설명으로 남는다 (WD-1260 리뷰 후속)', async () => {
    await openEditor([s('s1', '첫 섹션'), s('s2', '둘째 섹션')]);
    const second = screen.getByRole('button', { name: '둘째 섹션', pressed: false });
    expect(second).toHaveAccessibleName('둘째 섹션');
    expect(second).toHaveAccessibleDescription('text, 필수');
  });

  it('공백만인 라벨은 손잡이·삭제·행 이름을 섹션 종류 이름으로 대신한다 (WD-1260 리뷰 후속)', async () => {
    await openEditor([
      s('s1', '   '),
      s('s2', '둘째 섹션'),
      { ...s('s3', '셋째 섹션'), required: false, static: true } as TemplateSection,
    ]);
    expect(screen.getAllByRole('button', { name: 'Text 순서 바꾸기' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Text 섹션 삭제' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Text', pressed: false })).toHaveLength(1);
    expect(screen.getByRole('button', { name: '셋째 섹션', pressed: false })).toHaveAccessibleDescription('text, 정적');
  });

  describe('key 가 같은 섹션이 여럿일 때 (WD-1265)', () => {
    const dup = () => [s('dup', '중복 첫째'), s('dup', '중복 둘째'), s('s3', '다른 섹션')];

    it('둘째 행을 누르면 선택 표시는 그 행 하나뿐이다', async () => {
      const { user } = await openEditor(dup());
      await user.click(screen.getByText('중복 둘째', { exact: true }));
      const pressed = screen.getAllByTestId('section-tree-item').filter((el) => el.getAttribute('aria-pressed') === 'true');
      expect(pressed).toHaveLength(1);
      expect(pressed[0]).toHaveTextContent('중복 둘째');
    });

    it('둘째 행의 라벨을 고쳐도 첫째 행은 그대로다', async () => {
      const { user } = await openEditor(dup());
      await user.click(screen.getByText('중복 둘째', { exact: true }));
      await user.clear(labelInput());
      await user.type(labelInput(), '고친 둘째');
      expect(labels()).toEqual(['중복 첫째', '고친 둘째', '다른 섹션']);
    });

    it('같은 key 의 두 그룹 중 하나만 접히고 하위 추가도 누른 그룹에만 들어간다', async () => {
      const { user } = await openEditor([
        s('grp', '중복 그룹 가', 'group', [s('a1', '가 자식')]),
        s('grp', '중복 그룹 나', 'group', [s('b1', '나 자식')]),
      ]);
      await user.click(screen.getByRole('button', { name: '중복 그룹 가 접기' }));
      expect(labels()).toEqual(['중복 그룹 가', '중복 그룹 나', '나 자식']);

      const second = screen.getAllByTestId('section-tree-item')[1];
      await user.click(within(second).getByRole('button', { name: '하위 섹션 추가' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Text' }));
      expect(labels()).toEqual(['중복 그룹 가', '중복 그룹 나', '나 자식', '새 text 섹션']);

      await user.click(screen.getByRole('button', { name: '중복 그룹 가 펼치기' }));
      expect(labels()).toEqual(['중복 그룹 가', '가 자식', '중복 그룹 나', '나 자식', '새 text 섹션']);
    });
  });
});

describe('SectionTreeBuilder 막힌 추가 (WD-2098)', () => {
  it('왼쪽 편집이 막혀 있으면 그룹 추가·하위 추가는 onAdd 를 부르지 않는다', async () => {
    const user = userEvent.setup();
    const canEdit = vi.fn(() => false);
    const { onAdd } = renderBuilder([sec('g', '그룹', [])], canEdit);

    await user.click(screen.getByRole('button', { name: '그룹 추가' }));
    await user.click(screen.getByRole('button', { name: '하위 섹션 추가' }));
    await user.click(await screen.findByRole('menuitem', { name: /Text/ }));

    expect(onAdd).not.toHaveBeenCalled();
    expect(canEdit).toHaveBeenCalledTimes(2);
  });
});

describe('SectionTreeBuilder 순서 바꾸기 낭독 (WD-1551)', () => {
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

  it('왼쪽 편집이 막혀 있으면 옮겨 놓아도 onMove 를 부르지 않고 취소로 알린다 (WD-2098)', async () => {
    const canEdit = vi.fn(() => false);
    const { onMove } = renderBuilder([sec('a', '첫 섹션'), sec('b', '둘째 섹션')], canEdit);
    const handle = screen.getByRole('button', { name: '첫 섹션 순서 바꾸기' });
    handle.focus();
    await press(handle, ' ');
    await press(document, 'ArrowDown');
    await press(document, ' ');
    await vi.waitFor(() =>
      expect(screen.getByTestId('section-drop-result-announce').textContent).toBe('"첫 섹션" 섹션 옮기기를 취소했습니다.'),
    );
    expect(onMove).not.toHaveBeenCalled();
  });

  it('제자리에 놓으면 막힘 여부를 묻지 않는다 (WD-2098)', async () => {
    const canEdit = vi.fn(() => false);
    renderBuilder([sec('a', '첫 섹션'), sec('b', '둘째 섹션')], canEdit);
    const handle = screen.getByRole('button', { name: '첫 섹션 순서 바꾸기' });
    handle.focus();
    await press(handle, ' ');
    await press(document, ' ');
    await vi.waitFor(() => expect(screen.getByTestId('section-drop-result-announce').textContent).toContain('제자리에 두었습니다'));
    expect(canEdit).not.toHaveBeenCalled();
  });
});

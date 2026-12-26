/**
 * ReportTemplateDetailPage 시험 2 — E2E template-detail·template-create-disabled-hint·template-edit-conflict·
 * template-instruction-hint·template-section-icons 중 happy-dom 으로 판정되는 검증을 옮겼다(WD-1438).
 * 기하(카드 높이·넘침)·실제 CodeMirror 입력·사이드바 배선은 E2E 에 판정 태그로 남아 있다.
 * 실제 API 모듈·MSW 를 쓰므로 요청 본문·횟수를 그대로 본다.
 */
import { EditorView } from '@codemirror/view';
import { act, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { useEffect } from 'react';
import { Link, Route, Routes, useNavigationType } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import type { ReportTemplate, UpdateReportTemplateRequest } from '@/api/proactive';
import { formatUnsupportedValueHint, REPORT_NUMBER_SOURCE_GUIDE } from '@/lib/report-instruction-hints';
import { getTemplateJsonParseError, SECTION_CHECK_FAILED_MESSAGE } from '@/lib/template-section-types';
import { releaseHeldReload, reloadThenDismiss } from '@/test/heldReload';
import { server as mswServer } from '@/test/msw/server';
import { captureRequests, expectNoRequest, expectNoToast, expectQueriesSettled, findToast } from '@/test/screenAssertions';

import {
  createJob,
  createTemplate,
  createTemplateSection,
} from '../../../e2e/factories/ai-insight.factory';
import { createGate, fill } from '../admin/adminShared.test-helpers';
import { holdRequest, moveTo, PROACTIVE, PROACTIVE_READ_ONLY, renderAiInsight, stubBrowserApis } from './aiInsightsTest.test-helpers';
import ReportTemplateDetailPage from './ReportTemplateDetailPage';
import ReportTemplatesTab from './tabs/ReportTemplatesTab';

const DETAIL_ROUTE = '/ai-insights/templates/:id';

stubBrowserApis();

/** 양식 목록·단건·작업 목록 조회 핸들러 — 화면이 마운트 때 읽는 것 */
function templateHandlers(template: ReportTemplate, opts: { jobs?: unknown[] } = {}): RequestHandler[] {
  return [
    http.get(PROACTIVE + '/templates/' + template.id, () => HttpResponse.json(template)),
    http.get(PROACTIVE + '/templates', () => HttpResponse.json([template])),
    http.get(PROACTIVE + '/jobs', () => HttpResponse.json(opts.jobs ?? [])),
  ];
}

/** 양식 상세 화면을 연다 — 시험 핸들러가 앞서고, 기본은 쓰기 권한 사용자 */
function renderTemplate(path: string, opts: { template?: ReportTemplate; handlers?: RequestHandler[]; jobs?: unknown[]; permissions?: string[] } = {}) {
  const base = opts.template ? templateHandlers(opts.template, { jobs: opts.jobs }) : [
    http.get(PROACTIVE + '/templates', () => HttpResponse.json([])),
    http.get(PROACTIVE + '/jobs', () => HttpResponse.json(opts.jobs ?? [])),
  ];
  return renderAiInsight(<ReportTemplateDetailPage />, {
    path,
    route: DETAIL_ROUTE,
    permissions: opts.permissions,
    handlers: [...(opts.handlers ?? []), ...base],
  });
}

/** 커스텀 양식 id 의 상세를 열고 이름 제목이 보일 때까지 기다린다 */
async function openCustom(id: number, name: string, overrides: Partial<ReportTemplate> = {}, opts: { handlers?: RequestHandler[]; jobs?: unknown[] } = {}) {
  const template = createTemplate({ id, name, builtin: false, ...overrides });
  const view = renderTemplate('/ai-insights/templates/' + id, { template, ...opts });
  await screen.findByRole('heading', { name });
  return { ...view, template };
}

/** 커스텀 양식을 열고 편집 모드로 들어가 이름 칸이 보일 때까지 기다린다 */
async function openEditor(id: number, name: string, overrides: Partial<ReportTemplate> = {}, opts: { handlers?: RequestHandler[]; jobs?: unknown[] } = {}) {
  const view = await openCustom(id, name, overrides, opts);
  await view.user.click(await screen.findByRole('button', { name: '편집' }));
  await screen.findByPlaceholderText('리포트 양식 이름');
  return view;
}

const nameInput = () => document.getElementById('tpl-name') as HTMLInputElement;
const descInput = () => document.getElementById('tpl-desc') as HTMLTextAreaElement;
const styleInput = () => document.getElementById('tpl-style') as HTMLTextAreaElement;

/** JSON 탭의 CodeMirror 문서를 통째로 바꾼다 — 실제 키 입력은 E2E template-json-inline-error(@input)가 지킨다 */
function replaceJson(editor: HTMLElement, value: string) {
  const view = EditorView.findFromDOM(editor);
  if (!view) throw new Error('CodeMirror 편집기를 찾지 못했습니다.');
  act(() => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
  });
}

/** 편집기 문서 글자 그대로 */
const docOf = (editor: HTMLElement) => EditorView.findFromDOM(editor)!.state.doc.toString();
/** 왼쪽 섹션 트리의 행들 */
const rows = () => screen.getAllByTestId('section-tree-item');

/** JSON 탭을 열고 편집기 요소를 돌려준다 */
async function openJsonTab(user: UserEvent) {
  await user.click(await screen.findByRole('tab', { name: 'JSON' }));
  return screen.findByRole('textbox', { name: '양식 JSON 편집' });
}

describe('양식 상세 읽기 화면 (template-detail)', () => {
  it('빌트인 양식에는 「기본」 뱃지가 있고 편집·삭제 버튼이 없다', async () => {
    renderTemplate('/ai-insights/templates/1', { template: createTemplate({ id: 1, builtin: true }) });

    expect(await screen.findByRole('heading', { name: '기본 리포트 템플릿' })).toBeInTheDocument();
    expect(screen.getByText('기본', { selector: '[data-slot="badge"]' })).toBeInTheDocument();
    // 복제는 빌트인도 보인다 — 화면이 권한까지 읽은 뒤의 상태를 보장한다
    expect(await screen.findByRole('button', { name: '복제' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '편집' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '삭제' })).not.toBeInTheDocument();
  });

  it('커스텀 양식에는 「커스텀」 뱃지와 편집·삭제 버튼이 있고 섹션 레이블이 미리보기에 보인다', async () => {
    await openCustom(2, '커스텀 리포트');

    expect(screen.getByText('커스텀', { selector: '[data-slot="badge"]' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '삭제' })).toBeInTheDocument();
    expect(screen.getAllByText('요약').length).toBeGreaterThan(0);
    expect(screen.getAllByText('상세 내용').length).toBeGreaterThan(0);
  });

  it('읽기 모드 섹션 구조 미리보기에 섹션 개수가 보인다', async () => {
    renderTemplate('/ai-insights/templates/1', { template: createTemplate({ id: 1, builtin: true }) });

    expect(await screen.findByText('2개 섹션')).toBeInTheDocument();
  });

  it('미리보기가 타입별 플레이스홀더와 섹션 지시를 그린다', async () => {
    renderTemplate('/ai-insights/templates/1', {
      template: createTemplate({
        id: 1,
        name: '타입별 섹션 템플릿',
        builtin: true,
        sections: [
          createTemplateSection({ key: 'summary', type: 'text', label: '텍스트 요약', instruction: '현황을 요약하세요.' }),
          createTemplateSection({ key: 'kpi', type: 'cards', label: 'KPI 지표' }),
          createTemplateSection({ key: 'data_table', type: 'table', label: '데이터 테이블' }),
        ],
      }),
    });

    expect(await screen.findByRole('heading', { name: '타입별 섹션 템플릿' })).toBeInTheDocument();
    for (const label of ['텍스트 요약', 'KPI 지표', '데이터 테이블']) expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    // cards 타입 — KPI 카드 플레이스홀더
    for (const text of ['지표 1', '지표 2', '지표 3']) expect(screen.getByText(text)).toBeInTheDocument();
    // table 타입 — 컬럼 헤더 플레이스홀더
    for (const text of ['열 1', '열 2', '열 3']) expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByText('AI 지시: 현황을 요약하세요.')).toBeInTheDocument();
    expect(screen.getByText('3개 섹션')).toBeInTheDocument();
  });

  it('새 양식 화면에 이름·설명·작성 스타일 칸과 만들기 버튼이 있다', async () => {
    renderTemplate('/ai-insights/templates/new');

    expect(await screen.findByRole('heading', { name: '새 리포트 양식' })).toBeInTheDocument();
    expect(nameInput()).toBeInTheDocument();
    expect(descInput()).toBeInTheDocument();
    expect(styleInput()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '만들기' })).toBeInTheDocument();
  });

  it('초기 조회가 500 이면 오류 토스트 뒤 목록으로 push 가 아니라 replace 로 이동한다 (WD-661)', async () => {
    let navType = 'POP';
    const view = renderAiInsight(
      <>
        <NavTypeProbe onChange={(t) => { navType = t; }} />
        <Routes>
          <Route path={DETAIL_ROUTE} element={<ReportTemplateDetailPage />} />
        </Routes>
      </>,
      {
        path: '/ai-insights/templates/7',
        handlers: [
          http.get(PROACTIVE + '/templates/7', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })),
          http.get(PROACTIVE + '/templates', () => HttpResponse.json([])),
          http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
        ],
      },
    );

    await findToast('리포트 양식 정보를 불러오는 데 실패했습니다.');
    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
    // push 면 뒤로 가기가 실패한 상세로 돌아와 다시 실패 → 다시 목록으로 push 하는 고리가 된다
    // location() 은 navigate 직후 바로 바뀌고 navType 은 렌더 뒤 effect 로 적혀 늦다(WD-1659) — 기다려 읽는다
    await waitFor(() => expect(navType).toBe('REPLACE'));
  });

  it('목록 캐시가 따뜻한 채 단건 조회가 늦어도 무한 리렌더 없이 상세가 그려진다 (#633)', async () => {
    const template = createTemplate({ id: 3, name: '지연조회 템플릿', builtin: false });
    const gate = createGate();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const view = renderAiInsight(
        <Routes>
          <Route path="/ai-insights/templates" element={<ReportTemplatesTab />} />
          <Route path={DETAIL_ROUTE} element={<ReportTemplateDetailPage />} />
        </Routes>,
        {
          path: '/ai-insights/templates',
          handlers: [
            http.get(PROACTIVE + '/templates/3', async () => {
              await gate.promise;
              return HttpResponse.json(template);
            }),
            http.get(PROACTIVE + '/templates', () => HttpResponse.json([template])),
            http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
          ],
        },
      );
      // 목록 탭에서 양식 목록 캐시를 채운 뒤 카드 클릭으로 상세에 들어간다 — 단건이 늦는 동안 요약 폴백 경로가 여러 렌더 동안 이어진다
      await view.user.click(await screen.findByText('지연조회 템플릿'));
      await waitFor(() => expect(view.location()).toBe('/ai-insights/templates/3'));
      gate.release();

      expect(await screen.findByRole('heading', { name: '지연조회 템플릿' })).toBeInTheDocument();
      expect(screen.queryByText('페이지를 불러오는 중 문제가 발생했습니다')).not.toBeInTheDocument();
      expect(errors.mock.calls.some((args) => String(args[0]).includes('Too many re-renders'))).toBe(false);
    } finally {
      gate.release();
      errors.mockRestore();
    }
  });

  it('섹션이 없는 양식은 「편집」을 눌러 추가하라고 안내한다 (WD-1949)', async () => {
    await openCustom(2, '빈 양식', { sections: [] });

    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
    expect(screen.getByText('섹션이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('「편집」을 눌러 섹션을 추가해보세요.')).toBeInTheDocument();
    expect(screen.queryByText(/왼쪽 에디터/)).not.toBeInTheDocument();
  });

  it.each([
    // 넷째 값: 그 권한 상태에서만 보이는 것 — 권한이 뜻대로 적용됐는지 먼저 확인한다
    ['조회 전용 사용자', { builtin: false }, PROACTIVE_READ_ONLY, () => screen.findByTestId('template-readonly-notice')],
    ['기본 양식', { builtin: true }, undefined, () => screen.findByRole('button', { name: '복제' })],
  ])('%s에게는 「편집」 버튼이 없으니 섹션이 없다는 말만 보인다 (WD-1949)', async (_, overrides, permissions, findAnchor) => {
    const { queryClient } = renderTemplate('/ai-insights/templates/2', {
      template: createTemplate({ id: 2, name: '빈 양식', sections: [], ...overrides }),
      permissions,
    });

    expect(await screen.findByText('섹션이 없습니다.')).toBeInTheDocument();
    expect(await findAnchor()).toBeInTheDocument();
    // 권한까지 모든 조회가 끝난 뒤를 본다 — 「없음」이 로딩 중의 숨김이 아니게 한다
    await expectQueriesSettled(queryClient);
    expect(screen.queryByRole('button', { name: '편집' })).not.toBeInTheDocument();
    expect(screen.queryByText(/추가해보세요/)).not.toBeInTheDocument();
  });
});

/** 라우터의 마지막 이동 방식(POP·PUSH·REPLACE)을 시험에 알린다 */
function NavTypeProbe({ onChange }: { onChange: (type: string) => void }) {
  const type = useNavigationType();
  useEffect(() => {
    onChange(type);
  }, [type, onChange]);
  return null;
}

describe('양식 상세 편집 모드 (template-detail)', () => {
  it('편집에 들어가면 빌더 탭이 기본이고 섹션 트리가 보이며, 취소하면 읽기 모드로 돌아온다', async () => {
    const { user } = await openEditor(4, '편집용 템플릿', {
      sections: [
        createTemplateSection({ key: 'summary', type: 'text', label: '요약 섹션' }),
        createTemplateSection({ key: 'details', type: 'list', label: '상세 목록' }),
      ],
    });

    expect(screen.getByRole('tab', { name: '빌더' })).toHaveAttribute('data-state', 'active');
    expect(screen.getByRole('tab', { name: 'JSON' })).toBeInTheDocument();
    expect(screen.getAllByText('요약 섹션').length).toBeGreaterThan(0);
    expect(screen.getAllByText('상세 목록').length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(await screen.findByText('2개 섹션')).toBeInTheDocument();
  });

  it('JSON 탭으로 가면 CodeMirror 편집기와 섹션 추가 버튼이 보이고, 빌더로 돌아와도 섹션이 남는다', async () => {
    const { user } = await openEditor(6, '빌더-JSON 동기화 테스트', {
      sections: [createTemplateSection({ key: 'summary', label: '요약 섹션' })],
    });

    const editor = await openJsonTab(user);
    expect(editor.closest('.cm-editor')).not.toBeNull();
    // 에디터 헤더의 「섹션 추가:」 와 섹션 타입 버튼(영문 라벨)
    const toolbar = screen.getByText('섹션 추가:').parentElement as HTMLElement;
    expect(within(toolbar).getByRole('button', { name: 'Text' })).toBeInTheDocument();
    expect(within(toolbar).getByRole('button', { name: 'Cards' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '빌더' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: '빌더' })).toHaveAttribute('data-state', 'active'));
    expect(screen.getAllByText('요약 섹션').length).toBeGreaterThan(0);
  });
});

describe('양식 복제·삭제 (template-detail)', () => {
  it('복제를 누르면 「(복사본)」 이름으로 POST 하고 새 양식 상세로 이동한다', async () => {
    const created = createTemplate({ id: 10, name: '기본 리포트 템플릿 (복사본)', builtin: false });
    const post = captureRequests('post', '/proactive/templates', () => HttpResponse.json(created));
    const view = renderTemplate('/ai-insights/templates/1', {
      template: createTemplate({ id: 1, builtin: true }),
      handlers: [post.handler, http.get(PROACTIVE + '/templates/10', () => HttpResponse.json(created))],
    });

    await view.user.click(await screen.findByRole('button', { name: '복제' }));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ name: '기본 리포트 템플릿 (복사본)' });
    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates/10'));
  });

  it('이름이 200자인 양식을 복제하면 원래 이름을 잘라 200자 안의 「(복사본)」 이름으로 보낸다 (WD-430)', async () => {
    const longName = '가'.repeat(200);
    const cloneName = '가'.repeat(194) + ' (복사본)';
    const created = createTemplate({ id: 11, name: cloneName, builtin: false });
    const post = captureRequests('post', '/proactive/templates', () => HttpResponse.json(created));
    const view = renderTemplate('/ai-insights/templates/1', {
      template: createTemplate({ id: 1, name: longName, builtin: false }),
      handlers: [post.handler, http.get(PROACTIVE + '/templates/11', () => HttpResponse.json(created))],
    });

    await view.user.click(await screen.findByRole('button', { name: '복제' }));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    const sent = (post.calls[0].body as { name: string }).name;
    expect(Array.from(sent)).toHaveLength(200);
    expect(sent).toBe(cloneName);
    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates/11'));
  });

  // 복제·API 로 생긴 100자 넘는 이름도 이름을 건드리지 않고 저장할 수 있어야 한다 — 서버 한도는 200자다
  it.each([
    ['102자 복사본', `${'가'.repeat(96)} (복사본)`],
    ['200자', '가'.repeat(200)],
  ])('이름이 %s인 양식도 설명만 고쳐 저장된다 (WD-1991)', async (_label, name) => {
    const put = captureRequests('put', '/proactive/templates/5', () => HttpResponse.json({ updatedAt: '2026-12-25T00:00:00' }));
    const { user } = await openEditor(5, name, {}, { handlers: [put.handler] });

    await fill(user, descInput(), '고친 설명');

    const save = screen.getByRole('button', { name: '저장' });
    await waitFor(() => expect(save).toBeEnabled());
    expect(screen.queryByText(/이내로 입력해주세요/)).not.toBeInTheDocument();
    await user.click(save);
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ name, description: '고친 설명' });
  });

  it('이름이 201자면 칸 아래 안내가 뜨고 저장이 꺼진다 (WD-1991)', async () => {
    const { user } = await openEditor(5, '월간 양식');

    await fill(user, nameInput(), '가'.repeat(201));

    expect(await screen.findByText('200자 이내로 입력해주세요.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toBeDisabled());
  });

  it('삭제를 누르면 확인 창이 열리고, 확인하면 DELETE 가 나간다', async () => {
    const del = captureRequests('delete', '/proactive/templates/3');
    const { user } = await openCustom(3, '삭제 대상 템플릿', {}, { handlers: [del.handler] });

    await user.click(await screen.findByRole('button', { name: '삭제' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('리포트 양식 삭제')).toBeInTheDocument();
    await user.click(within(dialog).getAllByRole('button', { name: /삭제|확인/ }).at(-1) as HTMLElement);

    await waitFor(() => expect(del.calls).toHaveLength(1));
  });

  it('이 양식을 쓰는 작업이 있으면 삭제 창이 개수와 이름을 알리고 다른 양식의 작업은 뺀다 (#364)', async () => {
    const { user, queryClient } = await openCustom(64, '사용 중 템플릿', {}, {
      jobs: [
        createJob({ id: 101, templateId: 64, templateName: '사용 중 템플릿', name: '일일 화재 리포트' }),
        createJob({ id: 102, templateId: 64, templateName: '사용 중 템플릿', name: '주간 요약 리포트' }),
        // 다른 템플릿을 쓰는 작업은 집계에서 제외된다
        createJob({ id: 103, templateId: 99, templateName: '다른 템플릿', name: '무관한 작업' }),
      ],
    });
    // 작업 목록 응답이 처리된 뒤에 연다 — 늦게 오면 집계가 비어 있다
    await expectQueriesSettled(queryClient);
    await user.click(await screen.findByRole('button', { name: '삭제' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/"사용 중 템플릿" 리포트 양식을 삭제하시겠습니까/)).toBeInTheDocument();
    const impact = within(dialog).getByTestId('template-delete-impact');
    expect(within(impact).getByText('이 양식을 사용하는 스마트 작업 2개가 기본 형식으로 전환됩니다.')).toBeInTheDocument();
    expect(within(impact).getByRole('button', { name: '일일 화재 리포트' })).toBeInTheDocument();
    expect(within(impact).getByRole('button', { name: '주간 요약 리포트' })).toBeInTheDocument();
    expect(within(impact).queryByRole('button', { name: '무관한 작업' })).not.toBeInTheDocument();
  });

  it('사용 중인 작업이 없으면 영향 안내가 없다 (#364)', async () => {
    const { user } = await openCustom(65, '미사용 템플릿', {}, {
      jobs: [createJob({ id: 104, templateId: null, templateName: null, name: '기본 형식 작업' })],
    });

    await user.click(await screen.findByRole('button', { name: '삭제' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByTestId('template-delete-impact')).not.toBeInTheDocument();
  });
});

describe('양식 상세 — 미저장 변경 이탈 가드 (이슈 #58)', () => {
  /** 새 양식 화면에서 이름을 넣어 미저장 상태로 만든다 */
  async function openDirtyNew() {
    const view = renderTemplate('/ai-insights/templates/new');
    await screen.findByRole('heading', { name: '새 리포트 양식' });
    await fill(view.user, nameInput(), '테스트 템플릿');
    await screen.findByText('미저장 변경사항');
    return view;
  }

  it('변경 사항이 없으면 목록으로 버튼이 확인 창 없이 바로 이동한다', async () => {
    const view = renderTemplate('/ai-insights/templates/new');
    await screen.findByRole('heading', { name: '새 리포트 양식' });
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();

    await view.user.click(screen.getByRole('button', { name: '목록으로' }));

    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 목록 주소엔 그릴 화면이 없어 옛 화면의 「새 리포트 양식」 제목이 사라질 때까지 기다린 뒤 부재를 본다 (WD-1663)
    await waitFor(() => expect(screen.queryByRole('heading', { name: '새 리포트 양식' })).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('이름을 넣은 뒤 목록으로를 누르면 이탈 확인 창이 뜨고 주소는 그대로다', async () => {
    const view = await openDirtyNew();

    await view.user.click(screen.getByRole('button', { name: '목록으로' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading', { name: '저장하지 않은 변경사항' })).toBeInTheDocument();
    expect(within(dialog).getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeInTheDocument();
    expect(view.location()).toBe('/ai-insights/templates/new');
  });

  it('확인 창에서 취소하면 머물고 입력값·미저장 표시가 남는다', async () => {
    const view = await openDirtyNew();
    await view.user.click(screen.getByRole('button', { name: '목록으로' }));

    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(view.location()).toBe('/ai-insights/templates/new');
    expect(nameInput()).toHaveValue('테스트 템플릿');
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();
  });

  it('확인 창에서 이탈하면 목록으로 이동한다', async () => {
    const view = await openDirtyNew();
    await view.user.click(screen.getByRole('button', { name: '목록으로' }));

    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));

    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
  });

  it('만들기가 성공하면 새 양식 상세로 가고 미저장 표시가 사라진다', async () => {
    const created = createTemplate({ id: 100, name: '신규 템플릿', builtin: false });
    const post = captureRequests('post', '/proactive/templates', () => HttpResponse.json(created));
    const view = renderTemplate('/ai-insights/templates/new', {
      handlers: [post.handler, http.get(PROACTIVE + '/templates/100', () => HttpResponse.json(created))],
    });
    await screen.findByRole('heading', { name: '새 리포트 양식' });
    await fill(view.user, nameInput(), '신규 템플릿');
    await screen.findByText('미저장 변경사항');

    await view.user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates/100'));
    expect(post.calls).toHaveLength(1);
    // 떠나지 않았으면 이름을 붙이지 않는다 (WD-1903)
    expect(await findToast('리포트 양식이 생성되었습니다.')).not.toHaveTextContent('「신규 템플릿」');
    // location() 은 렌더 전에 바뀐다(WD-1659) — 새 양식 상세에만 있는 제목 「신규 템플릿」을 먼저 기다린 뒤 부재를 본다 (WD-1663)
    expect(await screen.findByRole('heading', { name: '신규 템플릿' })).toBeInTheDocument();
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
  });

  it('새 양식의 JSON 탭에 같은 key 섹션 둘을 넣고 만들기를 누르면 막고, 겹친 key 를 토스트와 편집기 아래 안내로 알린다 (WD-1626)', async () => {
    const post = captureRequests('post', '/proactive/templates', () => HttpResponse.json(createTemplate({ id: 101, builtin: false })));
    const view = renderTemplate('/ai-insights/templates/new', { handlers: [post.handler] });
    await screen.findByRole('heading', { name: '새 리포트 양식' });
    await fill(view.user, nameInput(), 'QA29 중복 키');
    const editor = await openJsonTab(view.user);
    replaceJson(
      editor,
      '{"sections": [{"key": "dup", "type": "text", "label": "가"}, {"key": "dup", "type": "text", "label": "나"}]}',
    );

    await view.user.click(screen.getByRole('button', { name: '만들기' }));

    await findToast('섹션 Key가 중복되었습니다: "dup"');
    await expectNoRequest(post.calls);
    // 토스트가 사라져도 이유가 남도록 편집기 아래에 같은 문구가 보이고 편집기와 이어진다
    const alert = document.getElementById(editor.getAttribute('aria-describedby') ?? '');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('섹션 Key가 중복되었습니다: "dup"');
  });

  it('JSON 탭에 이름 빈 섹션과 같은 key 섹션이 함께 있으면 편집기 아래 안내도 저장 토스트와 같은 이름 오류를 먼저 보인다 (WD-1626 리뷰 후속)', async () => {
    const post = captureRequests('post', '/proactive/templates', () => HttpResponse.json(createTemplate({ id: 102, builtin: false })));
    const view = renderTemplate('/ai-insights/templates/new', { handlers: [post.handler] });
    await screen.findByRole('heading', { name: '새 리포트 양식' });
    await fill(view.user, nameInput(), 'QA29 빈 이름');
    const editor = await openJsonTab(view.user);
    replaceJson(
      editor,
      '{"sections": [{"key": "dup", "type": "text", "label": ""}, {"key": "dup", "type": "text", "label": "나"}]}',
    );
    const message = '섹션 "dup" (1번째 섹션)의 이름(label)이 비어 있습니다.';

    // 만들기 전에도 편집기 아래에 저장이 막힐 이유(이름 빔)가 보인다 — 예전엔 key 중복만 보였다
    const alert = () => document.getElementById(editor.getAttribute('aria-describedby') ?? '');
    await waitFor(() => expect(alert()).toHaveTextContent(message));

    await view.user.click(screen.getByRole('button', { name: '만들기' }));

    // 저장 토스트와 편집기 아래 안내가 같은 문구다
    await findToast(message);
    await expectNoRequest(post.calls);
    expect(alert()).toHaveAttribute('role', 'alert');
    expect(alert()).toHaveTextContent(message);
  });

  it('JSON 탭의 children 이 배열이 아니면 만들기·빌더 탭 전환을 막고 편집기 아래에 안내한다 (WD-1626)', async () => {
    const post = captureRequests('post', '/proactive/templates', () => HttpResponse.json(createTemplate({ id: 102, builtin: false })));
    const view = renderTemplate('/ai-insights/templates/new', { handlers: [post.handler] });
    await screen.findByRole('heading', { name: '새 리포트 양식' });
    await fill(view.user, nameInput(), 'children 형식');
    const editor = await openJsonTab(view.user);
    replaceJson(editor, '{"sections": [{"key": "g", "type": "group", "label": "그룹", "children": {"length": 1}}]}');

    const alert = await waitFor(() => {
      const el = document.getElementById(editor.getAttribute('aria-describedby') ?? '');
      expect(el).toHaveTextContent('섹션 "g"의 하위 섹션(children)은 목록이어야 합니다');
      return el;
    });
    expect(alert).toHaveAttribute('role', 'alert');
    await view.user.click(screen.getByRole('tab', { name: '빌더' }));
    // 막은 경로에서만 토스트가 뜬다 — 탭 전환이 startTransition 이라 클릭 직후 aria-selected 만 보면 막지 않아도 통과할 수 있다.
    // 토스트 문구가 편집기 아래 안내와 같아야 한다(형태 → key 같은 순서·같은 문구, WD-1625 와 합침)
    await findToast(alert?.textContent ?? '');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'JSON' })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.getByRole('tab', { name: '빌더' })).toHaveAttribute('aria-selected', 'false');
    await view.user.click(screen.getByRole('button', { name: '만들기' }));
    await expectNoRequest(post.calls);
  });

  it('수만 단계 중첩 JSON 도 화면이 무너지지 않고 검사 실패 안내를 보이며 만들기를 막는다 (WD-1626)', async () => {
    const post = captureRequests('post', '/proactive/templates', () => HttpResponse.json(createTemplate({ id: 103, builtin: false })));
    const view = renderTemplate('/ai-insights/templates/new', { handlers: [post.handler] });
    await screen.findByRole('heading', { name: '새 리포트 양식' });
    await fill(view.user, nameInput(), '깊은 중첩');
    const editor = await openJsonTab(view.user);
    // 재귀가 RangeError 를 던질 만큼 깊게 — 문자열 반복으로 한 번에 만든다
    const depth = 20000;
    let json = '';
    for (let i = 0; i < depth; i++) json += `{"key":"g${i}","type":"group","label":"g","children":[`;
    json += '{"key":"x","type":"text","label":"x"}';
    for (let i = 0; i < depth; i++) json += ']}';
    replaceJson(editor, '{"sections": [' + json + ']}');

    await waitFor(() => {
      const el = document.getElementById(editor.getAttribute('aria-describedby') ?? '');
      expect(el).toHaveTextContent(SECTION_CHECK_FAILED_MESSAGE);
    });
    await view.user.click(screen.getByRole('button', { name: '만들기' }));
    await findToast(SECTION_CHECK_FAILED_MESSAGE);
    await expectNoRequest(post.calls);
  });

  it('JSON 탭의 중복 key 안내는 key 를 고치면 사라진다 (WD-1626)', async () => {
    const view = renderTemplate('/ai-insights/templates/new');
    await screen.findByRole('heading', { name: '새 리포트 양식' });
    const editor = await openJsonTab(view.user);
    replaceJson(
      editor,
      '{"sections": [{"key": "dup", "type": "text", "label": "가"}, {"key": "dup", "type": "text", "label": "나"}]}',
    );
    expect(await screen.findByText('섹션 Key가 중복되었습니다: "dup"')).toBeInTheDocument();

    replaceJson(
      editor,
      '{"sections": [{"key": "dup", "type": "text", "label": "가"}, {"key": "dup2", "type": "text", "label": "나"}]}',
    );
    await waitFor(() => expect(screen.queryByText('섹션 Key가 중복되었습니다: "dup"')).not.toBeInTheDocument());
    expect(editor).not.toHaveAttribute('aria-describedby');
  });

  it('편집 중 이름을 바꾸고 취소하면 이탈 확인 창이 뜬다', async () => {
    const { user } = await openEditor(50, '편집 대상 템플릿');
    await fill(user, nameInput(), '수정된 이름');
    await screen.findByText('미저장 변경사항');

    await user.click(screen.getByRole('button', { name: '취소' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading', { name: '저장하지 않은 변경사항' })).toBeInTheDocument();
  });
});

describe('양식 상세 — 링크 이동 이탈 가드 (이슈 #552)', () => {
  /**
   * 사이드바를 대신하는 일반 링크 + 새 양식 화면을 한 라우터에 올린다.
   * 이탈 가드는 document 클릭 캡처라 링크가 어디 있든 같다 — 실제 앱 셸 사이드바 배선은 E2E template-detail.spec.ts 「이슈 #552」(@flow)가 지킨다.
   */
  function renderWithLink() {
    return renderAiInsight(
      <>
        <nav>
          <Link to="/analytics/queries">쿼리</Link>
        </nav>
        <Routes>
          <Route path={DETAIL_ROUTE} element={<ReportTemplateDetailPage />} />
          <Route path="/analytics/queries" element={<p>쿼리 화면</p>} />
        </Routes>
      </>,
      {
        path: '/ai-insights/templates/new',
        handlers: [
          http.get(PROACTIVE + '/templates', () => HttpResponse.json([])),
          http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
        ],
      },
    );
  }

  it('이름을 넣은 뒤 링크를 누르면 확인 창이 뜨고 주소가 유지되며, 취소하면 입력값이 남는다', async () => {
    const view = renderWithLink();
    await screen.findByRole('heading', { name: '새 리포트 양식' });
    await fill(view.user, nameInput(), 'PE-TEST-template');
    await screen.findByText('미저장 변경사항');

    await view.user.click(screen.getByRole('link', { name: '쿼리' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeInTheDocument();
    expect(view.location()).toBe('/ai-insights/templates/new');

    await view.user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(view.location()).toBe('/ai-insights/templates/new');
    expect(nameInput()).toHaveValue('PE-TEST-template');
  });

  it('이탈을 확정하면 링크가 가리키는 화면으로 이동한다', async () => {
    const view = renderWithLink();
    await screen.findByRole('heading', { name: '새 리포트 양식' });
    await fill(view.user, nameInput(), 'PE-TEST-template');
    await view.user.click(screen.getByRole('link', { name: '쿼리' }));

    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));

    await waitFor(() => expect(view.location()).toBe('/analytics/queries'));
  });

  it('변경 사항이 없으면 링크를 눌러도 확인 창 없이 바로 이동한다', async () => {
    const view = renderWithLink();
    await screen.findByRole('heading', { name: '새 리포트 양식' });

    await view.user.click(screen.getByRole('link', { name: '쿼리' }));

    await waitFor(() => expect(view.location()).toBe('/analytics/queries'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 새 화면(「쿼리 화면」)을 먼저 기다린 뒤 부재를 본다 (WD-1663)
    expect(await screen.findByText('쿼리 화면')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

describe('양식 상세 — 이름 검증·저장 (이슈 #200·WD-501·WD-135)', () => {
  it('편집 중 이름을 비우면 저장이 꺼지고 안내가 보이며, 다시 넣으면 켜진다', async () => {
    const { user } = await openEditor(200, '유효성 테스트 템플릿');

    await user.clear(nameInput());
    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toBeDisabled());
    expect(screen.getByText('이름을 입력해주세요.')).toBeInTheDocument();

    await fill(user, nameInput(), '수정된 템플릿 이름');
    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toBeEnabled());
  });

  it('서버가 400 을 돌려주면 오류 토스트가 뜬다', async () => {
    const put = captureRequests('put', '/proactive/templates/202', () => HttpResponse.json({ message: '템플릿 이름은 필수입니다.' }, { status: 400 }));
    const { user } = await openEditor(202, '서버 검증 테스트', {}, { handlers: [put.handler] });

    await fill(user, nameInput(), '서버에서 거부될 이름');
    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    await findToast('템플릿 이름은 필수입니다.');
  });

  it('설명·작성 스타일을 비우고 저장하면 빈 값으로 보내 지워진다 (WD-135)', async () => {
    // 예전에는 비운 필드를 아예 빼고 보내 서버가 「바꾸지 않음」으로 받아 옛 값이 남았다
    const put = captureRequests('put', '/proactive/templates/210', () => new HttpResponse(null, { status: 204 }));
    const { user } = await openEditor(210, '비우기 양식', { description: '테스트 설명', style: '간결하게' }, { handlers: [put.handler] });
    expect(descInput()).toHaveValue('테스트 설명');
    expect(styleInput()).toHaveValue('간결하게');

    await user.clear(descInput());
    await user.clear(styleInput());
    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ name: '비우기 양식', description: '', style: '' });
    await findToast('리포트 양식이 수정되었습니다.');
  });

  it('새 양식에 공백만 입력하면 안내가 보이고 만들기가 꺼지며 요청이 나가지 않는다 (WD-501)', async () => {
    const post = captureRequests('post', '/proactive/templates');
    const view = renderTemplate('/ai-insights/templates/new', { handlers: [post.handler] });
    await screen.findByRole('heading', { name: '새 리포트 양식' });

    await fill(view.user, nameInput(), '   ');

    expect(await screen.findByText('이름을 입력해주세요.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '만들기' })).toBeDisabled());
    await expectNoRequest(post.calls);
  });

  it('기존 양식 이름을 공백으로 바꾸면 안내가 보이고 저장이 꺼지며 요청이 나가지 않는다 (WD-501)', async () => {
    const put = captureRequests('put', '/proactive/templates/501');
    const { user } = await openEditor(501, '공백 검증 양식', {}, { handlers: [put.handler] });

    await fill(user, nameInput(), '   ');

    expect(await screen.findByText('이름을 입력해주세요.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toBeDisabled());
    await expectNoRequest(put.calls);
  });

  it('서버가 이름 필드 오류(400 errors.name)를 주면 이름 칸 아래에 문구가 보이고 토스트는 없다 (WD-501)', async () => {
    const put = captureRequests('put', '/proactive/templates/502', () =>
      HttpResponse.json({ status: 400, message: '입력값 검증에 실패했습니다.', errors: { name: '템플릿 이름은 필수입니다.' } }, { status: 400 }),
    );
    const { user } = await openEditor(502, '서버 필드 오류 양식', {}, { handlers: [put.handler] });

    await fill(user, nameInput(), '서버가 거부할 이름');
    await user.click(screen.getByRole('button', { name: '저장' }));

    const field = nameInput().closest('div.space-y-2') as HTMLElement;
    expect(await within(field).findByText('템플릿 이름은 필수입니다.')).toBeInTheDocument();
    await expectNoToast();
  });

  it('이름 앞뒤 공백은 잘라서 저장 요청에 보낸다 (WD-501)', async () => {
    const put = captureRequests('put', '/proactive/templates/503', () => HttpResponse.json({ updatedAt: '2026-12-12T00:00:00' }));
    const { user } = await openEditor(503, '공백 정리 양식', {}, { handlers: [put.handler] });

    await fill(user, nameInput(), '  새 이름 양식  ');
    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ name: '새 이름 양식' });
  });
});

// 저장 차단 로직은 CodeMirror 문서 변경(dispatch)으로 확인한다 — 실제 키 입력은 E2E template-detail.spec.ts(@input)가 지킨다.
describe('양식 상세 — 섹션 Key 검증·삭제 (#361)', () => {
  it('그룹 하위의 불량 key 는 저장을 막고 토스트로 알린다', async () => {
    const put = captureRequests('put', '/proactive/templates/61');
    const { user } = await openEditor(61, '중첩키 검증 템플릿', { sections: [] }, { handlers: [put.handler] });
    const editor = await openJsonTab(user);
    // WD-420: 코드 편집 칸에 접근 가능한 이름이 있다(위 textbox 조회가 그 이름으로 찾는다)
    replaceJson(editor, '{"sections":[{"key":"grp","type":"group","label":"그룹","children":[{"key":"BAD KEY!","type":"text","label":"불량키"}]}]}');

    await user.click(screen.getByRole('button', { name: '저장' }));

    await findToast('섹션 Key "BAD KEY!"가 올바르지 않습니다');
    await expectNoRequest(put.calls);
  });

  it('그룹 하위와 최상위에 걸친 중복 key 는 저장을 막는다', async () => {
    const put = captureRequests('put', '/proactive/templates/62');
    const { user } = await openEditor(62, '중복키 검증 템플릿', { sections: [] }, { handlers: [put.handler] });
    const editor = await openJsonTab(user);
    replaceJson(
      editor,
      '{"sections":[{"key":"summary","type":"text","label":"요약"},{"key":"grp","type":"group","label":"그룹","children":[{"key":"summary","type":"text","label":"중복키"}]}]}',
    );

    await user.click(screen.getByRole('button', { name: '저장' }));

    await findToast('섹션 Key가 중복되었습니다: "summary"');
    await expectNoRequest(put.calls);
  });

  it('중복 key 가 이미 저장된 양식에서 그룹 하위 섹션만 지워지고 최상위 섹션은 남는다', async () => {
    const { user } = await openEditor(63, '중복키 잔존 템플릿', {
      sections: [
        createTemplateSection({ key: 'summary', type: 'text', label: '최상위 요약' }),
        { ...createTemplateSection({ key: 'grp', type: 'group', label: '그룹' }), children: [createTemplateSection({ key: 'summary', type: 'text', label: '그룹 하위 중복키' })] },
      ],
    });
    expect(screen.getAllByTestId('section-tree-item')).toHaveLength(3);

    await user.click(screen.getByRole('button', { name: '그룹 하위 중복키 섹션 삭제' }));
    // WD-1382: 삭제는 확인 창을 거친다
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(screen.getAllByTestId('section-tree-item')).toHaveLength(2));
    expect(screen.getAllByTestId('section-tree-item').filter((el) => el.textContent?.includes('최상위 요약'))).toHaveLength(1);
    expect(screen.getAllByTestId('section-tree-item').filter((el) => el.textContent?.includes('그룹 하위 중복키'))).toHaveLength(0);

    // 실제 데이터(JSON 탭)에서도 최상위 요약이 살아 있어야 한다 — 여기가 무음 유실 지점이었다
    const editor = await openJsonTab(user);
    const parsed = JSON.parse((EditorView.findFromDOM(editor) as EditorView).state.doc.toString());
    expect(parsed.sections).toHaveLength(2);
    expect(parsed.sections[0].label).toBe('최상위 요약');
    expect(parsed.sections[1].children ?? []).toHaveLength(0);
  });
});

describe('양식 편집 — 동시 편집 충돌(낙관적 잠금) (WD-364)', () => {
  /** 서버 버전 — 마이크로초까지 있는 문자열을 그대로 되돌려 보내는지 보려고 소수점 6자리를 쓴다 */
  const V1 = '2026-10-30T10:00:00.123456';

  /** 버전을 가진 가짜 양식 서버. PUT 의 기준 버전이 다르면 409 EDIT_CONFLICT, 같거나 없으면 반영하고 새 버전만 돌려준다 */
  function versionedServer(gates: { put?: Promise<void>; getAfterSave?: Promise<void> } = {}) {
    const state = { version: V1, seq: 1, description: 'base-desc', style: 'base-style', puts: [] as UpdateReportTemplateRequest[] };
    const detail = () => createTemplate({ id: 210, name: '버전 양식', builtin: false, description: state.description, style: state.style, updatedAt: state.version });
    const handlers = [
      http.get(PROACTIVE + '/templates/210', async () => {
        // 저장이 반영된 뒤의 단건 재조회만 붙잡는다(WD-1932)
        if (state.seq > 1) await gates.getAfterSave;
        return HttpResponse.json(detail());
      }),
      http.get(PROACTIVE + '/templates', () => HttpResponse.json([detail()])),
      http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
      http.put(PROACTIVE + '/templates/210', async ({ request }) => {
        const body = (await request.json()) as UpdateReportTemplateRequest;
        state.puts.push(body);
        await gates.put;
        if ('expectedUpdatedAt' in body && body.expectedUpdatedAt !== state.version) {
          return HttpResponse.json(
            { status: 409, code: 'EDIT_CONFLICT', message: '이 리포트 양식은 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.' },
            { status: 409 },
          );
        }
        state.description = body.description ?? state.description;
        state.style = body.style ?? state.style;
        state.seq += 1;
        state.version = '2026-10-30T10:00:0' + state.seq + '.111111';
        return HttpResponse.json({ updatedAt: state.version });
      }),
    ];
    /** 다른 탭(다른 사람)이 먼저 저장했다 — 서버 내용(설명·작성 스타일)과 버전이 바뀐다 */
    const otherTabSaves = (desc: string, style: string) => {
      state.description = desc;
      state.style = style;
      state.seq += 1;
      state.version = '2026-10-30T10:00:0' + state.seq + '.654321';
    };
    return { state, handlers, otherTabSaves };
  }

  const conflictDialog = () => screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
  const save = () => screen.getByRole('button', { name: '저장' });

  /** 상세를 열고 편집 모드로 들어가 설명을 바꾼다 */
  async function openAndEdit(server: ReturnType<typeof versionedServer>, value: string, extra: RequestHandler[] = []) {
    const view = renderAiInsight(<ReportTemplateDetailPage />, {
      path: '/ai-insights/templates/210',
      route: DETAIL_ROUTE,
      handlers: [...extra, ...server.handlers],
    });
    await view.user.click(await screen.findByRole('button', { name: '편집' }));
    await screen.findByPlaceholderText('리포트 양식 이름');
    await fill(view.user, descInput(), value);
    return view;
  }

  /** 저장 뒤 단건 재조회가 붙잡힌 채 「편집」을 눌러 다시 고쳐 저장하고, 첫 저장의 버전을 기준으로 보냈는지 본다 (WD-1932) */
  async function saveAgainBeforeRefetch(
    view: ReturnType<typeof renderAiInsight>,
    server: ReturnType<typeof versionedServer>,
    afterFirst: string,
  ) {
    await screen.findByPlaceholderText('리포트 양식 이름');
    expect(descInput()).toHaveValue('first');
    await fill(view.user, descInput(), 'second');
    await view.user.click(save());
    await waitFor(() => expect(server.state.puts).toHaveLength(2));
    expect(server.state.puts[1].expectedUpdatedAt).toBe(afterFirst);
    await screen.findByRole('button', { name: '편집' });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  }

  const editButton = () => screen.getByRole('button', { name: '편집' });

  it('저장을 보내고 떠났다 다시 연 양식을 저장이 끝나자마자 고쳐 저장해도 자기 저장과 충돌하지 않는다 (WD-1932)', async () => {
    const put = createGate();
    const get = createGate();
    const server = versionedServer({ put: put.promise, getAfterSave: get.promise });
    const view = renderAiInsight(
      <Routes>
        <Route path="/ai-insights/templates" element={<ReportTemplatesTab />} />
        <Route path={DETAIL_ROUTE} element={<ReportTemplateDetailPage />} />
      </Routes>,
      { path: '/ai-insights/templates/210', handlers: server.handlers },
    );
    try {
      await view.user.click(await screen.findByRole('button', { name: '편집' }));
      await screen.findByPlaceholderText('리포트 양식 이름');
      await fill(view.user, descInput(), 'first');
      await view.user.click(save());
      await waitFor(() => expect(server.state.puts).toHaveLength(1));
      await leaveTo(view, '/ai-insights/templates');
      await leaveTo(view, '/ai-insights/templates/210');
      expect(await screen.findByRole('button', { name: '편집' })).toBeDisabled();

      put.release();
      await waitFor(() => expect(editButton()).toBeEnabled());
      const afterFirst = server.state.version;
      await view.user.click(editButton());
      await saveAgainBeforeRefetch(view, server, afterFirst);
    } finally {
      put.release();
      get.release();
    }
  });

  it('저장 뒤 재조회가 끝나기 전에 편집을 열었다 취소해도 기준 버전이 옛것으로 돌아가지 않는다 (WD-1932)', async () => {
    const get = createGate();
    const server = versionedServer({ getAfterSave: get.promise });
    try {
      const view = await openAndEdit(server, 'first');
      await view.user.click(save());
      await view.user.click(await screen.findByRole('button', { name: '편집' }));
      const afterFirst = server.state.version;
      await view.user.click(await screen.findByRole('button', { name: '취소' }));
      await view.user.click(await screen.findByRole('button', { name: '편집' }));
      await saveAgainBeforeRefetch(view, server, afterFirst);
    } finally {
      get.release();
    }
  });

  it('저장 요청이 상세의 updatedAt 을 그대로 싣고, 응답의 새 버전으로 이어 저장해도 충돌하지 않는다', async () => {
    const server = versionedServer();
    const view = await openAndEdit(server, 'first');
    await view.user.click(save());
    await waitFor(() => expect(server.state.puts).toHaveLength(1));
    // 서버가 준 문자열 그대로(마이크로초 포함) — Date 로 바꾸면 잘려서 매번 충돌한다
    expect(server.state.puts[0].expectedUpdatedAt).toBe(V1);
    await findToast('리포트 양식이 수정되었습니다.');
    await screen.findByRole('button', { name: '편집' });

    // 바로 다시 고쳐 저장 — 기준은 저장 응답의 새 버전이어야 한다(자기 저장과 충돌하지 않는다)
    const afterFirst = server.state.version;
    await view.user.click(screen.getByRole('button', { name: '편집' }));
    await screen.findByPlaceholderText('리포트 양식 이름');
    await fill(view.user, descInput(), 'second');
    await view.user.click(save());
    await waitFor(() => expect(server.state.puts).toHaveLength(2));
    expect(server.state.puts[1].expectedUpdatedAt).toBe(afterFirst);
    await screen.findByRole('button', { name: '편집' });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(server.state.description).toBe('second');
  });

  it('다른 탭이 먼저 저장했으면 충돌 창이 뜨고, 「내 변경으로 덮어쓰기」는 같은 내용을 기준 버전 없이 다시 보낸다', async () => {
    const server = versionedServer();
    const view = await openAndEdit(server, 'mine');
    server.otherTabSaves('other-tab', 'other-style');
    await view.user.click(save());

    const dialog = await conflictDialog();
    expect(dialog).toHaveTextContent('이 리포트 양식은 편집을 시작한 뒤 다른 사용자 또는 다른 탭에서 변경되었습니다');
    expect(server.state.puts[0].expectedUpdatedAt).toBe(V1);
    expect(server.state.description).toBe('other-tab');
    // 편집 모드는 그대로 — 내 변경이 화면에 남아 있다
    expect(descInput()).toHaveValue('mine');

    await view.user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(server.state.puts).toHaveLength(2));
    expect('expectedUpdatedAt' in server.state.puts[1]).toBe(false);
    // 기준 버전만 빠지고 나머지(섹션 포함)는 첫 저장과 같다
    expect(server.state.puts[1]).toEqual({ ...server.state.puts[0], expectedUpdatedAt: undefined });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await screen.findByRole('button', { name: '편집' });
    expect(server.state.description).toBe('mine');
  });

  it('「다시 불러오기」는 내 변경을 버리고 설명·작성 스타일을 최신으로 바꾸며(편집 모드 유지), 이어 저장하면 최신 버전을 보낸다', async () => {
    const server = versionedServer();
    const view = await openAndEdit(server, 'mine');
    await fill(view.user, styleInput(), 'my-style');
    server.otherTabSaves('other-tab', 'other-style');
    await view.user.click(save());

    const dialog = await conflictDialog();
    await view.user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(save()).toBeInTheDocument();
    await waitFor(() => expect(descInput()).toHaveValue('other-tab'));
    // 스타일은 편집 중 재조회로 바뀌지 않는 상태라 따로 채워져야 한다
    expect(styleInput()).toHaveValue('other-style');

    const latest = server.state.version;
    await fill(view.user, descInput(), 'after-reload');
    await view.user.click(save());
    await waitFor(() => expect(server.state.puts).toHaveLength(2));
    expect(server.state.puts[1].expectedUpdatedAt).toBe(latest);
    expect(server.state.puts[1].style).toBe('other-style');
    await screen.findByRole('button', { name: '편집' });
    expect(server.state.description).toBe('after-reload');
  });

  it('「다시 불러오기」 조회 중 창을 닫으면 늦은 응답이 입력·새 충돌 창을 건드리지 않는다 (WD-1740)', async () => {
    const server = versionedServer();
    const view = await openAndEdit(server, 'mine');
    server.otherTabSaves('other-tab', 'other-style');
    await view.user.click(save());
    const dialog = await conflictDialog();

    const held = await reloadThenDismiss(view.user, dialog, PROACTIVE + '/templates/210');

    await fill(view.user, descInput(), 'after-close');
    await view.user.click(save());
    await conflictDialog();
    await releaseHeldReload(held.release);

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(descInput()).toHaveValue('after-close');
    // 고치지 않은 작성 스타일도 옛 값 그대로다
    expect(styleInput()).toHaveValue('base-style');
  });

  it('「다시 불러오기」가 404 면 지금처럼 지워진 양식을 알린다 (WD-1740)', async () => {
    const server = versionedServer();
    const view = await openAndEdit(server, 'mine');
    server.otherTabSaves('other-tab', 'other-style');
    await view.user.click(save());
    const dialog = await conflictDialog();

    let singleGets = 0;
    let listGets = 0;
    mswServer.use(
      http.get(PROACTIVE + '/templates/210', () => {
        singleGets += 1;
        return HttpResponse.json({ status: 404, message: 'not found' }, { status: 404 });
      }),
      http.get(PROACTIVE + '/templates', () => {
        listGets += 1;
        return HttpResponse.json([]);
      }),
    );
    await view.user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));

    expect(await findToast('리포트 양식을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).toBeInTheDocument();
    // 목록만 다시 받아 돌아간 목록에 지워진 양식이 남지 않는다 — 단건은 무효화하지 않는다(시험은 재시도를 꺼 「다시 불러오기」 한 번뿐, WD-2063)
    await waitFor(() => expect(listGets).toBe(1));
    expect(singleGets).toBe(1);
    // 서버 오류 문구의 토스트를 함께 띄우지 않는다(WD-2063)
    expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(1);
    // 편집 중이라 떠나기 확인 창을 거친다
    expect(await screen.findByRole('alertdialog', { name: '저장하지 않은 변경사항' })).toBeInTheDocument();
    // 지워진 대상은 덮어쓸 수 없으니 충돌 창은 닫힌다(WD-2063) — 떠나기 창에 가린 창은 role 조회에 안 잡혀 제목 글자로 본다
    await waitFor(() => expect(screen.queryByText('다른 곳에서 먼저 변경되었습니다')).toBeNull());
  });

  // 재조회 실패(500)를 한 번 알린 뒤에는 알림 effect 가 다음 실패를 건너뛴다 — 그 상태에서 삭제를 알게 되는 두 길 모두 충돌 창이 닫혀야 한다
  it.each(['「다시 불러오기」', '뒤에서 돈 재조회'])('재조회 실패를 이미 알린 뒤 %s가 404 여도 충돌 창이 닫힌다 (WD-2063)', async (via) => {
    const server = versionedServer();
    const view = await openAndEdit(server, 'mine');
    const failGet = (status: number) =>
      mswServer.use(http.get(PROACTIVE + '/templates/210', () => HttpResponse.json({ status, message: 'fail' }, { status })));
    const refetch = () => void view.queryClient.refetchQueries({ queryKey: ['proactive', 'templates', 210] });
    failGet(500);
    refetch();
    const leave = await screen.findByRole('alertdialog', { name: '저장하지 않은 변경사항' }, { timeout: 10_000 });
    await view.user.click(within(leave).getByRole('button', { name: '취소' }));
    server.otherTabSaves('other-tab', 'other-style');
    await view.user.click(save());
    const dialog = await conflictDialog();

    failGet(404);
    if (via === '뒤에서 돈 재조회') refetch();
    else await view.user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.queryByText('다른 곳에서 먼저 변경되었습니다')).toBeNull(), { timeout: 10_000 });
    expect(await screen.findByText(/삭제되었거나 볼 수 없게 되었습니다/)).toBeInTheDocument();
    expect(descInput()).toHaveValue('mine');
  });

  it('덮어쓰기가 404 면 충돌 창이 닫히고, 「취소」로 남으면 삭제 배너만 보인다 (WD-2063)', async () => {
    const server = versionedServer();
    const view = await openAndEdit(server, 'mine');
    server.otherTabSaves('other-tab', 'other-style');
    await view.user.click(save());
    const dialog = await conflictDialog();

    mswServer.use(
      http.put(PROACTIVE + '/templates/210', () => HttpResponse.json({ status: 404, message: 'not found' }, { status: 404 })),
    );
    await view.user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    expect(await findToast('리포트 양식을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).toBeInTheDocument();
    const leaveDialog = await screen.findByRole('alertdialog', { name: '저장하지 않은 변경사항' });
    await view.user.click(within(leaveDialog).getByRole('button', { name: '취소' }));

    // 성공할 수 없는 「덮어쓰기」를 다시 권하지 않는다 — 남는 창이 없어야 한다
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(await screen.findByText(/삭제되었거나 볼 수 없게 되었습니다/)).toBeInTheDocument();
    expect(save()).toBeDisabled();
    expect(descInput()).toHaveValue('mine');
  });

  it('캐시가 있는 채로 다시 들어온 상세(앱 안 이동)도 기준 버전과 섹션을 채워 보낸다', async () => {
    // 상세 캐시가 이미 있으면 첫 렌더의 양식이 이전 값 추적 초깃값과 같아 섹션·기준 버전 채우기를 건너뛰었다 —
    // 기준 버전이 null 로 나가 서버가 비교하지 않고(조용한 덮어쓰기), 섹션도 빈 배열로 나가 통째로 지워질 수 있었다.
    const server = versionedServer();
    const view = renderAiInsight(
      <>
        <nav>
          <Link to="/ai-insights/jobs">작업 목록</Link>
          <Link to="/ai-insights/templates/210">양식 210</Link>
        </nav>
        <Routes>
          <Route path="/ai-insights/jobs" element={<p>작업 목록 화면</p>} />
          <Route path={DETAIL_ROUTE} element={<ReportTemplateDetailPage />} />
        </Routes>
      </>,
      { path: '/ai-insights/templates/210', handlers: server.handlers },
    );
    await screen.findByRole('heading', { name: '버전 양식' });

    // 새로고침 없이 앱 안에서 다른 화면으로 갔다가 같은 양식으로 돌아온다
    await view.user.click(screen.getByRole('link', { name: '작업 목록' }));
    await screen.findByText('작업 목록 화면');
    await view.user.click(screen.getByRole('link', { name: '양식 210' }));
    await screen.findByRole('heading', { name: '버전 양식' });

    await view.user.click(await screen.findByRole('button', { name: '편집' }));
    await screen.findByPlaceholderText('리포트 양식 이름');
    await fill(view.user, descInput(), 'revisit');
    await view.user.click(save());
    await waitFor(() => expect(server.state.puts).toHaveLength(1));
    expect(server.state.puts[0].expectedUpdatedAt).toBe(V1);
    // 섹션도 서버 값 그대로 실려야 한다(빈 배열이면 저장이 섹션을 지운다)
    expect(server.state.puts[0].sections?.length).toBe(2);
  });

  it('코드 없는 409 는 충돌 창이 아니라 서버 문구 토스트로 안내한다', async () => {
    const server = versionedServer();
    const view = await openAndEdit(server, 'mine', [
      http.put(PROACTIVE + '/templates/210', () => HttpResponse.json({ status: 409, message: '같은 이름의 양식이 이미 있습니다.' }, { status: 409 })),
    ]);

    await view.user.click(save());

    await findToast('같은 이름의 양식이 이미 있습니다.');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

describe('양식 이름 필수 표시와 만들기 안내 (WD-812)', () => {
  const HINT = '이름을 입력하면 만들 수 있습니다.';

  it('새 양식: 이름 라벨에 * 가 있고, 비어 있으면 안내가 보이며 이름 칸에 이어진다', async () => {
    renderTemplate('/ai-insights/templates/new');

    await screen.findByRole('heading', { name: '새 리포트 양식' });
    expect(document.querySelector('label[for="tpl-name"]')).toHaveTextContent('*');
    expect(screen.getByText(HINT)).toBeInTheDocument();
    expect(nameInput().getAttribute('aria-describedby')).toMatch(/tpl-name-hint/);
    expect(screen.getByRole('button', { name: '만들기' })).toBeDisabled();
  });

  it('새 양식: 이름을 넣으면 안내가 사라지고 만들기가 켜지며, 누르면 입력한 이름으로 한 번 요청한다', async () => {
    const post = captureRequests('post', '/proactive/templates', () => HttpResponse.json(createTemplate({ id: 99, name: '월간 리포트', builtin: false })));
    const view = renderTemplate('/ai-insights/templates/new', { handlers: [post.handler, http.get(PROACTIVE + '/templates/99', () => HttpResponse.json(createTemplate({ id: 99, name: '월간 리포트', builtin: false })))] });
    await screen.findByRole('heading', { name: '새 리포트 양식' });

    await fill(view.user, nameInput(), '월간 리포트');
    await waitFor(() => expect(screen.queryByText(HINT)).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: '만들기' })).toBeEnabled());

    await view.user.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ name: '월간 리포트' });
  });

  it('새 양식: 이름을 넣었다가 지우면 안내 대신 오류 문구만 보인다', async () => {
    const view = renderTemplate('/ai-insights/templates/new');
    await screen.findByRole('heading', { name: '새 리포트 양식' });

    await fill(view.user, nameInput(), '월간 리포트');
    await view.user.clear(nameInput());

    expect(await screen.findByText('이름을 입력해주세요.')).toBeInTheDocument();
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  });

  it('기존 양식 편집 모드: 이름 라벨에 * 는 있고 안내는 없다', async () => {
    await openEditor(1, '기본 리포트 템플릿');

    expect(document.querySelector('label[for="tpl-name"]')).toHaveTextContent('*');
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  });
});

describe('양식 섹션 지시 — 데이터에 없는 값 요구 안내 (WD-774)', () => {
  const BASE_DESCRIPTION = '이 지시는 AI 프롬프트에 포함되어 섹션 내용 생성을 안내합니다. ' + REPORT_NUMBER_SOURCE_GUIDE;
  const instructionField = () => screen.getByLabelText('AI 지시 (Instruction)');
  const unsupportedHint = () => screen.queryByTestId('instruction-unsupported-hint');

  /** 새 양식에서 Text 섹션을 하나 추가한다 — 추가한 섹션이 바로 선택돼 속성 편집기가 열린다 */
  async function openNewWithTextSection(handlers: RequestHandler[] = []) {
    const view = renderTemplate('/ai-insights/templates/new', { handlers });
    await screen.findByRole('heading', { name: '새 리포트 양식' });
    await view.user.click(screen.getByRole('button', { name: /섹션 추가/ }));
    await view.user.click(await screen.findByRole('menuitem', { name: /Text/ }));
    await screen.findByText(/key:\s*text_1/);
    return view;
  }

  it('새 양식에서 섹션을 추가하면 AI 지시 아래에 수치 출처 안내가 보이고 입력 칸 설명에 연결된다', async () => {
    await openNewWithTextSection();

    expect(instructionField()).toBeInTheDocument();
    expect(screen.getByText(REPORT_NUMBER_SOURCE_GUIDE)).toBeInTheDocument();
    expect(instructionField()).toHaveAccessibleDescription(BASE_DESCRIPTION);
    expect(unsupportedHint()).not.toBeInTheDocument();
  });

  it('지시에 「목표 대비 달성률」을 쓰면 찾은 낱말로 주의 문구가 뜨고, 낱말을 지우면 사라진다', async () => {
    const { user } = await openNewWithTextSection();

    await fill(user, instructionField(), '목표 대비 달성률');

    const hint = await screen.findByTestId('instruction-unsupported-hint');
    expect(hint).toHaveTextContent(formatUnsupportedValueHint(['목표', '달성률']));
    expect(hint.textContent).toBe(formatUnsupportedValueHint(['목표', '달성률']));
    expect(hint).toHaveTextContent('「데이터 없음」으로 나오거나 출처 미확인 경고가 붙습니다.');
    // 입력 중 바뀐 상태를 읽기 프로그램이 정중하게(polite) 알린다
    expect(screen.getAllByRole('status').filter((el) => el.contains(hint))).toHaveLength(1);
    expect(instructionField()).toHaveAccessibleDescription(/「목표」·「달성률」 같은 값이 있습니다/);

    await fill(user, instructionField(), '이번 주 처리 건수를 요약');
    await waitFor(() => expect(unsupportedHint()).not.toBeInTheDocument());
    expect(instructionField()).toHaveAccessibleDescription(BASE_DESCRIPTION);
  });

  it('그 값을 쓰지 말라는 금지 문장(「목표 수치는 쓰지 마세요.」)에는 주의 문구가 뜨지 않는다', async () => {
    const { user } = await openNewWithTextSection();

    // 먼저 주의가 뜨는 지시로 문구가 실제로 그려지는 상태를 확인한 뒤 금지 문장으로 바꾼다 — 처음부터 없던 것과 구분한다
    await fill(user, instructionField(), '목표 수치를 보여 주세요.');
    expect((await screen.findByTestId('instruction-unsupported-hint')).textContent).toBe(formatUnsupportedValueHint(['목표']));

    await fill(user, instructionField(), '목표 수치는 쓰지 마세요.');
    await waitFor(() => expect(unsupportedHint()).not.toBeInTheDocument());
    expect(screen.getByText(REPORT_NUMBER_SOURCE_GUIDE)).toBeInTheDocument();
    expect(instructionField()).toHaveAccessibleDescription(BASE_DESCRIPTION);
  });

  it('주의 문구가 떠 있어도 새 양식 저장(POST)이 나가고 지시가 그대로 실린다', async () => {
    const created = createTemplate({ id: 774, name: '달성률 양식', builtin: false });
    const post = captureRequests('post', '/proactive/templates', () => HttpResponse.json(created));
    const { user, location } = await openNewWithTextSection([post.handler, http.get(PROACTIVE + '/templates/774', () => HttpResponse.json(created))]);

    await fill(user, nameInput(), '달성률 양식');
    await fill(user, instructionField(), '목표 대비 달성률을 표로 정리');
    expect(await screen.findByTestId('instruction-unsupported-hint')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({
      name: '달성률 양식',
      sections: [{ key: 'text_1', type: 'text', instruction: '목표 대비 달성률을 표로 정리' }],
    });
    await waitFor(() => expect(location()).toBe('/ai-insights/templates/774'));
  });

  it('저장된 지시에 주의 낱말이 있으면 편집 화면에서 바로 보이고, 수정 저장(PUT)도 막지 않는다', async () => {
    const sections = [createTemplateSection({ key: 'outlook', type: 'text', label: '전망 섹션', instruction: '다음 달 예측과 전망을 쓰세요.' })];
    const put = captureRequests('put', '/proactive/templates/775', () => HttpResponse.json({ updatedAt: '2026-12-12T00:00:00' }));
    const { user } = await openEditor(775, '지시 안내 양식', { sections }, { handlers: [put.handler] });

    await user.click(screen.getAllByText('전망 섹션')[0]);
    // 낱말은 지시에 처음 나온 순서(예측 → 전망)로 보인다
    expect((await screen.findByTestId('instruction-unsupported-hint')).textContent).toBe(formatUnsupportedValueHint(['예측', '전망']));

    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ sections: [{ key: 'outlook', instruction: '다음 달 예측과 전망을 쓰세요.' }] });
  });

  it('정적(고정 텍스트) 섹션에는 지시 칸이 없으므로 수치 출처 안내·주의 문구도 없다', async () => {
    const { user } = await openEditor(776, '지시 안내 양식', {
      sections: [
        // 고정 텍스트에 주의 낱말이 있어도 AI 가 채우지 않으므로 안내하지 않는다
        createTemplateSection({ key: 'notice', type: 'text', label: '고정 안내', static: true, content: '올해 목표는 별도 문서를 참고하세요.', instruction: undefined }),
      ],
    });

    await user.click(screen.getAllByText('고정 안내')[0]);

    expect(await screen.findByLabelText('고정 텍스트')).toHaveValue('올해 목표는 별도 문서를 참고하세요.');
    expect(screen.queryByLabelText('AI 지시 (Instruction)')).not.toBeInTheDocument();
    expect(screen.queryByText(REPORT_NUMBER_SOURCE_GUIDE)).not.toBeInTheDocument();
    expect(unsupportedHint()).not.toBeInTheDocument();
  });
});

describe('양식 섹션 타입 아이콘 (WD-893)', () => {
  /** 영역 안에 이모지(Extended_Pictographic)가 하나도 없음을 단언한다 */
  function expectNoEmoji(el: HTMLElement) {
    expect((el.textContent ?? '').match(/\p{Extended_Pictographic}/gu) ?? []).toEqual([]);
  }
  const hiddenSvgs = (el: Element) => el.querySelectorAll('svg[aria-hidden="true"]');

  it('미리보기 섹션 헤더가 이모지 대신 svg 아이콘을 쓰고 알 수 없는 타입은 아이콘이 없다', async () => {
    renderTemplate('/ai-insights/templates/1', {
      template: createTemplate({
        id: 1,
        builtin: true,
        sections: [
          createTemplateSection({ key: 'a', type: 'text', label: '텍스트 요약' }),
          createTemplateSection({ key: 'b', type: 'cards', label: 'KPI 지표' }),
          createTemplateSection({ key: 'g', type: 'group', label: '그룹 A', children: [createTemplateSection({ key: 'c', type: 'list', label: '하위 목록' })] }),
          createTemplateSection({ key: 'u', type: 'unknown_type' as never, label: '알 수 없는 섹션' }),
        ],
      }),
    });

    const heading = await screen.findByRole('heading', { name: '섹션 구조 미리보기' });
    const card = heading.closest('[data-slot="card"]') as HTMLElement;
    const textLabel = await within(card).findByText('텍스트 요약');
    expectNoEmoji(card);
    expect(hiddenSvgs(textLabel.parentElement as Element)).toHaveLength(1);
    expect(hiddenSvgs(within(card).getByText('그룹 A').parentElement as Element)).toHaveLength(1);
    const unknownLabel = within(card).getByText('알 수 없는 섹션');
    expect(hiddenSvgs(unknownLabel.parentElement as Element)).toHaveLength(0);
  });

  it('섹션 추가 메뉴 항목이 svg 아이콘 + 라벨 접근 이름을 갖는다', async () => {
    const view = renderTemplate('/ai-insights/templates/new');
    await screen.findByRole('heading', { name: '새 리포트 양식' });

    await view.user.click(screen.getByRole('button', { name: '섹션 추가' }));
    for (const name of ['Text', 'Cards', 'Divider']) {
      const item = await screen.findByRole('menuitem', { name });
      expect(hiddenSvgs(item)).toHaveLength(1);
    }
    expectNoEmoji(screen.getByRole('menu'));
  });

  it('편집 트리·타입 선택·타입 가이드·하위 추가 메뉴에 이모지가 없다', async () => {
    const { user } = await openEditor(1, '아이콘 양식', {
      sections: [
        createTemplateSection({ key: 'sum', type: 'text', label: '요약 섹션', required: false }),
        // 하위 추가 드롭다운은 group 섹션 줄에만 있어 그룹을 함께 둔다
        createTemplateSection({ key: 'grp', type: 'group', label: '묶음 섹션', children: [] }),
      ],
    });

    const treeRow = screen.getAllByText('요약 섹션')[0].parentElement as HTMLElement;
    // 트리 줄에는 드래그·추가·삭제 아이콘도 있어 text 타입 아이콘(lucide-type)만 센다
    expect(treeRow.querySelectorAll('svg.lucide-type[aria-hidden="true"]')).toHaveLength(1);
    expectNoEmoji(treeRow);
    await user.click(screen.getAllByText('요약 섹션')[0]);

    const typeCombo = await screen.findByRole('combobox', { name: '타입' });
    expect(typeCombo).toHaveTextContent('Text');
    expectNoEmoji(typeCombo);

    const guide = screen.getByText('타입 가이드').parentElement as HTMLElement;
    expect(hiddenSvgs(guide)).toHaveLength(1);
    expectNoEmoji(guide);

    const groupRow = screen.getAllByText('묶음 섹션')[0].parentElement as HTMLElement;
    await user.click(within(groupRow).getByRole('button', { name: '하위 섹션 추가' }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) expect(hiddenSvgs(item)).toHaveLength(1);
    expectNoEmoji(screen.getByRole('menu'));
  });

  it('JSON 탭 섹션 추가 버튼에 이모지가 없다', async () => {
    const { user } = await openEditor(1, '아이콘 JSON 양식');
    await openJsonTab(user);

    const toolbar = screen.getByText('섹션 추가:').parentElement as HTMLElement;
    expect(within(toolbar).getByRole('button', { name: 'Text' }).querySelectorAll('svg')).toHaveLength(1);
    expectNoEmoji(toolbar);
  });

  it('미리보기 alert·chart·recommendation 플레이스홀더가 lucide 아이콘을 쓴다', async () => {
    renderTemplate('/ai-insights/templates/1', {
      template: createTemplate({
        id: 1,
        builtin: true,
        sections: [
          createTemplateSection({ key: 'al', type: 'alert', label: '경고' }),
          createTemplateSection({ key: 'ch', type: 'chart', label: '차트 분석' }),
          createTemplateSection({ key: 're', type: 'recommendation', label: '권고' }),
        ],
      }),
    });

    const heading = await screen.findByRole('heading', { name: '섹션 구조 미리보기' });
    const preview = heading.closest('[data-slot="card"]') as HTMLElement;
    await within(preview).findByText('경고');
    expectNoEmoji(preview);
    expect(within(preview).getByText('차트 영역')).toBeInTheDocument();

    // 섹션 카드마다 svg 2개 = 헤더 아이콘 + 플레이스홀더 아이콘
    for (const label of ['경고', '차트 분석', '권고']) {
      const sectionCard = within(preview).getAllByTestId('section-preview-card').find((el) => el.textContent?.includes(label)) as HTMLElement;
      expect(hiddenSvgs(sectionCard)).toHaveLength(2);
    }
  });
});

describe('양식 상세 — 양식이 많을 때 (WD-1321)', () => {
  it('단건 조회가 오면 전체 목록(여러 페이지)이 끝나기 전에도 상세를 그린다', async () => {
    // 목록 page 1 이 끝나지 않아도 단건 조회 결과로 화면을 그려야 한다 — 양식이 많을수록 목록 읽기가 길어진다
    const gate = createGate();
    const all = Array.from({ length: 263 }, (_, i) => createTemplate({ id: 100 + i, name: 'zzcap' + i, builtin: false }));
    try {
      renderAiInsight(<ReportTemplateDetailPage />, {
        path: '/ai-insights/templates/250',
        route: DETAIL_ROUTE,
        handlers: [
          http.get(PROACTIVE + '/templates/250', () => HttpResponse.json(createTemplate({ id: 250, name: 'zzcap150', builtin: false }))),
          http.get(PROACTIVE + '/templates', async ({ request }) => {
            const params = new URL(request.url).searchParams;
            const page = Number(params.get('page') ?? 0);
            const size = Math.min(Number(params.get('size') ?? 50), 200);
            // page 1 은 풀어 줄 때까지 응답하지 않는다
            if (page === 1) await gate.promise;
            return HttpResponse.json(all.slice(page * size, (page + 1) * size));
          }),
          http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
        ],
      });

      expect(await screen.findByRole('heading', { name: 'zzcap150' })).toBeInTheDocument();
    } finally {
      gate.release();
    }
  });
});

describe('양식 JSON — 저장되지 않는 최상위 키 (WD-1573)', () => {
  const OUTPUT_MSG = '1번째 줄의 "output_format" 는 저장되지 않는 키입니다. 최상위에는 sections 만 둘 수 있습니다.';
  const OBJECT_MSG = '최상위는 { "sections": [...] } 객체여야 합니다.';
  /** 편집기 문서를 파싱해 최상위 키 목록을 돌려준다 */
  /** 편집기 문서 원문 */
  const docText = (editor: HTMLElement) => (EditorView.findFromDOM(editor) as EditorView).state.doc.toString();
  const topKeys = (editor: HTMLElement) => Object.keys(JSON.parse(docText(editor)));

  it('읽기 모드 섹션 구조 문서에 output_format 이 없고 최상위 키가 sections 뿐이다', async () => {
    await openCustom(1573, '최상위 키 양식');
    const editor = await screen.findByRole('textbox', { name: '양식 JSON (읽기 전용)' });
    const doc = docText(editor);
    expect(doc).not.toContain('output_format');
    expect(topKeys(editor)).toEqual(['sections']);
  });

  it('편집 JSON 탭 문서의 최상위 키가 sections 뿐이고, 취소 뒤 읽기 문서에도 output_format 이 없다', async () => {
    const { user } = await openEditor(1574, '최상위 키 편집 양식');
    const editor = await openJsonTab(user);
    expect(topKeys(editor)).toEqual(['sections']);

    await user.click(screen.getByRole('button', { name: '취소' }));
    const readEditor = await screen.findByRole('textbox', { name: '양식 JSON (읽기 전용)' });
    expect(docText(readEditor)).not.toContain('output_format');
  });

  it('sections 밖 키는 문구로 알리고 저장·빌더 탭 전환을 막으며, 키를 지우면 풀려 저장된다', async () => {
    const put = captureRequests('put', '/proactive/templates/1575', () => HttpResponse.json({ updatedAt: '2026-12-16T00:00:00' }));
    const { user } = await openEditor(1575, '최상위 키 차단 양식', { sections: [] }, { handlers: [put.handler] });
    const editor = await openJsonTab(user);
    replaceJson(editor, '{"sections":[],"output_format":"html"}');
    expect(await screen.findByText(OUTPUT_MSG)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '저장' }));
    await findToast(OUTPUT_MSG);
    await expectNoRequest(put.calls);

    await user.click(screen.getByRole('tab', { name: '빌더' }));
    await findToast(OUTPUT_MSG);
    expect(screen.getByRole('tab', { name: 'JSON' })).toHaveAttribute('aria-selected', 'true');

    replaceJson(editor, '{"sections":[{"key":"s1","type":"text","label":"요약"}]}');
    // 앞선 토스트에도 같은 문구가 남아 있으므로 토스트 밖(편집기 아래) 문구만 센다
    await waitFor(() => expect(screen.queryAllByText(OUTPUT_MSG).filter((el) => !el.closest('[data-sonner-toast]')).length).toBe(0));
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ sections: [{ key: 's1', type: 'text', label: '요약' }] });
  });

  it('최상위가 배열이면 객체 아님 문구로 알리고 저장을 막는다', async () => {
    const put = captureRequests('put', '/proactive/templates/1576');
    const { user } = await openEditor(1576, '최상위 배열 양식', { sections: [] }, { handlers: [put.handler] });
    const editor = await openJsonTab(user);
    replaceJson(editor, '[]');
    expect(await screen.findByText(OBJECT_MSG)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '저장' }));
    await findToast(OBJECT_MSG);
    await expectNoRequest(put.calls);
  });

  it('새 양식 JSON 탭: 기본 문서 키가 sections 뿐이고 모르는 키는 만들기를 막는다', async () => {
    const post = captureRequests('post', '/proactive/templates', () => HttpResponse.json(createTemplate({ id: 1577, name: '새 양식', builtin: false })));
    const view = renderTemplate('/ai-insights/templates/new', { handlers: [post.handler] });
    await screen.findByRole('heading', { name: '새 리포트 양식' });
    await fill(view.user, nameInput(), '새 양식');
    const editor = await openJsonTab(view.user);
    expect(topKeys(editor)).toEqual(['sections']);

    replaceJson(editor, '{"sections":[],"style":"x"}');
    expect(await screen.findByText('1번째 줄의 "style" 는 저장되지 않는 키입니다. 최상위에는 sections 만 둘 수 있습니다.')).toBeInTheDocument();
    await view.user.click(screen.getByRole('button', { name: '만들기' }));
    await expectNoRequest(post.calls);
  });
});

describe('양식 상세 — 지워진 양식 404 뒤 목록 캐시 (WD-1609)', () => {
  it('지워진 양식에 들어가 404 면 양식 목록 캐시를 무효화해 돌아간 목록에 그 행이 남지 않는다 (WD-1609)', async () => {
    let singleGets = 0;
    let listGets = 0;
    const view = renderTemplate('/ai-insights/templates/9', {
      handlers: [
        http.get(PROACTIVE + '/templates/9', () => {
          singleGets += 1;
          return HttpResponse.json({ message: 'not found' }, { status: 404 });
        }),
        http.get(PROACTIVE + '/templates', () => {
          listGets += 1;
          return HttpResponse.json([createTemplate({ id: 9, name: '이미 지워진 양식', builtin: false })]);
        }),
      ],
    });
    // 목록 탭을 거쳐 들어온 상황 — 목록 캐시에 지워진 양식 행이 남아 있다
    view.queryClient.setQueryData(['proactive', 'templates'], [createTemplate({ id: 9, name: '이미 지워진 양식', builtin: false })]);

    await findToast('리포트 양식을 찾을 수 없습니다.');

    // 목록 캐시가 낡았다고 표시되거나(비활성) 즉시 다시 받았다(활성) — 둘 중 하나여야 돌아간 목록이 지워진 행을 그리지 않는다
    await waitFor(() => {
      const state = view.queryClient.getQueryState(['proactive', 'templates']);
      expect(state?.isInvalidated === true || listGets >= 2).toBe(true);
    });
    // 단건 조회는 재시도 없이 한 번뿐이다
    expect(singleGets).toBe(1);
  });
});

describe('양식 JSON 편집기 — 섹션 추가 형태 검사 (WD-1638)', () => {
  /** 막힌 이유(저장 검사와 같은 문구) 앞뒤에 「추가할 수 없음」과 「먼저 고쳐 주세요」를 붙인 토스트 문구 */
  const blocked = (reason: string) => `섹션을 추가할 수 없습니다. ${reason} JSON 을 먼저 고쳐 주세요.`;
  const ROOT_NOT_OBJECT = blocked('최상위는 { "sections": [...] } 객체여야 합니다.');
  const SECTIONS_NOT_ARRAY = blocked('1번째 줄의 "sections" 는 배열([...])이어야 합니다.');
  const SYNTAX_ERROR = blocked('JSON 형식이 올바르지 않습니다. 1번째 줄의 쉼표, 큰따옴표, 괄호를 확인하세요.');
  const SECTIONS_TWICE = blocked('1번째 줄에 "sections" 가 한 번 더 있습니다. sections 는 하나만 둘 수 있습니다.');
  const EXTRA_KEY = blocked('1번째 줄의 "extra" 는 저장되지 않는 키입니다. 최상위에는 sections 만 둘 수 있습니다.');
  const SECTION_NOT_OBJECT = blocked('1번째 줄의 sections 항목은 객체({...})여야 합니다.');

  /** 툴바의 「섹션 추가: Text」 버튼 */
  const textButton = () => within(screen.getByText('섹션 추가:').parentElement as HTMLElement).getByRole('button', { name: 'Text' });

  // 형태가 맞지 않는 문서는 바꾸지 않고 이유만 토스트로 알린다 — 예전엔 sections 를 통째로 지우거나 아무 안내가 없었다
  it.each([
    [1638, '객체 sections', '{"sections": {"a": {"key":"a","type":"text","label":"가"}}}', SECTIONS_NOT_ARRAY],
    [1639, '최상위 배열', '[{"key":"a"}]', ROOT_NOT_OBJECT],
    [1640, '최상위 null', 'null', ROOT_NOT_OBJECT],
    [1641, '문법 오류', '{"sections": [],}', SYNTAX_ERROR],
    [1642, 'sections null', '{"sections": null}', SECTIONS_NOT_ARRAY],
    // JSON.parse 는 마지막 sections 만 남겨 앞의 섹션 a 가 다시 쓰기에서 사라진다
    [1644, 'sections 두 번', '{"sections": [{"key":"a","type":"text","label":"가"}], "sections": []}', SECTIONS_TWICE],
    [1645, 'sections 안 null 항목', '{"sections": [null]}', SECTION_NOT_OBJECT],
    [1646, '저장되지 않는 최상위 키', '{"sections": [], "extra": 1}', EXTRA_KEY],
  ])('%i %s 문서에서 섹션을 추가하면 문서를 그대로 두고 이유를 토스트로 알린다 (WD-1638)', async (id, label, input, message) => {
    const { user } = await openEditor(id, `${label} 양식`);
    const editor = await openJsonTab(user);
    replaceJson(editor, input);

    await user.click(textButton());

    await findToast(message);
    expect(docOf(editor)).toBe(input);
  });

  it('빈 객체 {} 에는 토스트 없이 섹션이 추가된다 (WD-1638)', async () => {
    const { user } = await openEditor(1643, '빈 객체 양식');
    const editor = await openJsonTab(user);
    replaceJson(editor, '{}');

    await user.click(textButton());

    await expectNoToast();
    expect(JSON.parse(docOf(editor)).sections).toEqual([expect.objectContaining({ key: 'new_text', type: 'text' })]);
  });

  // 긴 문서에서도 잘못된 항목을 찾을 수 있게 첫 비객체 항목의 줄을 알린다 — 예전엔 줄 번호가 없었다 (WD-1638 리뷰 후속)
  it('sections 의 객체 아닌 항목은 그 항목이 있는 줄을 알린다 (WD-1638)', async () => {
    const { user } = await openEditor(1647, '비객체 항목 줄 양식');
    const editor = await openJsonTab(user);
    const input = '{\n  "sections": [\n    {"key":"a","type":"text","label":"가"},\n    "[not]",\n    null\n  ]\n}';
    replaceJson(editor, input);

    await user.click(textButton());

    await findToast(blocked('4번째 줄의 sections 항목은 객체({...})여야 합니다.'));
    expect(docOf(editor)).toBe(input);
  });

  // 막힌 채 여러 번 눌러도 같은 안내가 쌓이지 않는다 — 고정 id 로 한 토스트를 바꿔 쓴다 (WD-1638 리뷰 후속)
  it.each([
    [1648, '형태 오류', '[]', ROOT_NOT_OBJECT],
    [1649, '비객체 항목', '{"sections": [1]}', SECTION_NOT_OBJECT],
  ])('%i %s 문서에서 섹션 추가를 두 번 눌러도 토스트는 하나다 (WD-1638)', async (id, label, input, message) => {
    const { user } = await openEditor(id, `${label} 두 번 양식`);
    const editor = await openJsonTab(user);
    replaceJson(editor, input);

    await user.click(textButton());
    await findToast(message);
    await user.click(textButton());
    await findToast(message);

    expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(1);
  });
});

/** status 로 실패하는 응답 — extra 로 code 등을 더한다 */
const failure = (status: number, extra: Record<string, unknown> = {}) => () =>
  HttpResponse.json({ status, message: '서버가 준 사유', ...extra }, { status });

/** 다른 화면으로 옮긴다 — 미저장 폼이면 뜨는 이탈 확인에서 「이탈」을 누른다 */
async function leaveTo(view: ReturnType<typeof renderAiInsight>, url: string) {
  await moveTo(url);
  const guard = screen.queryByRole('alertdialog');
  if (guard) await view.user.click(within(guard).getByRole('button', { name: '이탈' }));
  await waitFor(() => expect(view.location()).toBe(url));
}

describe('만들기·삭제·복제·저장을 기다리며 화면을 떠났을 때 (WD-1903)', () => {
  const LIST_PATH = '/ai-insights/templates';
  // 이동을 부르면 사라지는 쿼리를 붙인 목록 주소 — 「주소 그대로」 단언이 목록→목록 이동도 잡게 한다
  const AWAY_PATH = LIST_PATH + '?from=leave';
  const DELETED = '리포트 양식이 삭제되었습니다.';
  const NOT_FOUND = '리포트 양식을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.';
  const monthly = createTemplate({ id: 3, name: '월간 양식', builtin: false });
  const other = createTemplate({ id: 4, name: '다른 양식', builtin: false });
  const noContent = () => new HttpResponse(null, { status: 204 });
  /** 목록·상세 라우트를 함께 올린다(새 양식은 상세 라우트의 id=new) */
  function open(path: string, handler: RequestHandler) {
    return renderAiInsight(
      <Routes>
        <Route path={LIST_PATH} element={<ReportTemplatesTab />} />
        <Route path={DETAIL_ROUTE} element={<ReportTemplateDetailPage />} />
      </Routes>,
      {
        path,
        toastDuration: Infinity,
        handlers: [
          handler,
          http.get(PROACTIVE + '/templates/3', () => HttpResponse.json(monthly)),
          http.get(PROACTIVE + '/templates/4', () => HttpResponse.json(other)),
          http.get(PROACTIVE + '/templates', () => HttpResponse.json([monthly, other])),
          http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
        ],
      },
    );
  }

  /** 양식 3 에서 삭제를 확정하고 응답은 붙잡아 둔다 */
  async function pressDelete(respond: () => Response, path = LIST_PATH + '/3') {
    const del = holdRequest('delete', '/proactive/templates/3', respond);
    const view = open(path, del.handler);
    await view.user.click(await screen.findByRole('button', { name: '삭제' }));
    await view.user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    return { view, release: del.release };
  }

  const headerButtons = () => ['복제', '편집', '삭제'].map((name) => screen.getByRole('button', { name }));

  it.each([
    ['성공', noContent, '「월간 양식」 리포트 양식이 삭제되었습니다.', ''],
    ['실패(500)', failure(500), '「월간 양식」 리포트 양식 삭제에 실패했습니다.', '서버가 준 사유'],
    ['404', failure(404), '「월간 양식」 ' + NOT_FOUND, ''],
  ] as const)('떠난 뒤 삭제 %s 는 이름을 넣어 알리고 옮기지 않는다', async (_case, respond, title, reason) => {
    const { view, release } = await pressDelete(respond);
    await leaveTo(view, AWAY_PATH);

    release();

    // 사유가 없는 경우의 빈 문자열은 단언이 거부하므로 제목과 함께 본다
    expect(await findToast(title)).toHaveTextContent(title + reason);
    expect(view.location()).toBe(AWAY_PATH);
  });

  it('다른 양식으로 옮긴 뒤 삭제가 끝나도 그 양식에 머물고 그 양식은 잠기지 않는다', async () => {
    const { view, release } = await pressDelete(noContent);
    await leaveTo(view, LIST_PATH + '/4');
    await screen.findByRole('heading', { name: '다른 양식' });
    expect(await screen.findByRole('button', { name: '편집' })).toBeEnabled();

    release();

    await findToast('「월간 양식」 ' + DELETED);
    expect(view.location()).toBe(LIST_PATH + '/4');
  });

  /** 삭제를 보내고 목록에 갔다가 같은 양식으로 돌아온다 */
  async function pressDeleteAndReturn(respond: () => Response) {
    const pressed = await pressDelete(respond);
    await leaveTo(pressed.view, LIST_PATH);
    await leaveTo(pressed.view, LIST_PATH + '/3');
    await screen.findByRole('button', { name: '삭제' });
    for (const button of headerButtons()) expect(button).toBeDisabled();
    return pressed;
  }

  it('같은 양식으로 돌아오면 지우는 동안 잠기고, 성공하면 지금 문구로 알리고 목록으로 간다', async () => {
    const { view, release } = await pressDeleteAndReturn(noContent);

    release();

    const toast = await findToast(DELETED);
    expect(toast).not.toHaveTextContent('「월간 양식」');
    await waitFor(() => expect(view.location()).toBe(LIST_PATH));
  });

  it('같은 양식으로 돌아온 뒤 삭제가 실패하면 잠금이 풀린다', async () => {
    const { release } = await pressDeleteAndReturn(failure(500));

    release();

    await waitFor(() => {
      for (const button of headerButtons()) expect(button).toBeEnabled();
    });
  });

  it.each([
    ['끝에 / 가 붙은 주소의 삭제 성공', noContent, DELETED, LIST_PATH + '/3/'],
    ['삭제 404', failure(404), NOT_FOUND, LIST_PATH + '/3'],
  ] as const)('떠나지 않음 — %s 는 지금 문구로 알리고 목록으로 간다', async (_case, respond, message, path) => {
    const { view, release } = await pressDelete(respond, path);

    release();

    const toast = await findToast(message);
    expect(toast).not.toHaveTextContent('「월간 양식」');
    await waitFor(() => expect(view.location()).toBe(LIST_PATH));
  });

  /** 새 양식에서 「만들기」를 보내고 목록으로 떠난다 */
  async function pressCreateAndLeave(respond: () => Response) {
    const create = holdRequest('post', '/proactive/templates', respond);
    const view = open(LIST_PATH + '/new', create.handler);
    await screen.findByPlaceholderText('리포트 양식 이름');
    await fill(view.user, nameInput(), '새 월간 양식');
    const button = screen.getByRole('button', { name: '만들기' });
    await waitFor(() => expect(button).toBeEnabled());
    await view.user.click(button);
    await waitFor(() => expect(create.calls).toHaveLength(1));
    await leaveTo(view, AWAY_PATH);
    return { view, release: create.release };
  }

  const created = () => HttpResponse.json(createTemplate({ id: 9, name: '새 월간 양식', builtin: false }), { status: 201 });

  it.each([
    ['성공', created, '「새 월간 양식」 리포트 양식이 생성되었습니다.', ''],
    ['이름 중복', failure(409, { code: 'DUPLICATE_NAME' }), '「새 월간 양식」 리포트 양식을 만들지 못했습니다 — 같은 이름의 양식이 이미 있습니다.', ''],
    ['칸 오류(400)', failure(400, { code: 'VALIDATION_FAILED', errors: { name: '이름이 너무 깁니다' } }), '「새 월간 양식」 리포트 양식 생성에 실패했습니다.', '이름이 너무 깁니다'],
  ] as const)('떠난 뒤 만들기 %s 는 이름을 넣어 알리고 옮기지 않는다', async (_case, respond, title, reason) => {
    const { view, release } = await pressCreateAndLeave(respond);

    release();

    // 사유가 없는 경우의 빈 문자열은 단언이 거부하므로 제목과 함께 본다
    expect(await findToast(title)).toHaveTextContent(title + reason);
    expect(view.location()).toBe(AWAY_PATH);
  });

  it('떠났다 새 양식을 다시 열어 쓰는 중에 앞 만들기가 성공해도 쓰던 값이 남는다', async () => {
    const { view, release } = await pressCreateAndLeave(created);
    await leaveTo(view, LIST_PATH + '/new');
    await screen.findByPlaceholderText('리포트 양식 이름');
    await fill(view.user, nameInput(), '두 번째');

    release();

    await findToast('「새 월간 양식」 리포트 양식이 생성되었습니다.');
    expect(view.location()).toBe(LIST_PATH + '/new');
    expect(nameInput()).toHaveValue('두 번째');
  });

  it('떠나지 않고 삭제하면 목록으로 replace 한다 — 뒤로 가기가 지운 양식으로 돌아가지 않는다', async () => {
    const { view, release } = await pressDelete(noContent);
    const before = window.history.length;

    release();

    await waitFor(() => expect(view.location()).toBe(LIST_PATH));
    expect(window.history.length).toBe(before);
  });

  /** 양식 3 에서 「복제」를 누르고 응답은 붙잡아 둔다 */
  async function pressClone(respond: () => Response) {
    const post = holdRequest('post', '/proactive/templates', respond);
    const view = open(LIST_PATH + '/3', post.handler);
    await view.user.click(await screen.findByRole('button', { name: '복제' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    return { view, release: post.release };
  }

  const cloned = () => HttpResponse.json(createTemplate({ id: 4, name: '월간 양식 (복사본)', builtin: false }), { status: 201 });

  it.each([
    ['성공', cloned, '"월간 양식 (복사본)" 리포트 양식이 복제되었습니다.', ''],
    ['실패(500)', failure(500), '「월간 양식」 리포트 양식 복제에 실패했습니다.', '서버가 준 사유'],
  ] as const)('떠난 뒤 복제 %s 는 이름을 넣어 알리고 옮기지 않는다', async (_case, respond, title, reason) => {
    const { view, release } = await pressClone(respond);
    await leaveTo(view, AWAY_PATH);

    release();

    expect(await findToast(title)).toHaveTextContent(title + reason);
    expect(view.location()).toBe(AWAY_PATH);
  });

  it('복제를 기다리는 동안 편집을 시작했으면 옮기지 않고 쓰던 값이 남는다', async () => {
    const { view, release } = await pressClone(cloned);
    await view.user.click(screen.getByRole('button', { name: '편집' }));
    await screen.findByPlaceholderText('리포트 양식 이름');
    await fill(view.user, nameInput(), '쓰는 중');

    release();

    await findToast('"월간 양식 (복사본)" 리포트 양식이 복제되었습니다.');
    expect(view.location()).toBe(LIST_PATH + '/3');
    expect(nameInput()).toHaveValue('쓰는 중');
  });

  /** 양식 3 의 이름을 고쳐 「저장」을 보내고 응답은 붙잡아 둔다 */
  async function pressSave(respond: () => Response) {
    const put = holdRequest('put', '/proactive/templates/3', respond);
    const view = open(LIST_PATH + '/3', put.handler);
    await view.user.click(await screen.findByRole('button', { name: '편집' }));
    await screen.findByPlaceholderText('리포트 양식 이름');
    await fill(view.user, nameInput(), '고친 양식');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    return { view, release: put.release };
  }

  const saved = () => HttpResponse.json({ updatedAt: '2026-12-25T00:00:00' });

  it.each([
    ['성공', saved, '「고친 양식」 리포트 양식이 수정되었습니다.', ''],
    ['실패(500)', failure(500), '「월간 양식」 리포트 양식 수정에 실패했습니다.', '서버가 준 사유'],
    ['편집 충돌', failure(409, { code: 'EDIT_CONFLICT' }), '「월간 양식」 리포트 양식을 저장하지 못했습니다 — 편집하는 동안 다른 곳에서 변경되었습니다.', ''],
    ['404', failure(404), '「월간 양식」 ' + NOT_FOUND, ''],
    ['이름 중복', failure(409, { code: 'DUPLICATE_NAME' }), '「월간 양식」 리포트 양식을 저장하지 못했습니다 — 「고친 양식」 양식이 이미 있습니다.', ''],
  ] as const)('떠난 뒤 저장 %s 는 이름을 넣어 알리고 옮기지 않는다', async (_case, respond, title, reason) => {
    const { view, release } = await pressSave(respond);
    await leaveTo(view, AWAY_PATH);

    release();

    expect(await findToast(title)).toHaveTextContent(title + reason);
    expect(view.location()).toBe(AWAY_PATH);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  /** 저장을 보내고 목록에 갔다가 같은 양식으로 돌아온다 — 저장 중이라 버튼이 잠겨 있다 (WD-1932) */
  async function pressSaveAndReturn(respond: () => Response) {
    const pressed = await pressSave(respond);
    await leaveTo(pressed.view, LIST_PATH);
    await leaveTo(pressed.view, LIST_PATH + '/3');
    await screen.findByRole('button', { name: '편집' });
    for (const button of headerButtons()) expect(button).toBeDisabled();
    return pressed;
  }

  it.each([
    ['500', failure(500), '「월간 양식」 리포트 양식 수정에 실패했습니다.'],
    ['404', failure(404), '「월간 양식」 ' + NOT_FOUND],
  ] as const)(
    '저장을 보내고 떠났다 같은 양식을 다시 열면 저장하는 동안 잠기고, 실패(%s)하면 알리고 풀린다 (WD-1932)',
    async (_case, respond, title) => {
      const { view, release } = await pressSaveAndReturn(respond);

      release();

      await findToast(title);
      await waitFor(() => {
        for (const button of headerButtons()) expect(button).toBeEnabled();
      });
      expect(view.location()).toBe(LIST_PATH + '/3');
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    },
  );
});

describe('저장·만들기를 기다리는 동안 입력 잠금 (WD-1932)', () => {
  /** 섹션 영역(트리·빌더·JSON)을 감싼 inert 요소 — 잠기지 않았으면 null */
  const sectionArea = () => screen.getByRole('tab', { name: '빌더' }).closest('[inert]');

  /** 이름·설명·작성 스타일·섹션 영역·취소가 모두 잠겼는가(또는 모두 풀렸는가) */
  function expectLocked(locked: boolean) {
    for (const field of [nameInput(), descInput(), styleInput()]) {
      if (locked) expect(field).toHaveAttribute('readonly');
      else expect(field).not.toHaveAttribute('readonly');
    }
    if (locked) expect(sectionArea()).not.toBeNull();
    else expect(sectionArea()).toBeNull();
    const cancel = screen.getByRole('button', { name: '취소' });
    if (locked) expect(cancel).toHaveAttribute('aria-disabled', 'true');
    else expect(cancel).not.toHaveAttribute('aria-disabled');
  }

  /** 양식 5 를 편집으로 열고, 저장(PUT) 응답은 붙잡아 둔다 */
  async function openHeldSave(respond: () => Response) {
    const put = holdRequest('put', '/proactive/templates/5', respond);
    const view = await openEditor(5, '월간 양식', {}, { handlers: [put.handler] });
    return { view, put };
  }

  /** 「저장」을 누르고 요청이 나갈 때까지 기다린다 */
  async function pressSave({ view, put }: Awaited<ReturnType<typeof openHeldSave>>) {
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
  }

  it('저장하는 동안 입력·섹션·취소가 잠기고, 성공하면 읽기 모드로 돌아온다', async () => {
    const opened = await openHeldSave(() => HttpResponse.json({ updatedAt: '2026-12-25T00:00:00' }));
    const { view, put } = opened;
    expectLocked(false);
    await pressSave(opened);

    expectLocked(true);
    const before = descInput().value;
    await view.user.type(descInput(), '그사이 쓴 값');
    expect(descInput()).toHaveValue(before);
    await view.user.click(screen.getByRole('button', { name: '취소' }));
    expect(nameInput()).toBeInTheDocument();

    put.release();

    await findToast('리포트 양식이 수정되었습니다.');
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
  });

  it('저장이 이름 중복으로 실패하면 이름 칸 아래에 알리고, 풀린 칸에 쓰던 값이 남는다', async () => {
    const opened = await openHeldSave(failure(409, { code: 'DUPLICATE_NAME', message: '이미 있는 이름입니다.' }));
    const { view, put } = opened;
    await fill(view.user, nameInput(), '겹치는 이름');
    await pressSave(opened);
    await view.user.click(screen.getByRole('button', { name: '취소' }));

    put.release();

    expect(await screen.findByText('이미 있는 이름입니다.')).toBeInTheDocument();
    await waitFor(() => expectLocked(false));
    expect(nameInput()).toHaveValue('겹치는 이름');
  });

  it('바꾼 것 없이 저장한 뒤 404 가 와도 기다리는 동안 쓴 값이 생기지 않는다', async () => {
    const opened = await openHeldSave(failure(404));
    const { view, put } = opened;
    await pressSave(opened);
    expectLocked(true);
    const before = descInput().value;
    await view.user.type(descInput(), '그사이 쓴 값');
    expect(descInput()).toHaveValue(before);

    put.release();

    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('만드는 동안 입력·섹션·취소가 잠기고, 실패(500)하면 풀려 쓰던 값이 남는다', async () => {
    const post = holdRequest('post', '/proactive/templates', failure(500));
    const view = renderTemplate('/ai-insights/templates/new', { handlers: [post.handler] });
    await screen.findByPlaceholderText('리포트 양식 이름');
    await fill(view.user, nameInput(), '새 양식');
    await view.user.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));

    expectLocked(true);

    post.release();

    await waitFor(() => expectLocked(false));
    expect(nameInput()).toHaveValue('새 양식');
  });

  it('복제를 기다리는 동안 시작한 편집은 잠기지 않고, 저장까지 마쳐도 복제본으로 옮기지 않는다', async () => {
    const post = holdRequest('post', '/proactive/templates', () =>
      HttpResponse.json(createTemplate({ id: 6, name: '월간 양식 (복사본)', builtin: false }), { status: 201 }),
    );
    const put = captureRequests('put', '/proactive/templates/5', () => HttpResponse.json({ updatedAt: '2026-12-25T00:00:00' }));
    const view = await openCustom(5, '월간 양식', {}, { handlers: [post.handler, put.handler] });
    await view.user.click(await screen.findByRole('button', { name: '복제' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    await view.user.click(screen.getByRole('button', { name: '편집' }));
    await screen.findByPlaceholderText('리포트 양식 이름');

    expectLocked(false);
    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toBeEnabled());
    expect(screen.getByRole('button', { name: '저장' })).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByText('저장 중...')).not.toBeInTheDocument();
    const location = view.location();
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    // 저장이 먼저 끝나 읽기 모드로 돌아온 뒤 복제가 끝난다
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();

    post.release();
    await findToast('"월간 양식 (복사본)" 리포트 양식이 복제되었습니다.');
    expect(view.location()).toBe(location);
  });
});

describe('빌더의 빈 Label — 오류 표시와 초점 (WD-1992)', () => {
  const ERROR = '이름(label)을 입력하세요.';
  const labelInput = () => screen.getByLabelText('Label', { exact: true });
  /** n번째 섹션 행이 선택되고 Label 칸이 invalid 상태로 초점을 받았는지 */
  async function expectAtLabelOfRow(n: number) {
    await waitFor(() => expect(labelInput()).toHaveFocus());
    expect(rows().map((r) => r.getAttribute('aria-pressed'))).toEqual(rows().map((_, i) => String(i === n)));
    expect(labelInput()).toHaveAttribute('aria-invalid', 'true');
  }

  /** 새 양식 화면에서 이름을 채우고 Text 섹션을 count 개 더한다 — 마지막 섹션이 선택된 채다 */
  async function newWithSections(count: number) {
    const post = captureRequests('post', '/proactive/templates', () => HttpResponse.json(createTemplate({ id: 110, builtin: false })));
    const view = renderTemplate('/ai-insights/templates/new', { handlers: [post.handler] });
    await screen.findByRole('heading', { name: '새 리포트 양식' });
    await fill(view.user, nameInput(), '빈 라벨');
    for (let i = 0; i < count; i++) {
      await view.user.click(screen.getByRole('button', { name: '섹션 추가' }));
      await view.user.click(await screen.findByRole('menuitem', { name: 'Text' }));
    }
    const create = () => view.user.click(screen.getByRole('button', { name: '만들기' }));
    return { ...view, post, create };
  }

  it('Label 을 비우면(공백만 포함) 저장 전에도 칸 아래에 오류가 보이고, 채우면 사라진다', async () => {
    const { user } = await newWithSections(1);
    const expectValid = () => {
      expect(screen.queryByText(ERROR)).not.toBeInTheDocument();
      expect(labelInput()).not.toHaveAttribute('aria-invalid', 'true');
      expect(labelInput()).not.toHaveAttribute('aria-describedby');
    };
    expectValid();

    for (const blank of ['', '   ']) {
      await user.clear(labelInput());
      if (blank) await user.type(labelInput(), blank);
      expect(labelInput()).toHaveAttribute('aria-invalid', 'true');
      expect(labelInput()).toHaveAccessibleDescription(ERROR);

      await user.type(labelInput(), '요약');
      expectValid();
    }
  });

  it('다른 섹션을 고른 채 만들기를 누르면 막고, 빈 섹션을 골라 Label 칸에 초점을 준다 — 여럿이면 트리 순서대로', async () => {
    const { user, post, create } = await newWithSections(2);
    for (const row of [rows()[0], rows()[1]]) {
      await user.click(row);
      await user.clear(labelInput());
    }

    await create();
    await findToast('섹션 "text_1" (1번째 섹션)의 이름(label)이 비어 있습니다.');
    await expectAtLabelOfRow(0);

    // 고치고 다시 누르면 다음 빈 섹션으로 간다
    await user.type(labelInput(), '첫째');
    await create();
    await expectAtLabelOfRow(1);
    await expectNoRequest(post.calls);
  });

  it('이미 고른 섹션이 빈 섹션이면 선택은 그대로 두고 Label 칸에 초점만 준다', async () => {
    const { user, post, create } = await newWithSections(1);
    await user.clear(labelInput());

    await create();

    await expectAtLabelOfRow(0);
    await expectNoRequest(post.calls);
  });

  it('label 이 아예 없는 섹션으로 가도 앞서 고른 섹션의 이름이 칸에 남지 않는다', async () => {
    const { user } = await openEditor(112, 'label 없는 양식', {
      sections: [createTemplateSection({ key: 'a', label: '요약' }), { key: 'b', type: 'text' } as never],
    });
    await user.click(rows()[0]);
    expect(labelInput()).toHaveValue('요약');

    await user.click(screen.getByRole('button', { name: '저장' }));

    await expectAtLabelOfRow(1);
    expect(labelInput()).toHaveValue('');
  });

  it('key 가 같은 두 섹션 중 뒤의 것만 비면 뒤의 행이 선택된다', async () => {
    const put = captureRequests('put', '/proactive/templates/111', () => HttpResponse.json({ updatedAt: '2026-12-25T00:00:00' }));
    const { user } = await openEditor(
      111,
      '겹친 key 양식',
      {
        sections: [
          createTemplateSection({ key: 'dup', label: '앞 섹션' }),
          createTemplateSection({ key: 'dup', label: '' }),
        ],
      },
      { handlers: [put.handler] },
    );
    await user.click(rows()[0]);

    await user.click(screen.getByRole('button', { name: '저장' }));

    await expectAtLabelOfRow(1);
    await expectNoRequest(put.calls);
  });
});

/** WD-1992 리뷰 후속 — JSON 에서 온 이상한 label, key 오류로 막힌 저장도 문제 칸으로 데려간다 */
describe('빌더의 숫자 label·Key 오류 — 문제 섹션으로 초점 (WD-1992 리뷰 후속)', () => {
  const FORMAT_ERROR = '영문 소문자, 숫자, 밑줄만 사용 가능';
  const DUPLICATE_ERROR = '다른 섹션과 겹치는 Key입니다.';
  const labelInput = () => screen.getByLabelText('Label', { exact: true });
  const keyInput = () => screen.getByLabelText('Key', { exact: true });
  const save = (user: UserEvent) => user.click(screen.getByRole('button', { name: '저장' }));
  const expectSelectedRow = (n: number) =>
    expect(rows().map((r) => r.getAttribute('aria-pressed'))).toEqual(rows().map((_, i) => String(i === n)));
  /** n번째 행이 선택되고 Key 칸이 초점·오류 문구를 받았는지 */
  async function expectAtKeyOfRow(n: number, error: string) {
    await waitFor(() => expect(keyInput()).toHaveFocus());
    expectSelectedRow(n);
    expect(keyInput()).toHaveAttribute('aria-invalid', 'true');
    expect(keyInput()).toHaveAccessibleDescription(error);
  }

  it.each([
    ['숫자', '5'],
    ['객체', '{"ko":"요약"}'],
  ])('JSON 탭에서 label 을 %s로 적고 빌더로 옮기면 빈 이름으로 보고, 저장하면 Label 칸으로 간다', async (_, label) => {
    const put = captureRequests('put', '/proactive/templates/120');
    const { user } = await openEditor(120, '숫자 라벨 양식', { sections: [] }, { handlers: [put.handler] });
    const editor = await openJsonTab(user);
    replaceJson(editor, `{"sections":[{"key":"a","type":"text","label":"요약"},{"key":"b","type":"text","label":${label}}]}`);

    await user.click(screen.getByRole('tab', { name: '빌더' }));

    // 이름이 빈 섹션처럼 종류 이름으로 불리고, 트리에 원래 값이 이름인 듯 보이지 않는다
    expect(await screen.findByRole('button', { name: 'Text' })).toBeInTheDocument();
    expect(within(rows()[1]).getByTestId('section-tree-label')).toBeEmptyDOMElement();

    await save(user);
    await findToast('섹션 "b" (2번째 섹션)의 이름(label)이 비어 있습니다.');
    await waitFor(() => expect(labelInput()).toHaveFocus());
    expectSelectedRow(1);
    expect(labelInput()).toHaveValue('');
    expect(labelInput()).toHaveAccessibleDescription('이름(label)을 입력하세요.');
    await expectNoRequest(put.calls);
  });

  it('읽기 화면 미리보기도 문자열이 아닌 label 로 무너지지 않는다', async () => {
    await openCustom(121, '객체 라벨 양식', {
      sections: [
        { key: 'a', type: 'text', label: { ko: '요약' } } as never,
        { key: 'g', type: 'group', label: { ko: '묶음' }, children: [createTemplateSection({ key: 'c', label: '하위 이름' })] } as never,
      ],
    });
    expect(await screen.findByText('하위 이름')).toBeInTheDocument();
  });

  it('겹친 key 로 저장이 막히면 토스트가 말한 뒤쪽 섹션의 Key 칸으로 가고, 고치면 두 섹션 모두 오류가 사라진다', async () => {
    const put = captureRequests('put', '/proactive/templates/122', () => HttpResponse.json({ updatedAt: '2026-12-25T00:00:00' }));
    const { user } = await openEditor(
      122,
      '겹친 key 양식',
      {
        sections: [
          createTemplateSection({ key: 'dup', label: '앞 섹션' }),
          createTemplateSection({ key: 'grp', type: 'group', label: '묶음', children: [createTemplateSection({ key: 'dup', label: '하위 섹션' })] }),
        ],
      },
      { handlers: [put.handler] },
    );
    // 겹친 두 섹션 어느 쪽을 골라도 저장 전부터 칸 아래에 보인다
    await user.click(rows()[0]);
    expect(keyInput()).toHaveAccessibleDescription(DUPLICATE_ERROR);
    // 접힌 그룹 안이어도 펴고 간다
    await user.click(screen.getByRole('button', { name: '묶음 접기' }));

    await save(user);
    await findToast('섹션 Key가 중복되었습니다: "dup" (묶음 하위)');
    await expectAtKeyOfRow(2, DUPLICATE_ERROR);
    await expectNoRequest(put.calls);

    await user.type(keyInput(), '_2');
    expect(keyInput()).not.toHaveAttribute('aria-invalid', 'true');
    expect(keyInput()).not.toHaveAttribute('aria-describedby');
    await user.click(rows()[0]);
    expect(screen.queryByText(DUPLICATE_ERROR)).not.toBeInTheDocument();
    await save(user);
    await waitFor(() => expect(put.calls).toHaveLength(1));
  });

  it.each([
    ['형식이 틀린', 'Bad Key', '섹션 Key "Bad Key"가 올바르지 않습니다'],
    ['빈', '', '섹션 Key가 없습니다 (2번째 섹션).'],
  ])('%s key 로 막히면 그 섹션의 Key 칸으로 간다', async (_, badKey, message) => {
    const put = captureRequests('put', '/proactive/templates/123');
    const { user } = await openEditor(
      123,
      '틀린 key 양식',
      { sections: [createTemplateSection({ key: 'a', label: '가' }), createTemplateSection({ key: badKey, label: '나' })] },
      { handlers: [put.handler] },
    );
    await user.click(rows()[0]);

    await save(user);

    await findToast(message);
    await expectAtKeyOfRow(1, FORMAT_ERROR);
    await expectNoRequest(put.calls);
  });

  it.each([
    ['없는', { type: 'text', label: '나' }],
    ['객체이고 지시도 숫자인', { key: { a: 1 }, type: 'text', label: '나', instruction: 5 }],
  ])('key 가 %s 섹션으로 가도 화면이 무너지거나 앞서 고른 섹션의 key 가 남지 않고 오류가 보인다', async (_, broken) => {
    const { user } = await openEditor(124, 'key 없는 양식', {
      sections: [createTemplateSection({ key: 'a', label: '가' }), broken as never],
    });
    await user.click(rows()[0]);

    await save(user);

    await expectAtKeyOfRow(1, FORMAT_ERROR);
    expect(keyInput()).toHaveValue('');
  });

  it('빈 이름과 겹친 key 가 함께 있으면 토스트가 말하는 빈 이름 칸으로 간다', async () => {
    const { user } = await openEditor(125, '둘 다 틀린 양식', {
      sections: [
        createTemplateSection({ key: 'dup', label: '가' }),
        createTemplateSection({ key: 'dup', label: '나' }),
        createTemplateSection({ key: 'c', label: '' }),
      ],
    });

    await save(user);

    await findToast('섹션 "c" (3번째 섹션)의 이름(label)이 비어 있습니다.');
    await waitFor(() => expect(labelInput()).toHaveFocus());
    expectSelectedRow(2);
  });

  it('JSON 탭에서 key 오류로 막히면 초점을 빌더로 옮기지 않는다', async () => {
    const { user } = await openEditor(126, 'JSON 탭 양식', { sections: [] });
    const editor = await openJsonTab(user);
    replaceJson(editor, '{"sections":[{"key":"a","type":"text","label":"가"},{"key":"a","type":"text","label":"나"}]}');

    await save(user);

    await findToast('섹션 Key가 중복되었습니다: "a"');
    expect(screen.getByRole('tab', { name: 'JSON' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: '저장' })).toHaveFocus();
  });
});

describe('JSON 탭에서 고친 뒤 왼쪽 섹션 구조 편집 (WD-2098)', () => {
  type Node = { key: string; children?: Node[] };

  const sectionsOf = (editor: HTMLElement) => (JSON.parse(docOf(editor)) as { sections: Node[] }).sections;
  const keysOf = (editor: HTMLElement) => sectionsOf(editor).map((s) => s.key);

  /** 왼쪽 「섹션 추가」 메뉴로 List 섹션을 더한다 — JSON 도구 모음에도 List 버튼이 있어 menuitem 으로 고른다 */
  async function addList(user: UserEvent) {
    await user.click(screen.getByRole('button', { name: '섹션 추가' }));
    await user.click(await screen.findByRole('menuitem', { name: /List/ }));
  }

  /** 저장된 섹션으로 편집기를 열고 JSON 탭에 json 을 친다 */
  async function typeJson(id: number, json: string, sections: ReportTemplate['sections'] = [], handlers: RequestHandler[] = []) {
    const view = await openEditor(id, 'JSON 반영 양식 ' + id, { sections }, { handlers });
    const editor = await openJsonTab(view.user);
    replaceJson(editor, json);
    return { ...view, editor };
  }

  const TWO = '{"sections":[{"key":"mine","type":"text","label":"내가 친 섹션"},{"key":"mine2","type":"table","label":"둘째"}]}';

  it('친 섹션 뒤에 새 섹션이 더해지고 저장에도 모두 들어간다', async () => {
    const put = captureRequests('put', '/proactive/templates/2101', () => HttpResponse.json({ updatedAt: '2026-12-26T00:00:00' }));
    const { user, editor } = await typeJson(2101, TWO, [], [put.handler]);

    await addList(user);

    await waitFor(() => expect(keysOf(editor)).toEqual(['mine', 'mine2', 'list_1']));
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { sections: Node[] }).sections.map((s) => s.key)).toEqual(['mine', 'mine2', 'list_1']);
  });

  it('친 JSON 에 list_1 이 있으면 새 key 는 list_2 다', async () => {
    const { user, editor } = await typeJson(2102, '{"sections":[{"key":"list_1","type":"list","label":"가"}]}');

    await addList(user);

    await waitFor(() => expect(keysOf(editor)).toEqual(['list_1', 'list_2']));
  });

  it('JSON 에서 앞에 끼운 뒤 왼쪽에서 지우면 그 행만 지워진다', async () => {
    const stored = [createTemplateSection({ key: 'a', label: '가' }), createTemplateSection({ key: 'b', label: '나' })];
    const x = createTemplateSection({ key: 'x', label: '끼운' });
    const { user, editor } = await typeJson(2103, JSON.stringify({ sections: [x, ...stored] }), stored);

    await user.click(screen.getByRole('button', { name: '가 섹션 삭제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(keysOf(editor)).toEqual(['x', 'b']));
  });

  it('JSON 에만 있는 그룹에 하위를 더한다', async () => {
    const { user, editor } = await typeJson(2104, '{"sections":[{"key":"g","type":"group","label":"그룹","children":[]}]}');

    await user.click(screen.getByRole('button', { name: '하위 섹션 추가' }));
    await user.click(await screen.findByRole('menuitem', { name: /Text/ }));

    await waitFor(() => expect(sectionsOf(editor)[0].children).toHaveLength(1));
  });

  it('글을 쳐도 서식을 다시 쓰지 않는다', async () => {
    const { editor } = await typeJson(2105, TWO);

    await waitFor(() => expect(rows()[0]).toHaveTextContent('내가 친 섹션'));
    expect(docOf(editor)).toBe(TWO);
  });

  it('JSON 탭에서 친 뒤 빌더로 가서 고친 것도 JSON 에 반영된다', async () => {
    const { user } = await typeJson(2106, TWO);

    await user.click(screen.getByRole('tab', { name: '빌더' }));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '양식 JSON 편집' })).not.toBeInTheDocument());
    await addList(user);
    const editor = await openJsonTab(user);

    expect(keysOf(editor)).toEqual(['mine', 'mine2', 'list_1']);
  });

  /** 막혔을 때 토스트 전문 — 까닭 뒤에 고치라는 안내가 붙는다 */
  const blocked = (reason: string) => `섹션 구조를 바꿀 수 없습니다. ${reason} JSON 을 먼저 고쳐 주세요.`;
  const BROKEN = '{"sections": [],}';

  it.each([
    ['문법 오류', BROKEN, getTemplateJsonParseError(BROKEN)!.message],
    [
      '겹친 key',
      '{"sections":[{"key":"d","type":"text","label":"하나"},{"key":"d","type":"text","label":"둘"}]}',
      // 마침표 없는 까닭에는 마침표를 붙여 다음 문장과 나눈다
      '섹션 Key가 중복되었습니다: "d".',
    ],
  ])('못 받는 JSON(%s)이면 왼쪽에서 더하지 않고 까닭을 알린다', async (_name, bad, reason) => {
    const { user, editor } = await typeJson(2110, bad);

    await addList(user);

    expect(await findToast(blocked(reason))).toBeInTheDocument();
    expect(docOf(editor)).toBe(bad);
  });

  it('못 받는 JSON 이면 삭제 확인 창을 열지 않는다', async () => {
    const stored = [createTemplateSection({ key: 'a', label: '가' })];
    const { user, editor } = await typeJson(2111, BROKEN, stored);

    await user.click(screen.getByRole('button', { name: '가 섹션 삭제' }));

    expect(await findToast(blocked(getTemplateJsonParseError(BROKEN)!.message))).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('section-delete-announce')).toBeEmptyDOMElement();
    expect(rows()[0]).toHaveAttribute('aria-pressed', 'false');
    expect(docOf(editor)).toBe(BROKEN);
  });

  it('막힌 뒤 JSON 을 고치면 다시 더해진다', async () => {
    const { user, editor } = await typeJson(2112, BROKEN);
    await addList(user);
    expect(docOf(editor)).toBe(BROKEN);

    replaceJson(editor, TWO);
    await addList(user);

    await waitFor(() => expect(keysOf(editor)).toEqual(['mine', 'mine2', 'list_1']));
  });

  it('저장된 양식의 key 가 겹쳐도 JSON 을 고치지 않았으면 왼쪽에서 지운다', async () => {
    const stored = [createTemplateSection({ key: 'd', label: '하나' }), createTemplateSection({ key: 'd', label: '둘' })];
    const { user } = await openEditor(2113, '겹친 key 양식', { sections: stored });
    const editor = await openJsonTab(user);

    await user.click(screen.getByRole('button', { name: '둘 섹션 삭제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(keysOf(editor)).toEqual(['d']));
    expect(screen.queryByText(/섹션 구조를 바꿀 수 없습니다/)).not.toBeInTheDocument();
  });
});

describe('JSON 편집기 글과 왼쪽 트리 맞추기 (WD-2098)', () => {
  const A = '{"sections":[{"key":"a","type":"text","label":"처음 글"}]}';
  const B = '{"sections":[{"key":"b","type":"text","label":"중간 글"}]}';

  async function typeA(id: number) {
    const view = await openEditor(id, 'JSON 맞추기 양식 ' + id, { sections: [] });
    const editor = await openJsonTab(view.user);
    replaceJson(editor, A);
    await waitFor(() => expect(rows()[0]).toHaveTextContent('처음 글'));
    return editor;
  }

  it('다시 그리기 전에 B 를 거쳐 A 로 돌아와도 편집기와 트리는 A 다', async () => {
    const editor = await typeA(2107);
    const cm = EditorView.findFromDOM(editor)!;

    act(() => {
      cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: B } });
      cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: A } });
    });

    expect(docOf(editor)).toBe(A);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent('처음 글');
  });

  it.each([
    ['문법 오류', '{"sections":[{"key":"a",'],
    ['중복 key', '{"sections":[{"key":"d","type":"text","label":"하나"},{"key":"d","type":"text","label":"둘"}]}'],
  ])('못 받는 글(%s)을 치면 트리는 그대로이고 친 글도 남는다', async (_name, bad) => {
    const editor = await typeA(2108);

    replaceJson(editor, bad);

    expect(docOf(editor)).toBe(bad);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent('처음 글');
  });
});

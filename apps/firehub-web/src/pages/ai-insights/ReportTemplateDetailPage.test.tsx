/**
 * ReportTemplateDetailPage — 사용자 노출 문구와 단건 조회 실패 분기 (WD-1498)
 *
 * 화면 문구는 「리포트 양식」으로 통일하고, 단건 조회 404 는 「불러오기 실패」가 아니라 없는 양식 안내로 보낸다.
 * 500 같은 그 밖의 실패만 「정보를 불러오는 데 실패」 안내를 쓴다.
 */
import { EditorView } from '@codemirror/view';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { useEffect } from 'react';
import { Route, Routes, useNavigationType } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { authHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';
import { pressTabThenReturnFocus } from '@/test/tabPress';

import { createTemplates } from '../../../e2e/factories/ai-insight.factory';
import ReportTemplateDetailPage from './ReportTemplateDetailPage';

const API = '/api/v1';

/** 목록 주소에 그리는 자리표시 화면의 문구 — 「목록으로 이동했다」를 화면에서 기다려 확인하려고 둔다(WD-1663) */
const LIST_SCREEN = '양식 목록 화면';

/** 상세 화면을 주어진 주소로 띄운다 — 단건 조회 응답만 시험마다 바꾼다. 목록 주소에는 자리표시 화면을 올린다 */
function renderDetail(path: string, single?: () => Response) {
  return renderScreen(
    <Routes>
      <Route path="/ai-insights/templates/:id" element={<ReportTemplateDetailPage />} />
      <Route path="/ai-insights/templates" element={<p>{LIST_SCREEN}</p>} />
    </Routes>,
    {
    path,
    handlers: [
      ...authHandlers({ permissions: ['proactive:read', 'proactive:write'] }),
      http.get(`${API}/proactive/templates`, () => HttpResponse.json(createTemplates())),
      http.get(`${API}/proactive/jobs`, () => HttpResponse.json([])),
      ...(single ? [http.get(`${API}/proactive/templates/7`, single)] : []),
    ],
  },
  );
}

describe('ReportTemplateDetailPage 문구·조회 실패 분기 (WD-1498)', () => {
  it('단건 조회가 404 면 없는 양식 안내 토스트를 띄우고 목록으로 이동한다', async () => {
    const view = renderDetail('/ai-insights/templates/7', () => HttpResponse.json({ message: 'not found' }, { status: 404 }));
    expect(await screen.findByText('리포트 양식을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).toBeInTheDocument();
    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 새 화면(목록 자리표시)을 먼저 기다린 뒤 부재를 본다 (WD-1663)
    expect(await screen.findByText(LIST_SCREEN)).toBeInTheDocument();
    expect(screen.queryByText(/불러오는 데 실패/)).not.toBeInTheDocument();
  });

  it('단건 조회가 500 이면 「리포트 양식 정보를 불러오는 데 실패했습니다.」 를 띄운다', async () => {
    const view = renderDetail('/ai-insights/templates/7', () => HttpResponse.json({ message: 'boom' }, { status: 500 }));
    expect(await screen.findByText('리포트 양식 정보를 불러오는 데 실패했습니다.')).toBeInTheDocument();
    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 새 화면(목록 자리표시)을 먼저 기다린 뒤 부재를 본다 (WD-1663)
    expect(await screen.findByText(LIST_SCREEN)).toBeInTheDocument();
    expect(screen.queryByText(/찾을 수 없습니다/)).not.toBeInTheDocument();
  });

  it('새 양식 화면은 제목 「새 리포트 양식」 이고 입력 안내에 「템플릿」 이 없다', async () => {
    renderDetail('/ai-insights/templates/new');
    expect(await screen.findByRole('heading', { name: '새 리포트 양식' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('리포트 양식 이름')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('리포트 양식 설명을 입력하세요')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/템플릿/)).not.toBeInTheDocument();
  });
});

/**
 * 편집 중 다른 곳에서 양식이 지워진 경우 (WD-1500)
 *
 * 저장·재조회·삭제가 404 를 받으면 일반 실패 안내 대신 「찾을 수 없습니다」로 알리고, 편집 중이던 내용은
 * 떠나기 확인 없이 사라지지 않게 한다. 「취소」로 남으면 배너가 상태를 알리고 「저장」은 꺼진다.
 */
/** 라우터의 마지막 이동 방식(POP·PUSH·REPLACE)을 시험에 알린다 — replace 로 갔는지 push 로 갔는지 가린다 */
function NavTypeProbe({ onChange }: { onChange: (type: string) => void }) {
  const type = useNavigationType();
  useEffect(() => {
    onChange(type);
  }, [type, onChange]);
  return null;
}

describe('ReportTemplateDetailPage 편집 중 지워진 양식 (WD-1500)', () => {
  const NOT_FOUND = '리포트 양식을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.';
  const custom = () => createTemplates()[1];

  /** 단건 조회 응답을 시험 중에 바꿀 수 있게 mode 를 들고 있는 화면 — 편집 가능한 커스텀 양식(id 2). template 으로 양식 내용을 바꾼다 */
  function renderEditable(extra: ReturnType<typeof http.put>[] = [], template = custom()) {
    const state = { single: 'ok' as 'ok' | '404' | '500', singleGets: 0, navType: 'POP' };
    const view = renderScreen(
      <>
        <NavTypeProbe onChange={(t) => { state.navType = t; }} />
        <Routes>
          <Route path="/ai-insights/templates/:id" element={<ReportTemplateDetailPage />} />
          <Route path="/ai-insights/templates" element={<p>{LIST_SCREEN}</p>} />
        </Routes>
      </>,
      {
      path: '/ai-insights/templates/2',
      handlers: [
        ...authHandlers({ permissions: ['proactive:read', 'proactive:write'] }),
        http.get(`${API}/proactive/templates`, () => HttpResponse.json(createTemplates())),
        http.get(`${API}/proactive/jobs`, () => HttpResponse.json([])),
        http.get(`${API}/proactive/templates/2`, () => {
          state.singleGets += 1;
          if (state.single === '404') return HttpResponse.json({ message: 'not found' }, { status: 404 });
          if (state.single === '500') return HttpResponse.json({ message: 'boom' }, { status: 500 });
          return HttpResponse.json(template);
        }),
        ...extra,
      ],
    },
    );
    return { ...view, state };
  }

  /** 단건 GET 횟수가 100ms 동안 변하지 않을 때까지 기다린다 — 고정 대기 없이 재조회가 가라앉은 뒤를 본다 */
  async function waitForStableGets(state: { singleGets: number }) {
    let last = -1;
    // 상한을 둔다 — 요청이 끝없이 오면 시험이 멈추지 않고 이어지는 단언이 실패로 알린다
    for (let i = 0; i < 50 && last !== state.singleGets; i += 1) {
      last = state.singleGets;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /** 편집을 열어 이름을 고친다 — 미저장 변경(dirty)을 만든다 */
  async function startEditing(user: ReturnType<typeof renderEditable>['user']) {
    await user.click(await screen.findByRole('button', { name: '편집' }));
    const name = await screen.findByPlaceholderText('리포트 양식 이름');
    await user.clear(name);
    await user.type(name, '고치는 중인 이름');
    return name;
  }

  it('저장이 404 면 「찾을 수 없습니다」 토스트와 떠나기 확인 창이 뜨고, 취소하면 배너·꺼진 저장·입력값이 남는다', async () => {
    const view = renderEditable([http.put(`${API}/proactive/templates/2`, () => HttpResponse.json({ message: 'nf' }, { status: 404 }))]);
    const name = await startEditing(view.user);
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument();
    expect(screen.queryByText('리포트 양식 수정에 실패했습니다.')).not.toBeInTheDocument();
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('저장하지 않은 변경사항')).toBeInTheDocument();

    await view.user.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(view.location()).toBe('/ai-insights/templates/2');
    expect(await screen.findByText(/삭제되었거나 볼 수 없게 되었습니다/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    expect(name).toHaveValue('고치는 중인 이름');
  });

  it('저장 404 의 확인 창에서 이탈하면 양식 목록으로 간다', async () => {
    const view = renderEditable([http.put(`${API}/proactive/templates/2`, () => HttpResponse.json({ message: 'nf' }, { status: 404 }))]);
    await startEditing(view.user);
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    const dialog = await screen.findByRole('alertdialog');
    await view.user.click(within(dialog).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
  });

  it('배너의 「목록으로」는 편집 중이면 같은 확인 창을 거친다', async () => {
    const view = renderEditable([http.put(`${API}/proactive/templates/2`, () => HttpResponse.json({ message: 'nf' }, { status: 404 }))]);
    await startEditing(view.user);
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
    await screen.findByText(/삭제되었거나 볼 수 없게 되었습니다/);
    // 머리의 뒤로가기(aria-label)도 같은 이름이다 — 배너의 버튼은 화면 순서상 마지막이다
    const listButtons = screen.getAllByRole('button', { name: '목록으로' });
    await view.user.click(listButtons[listButtons.length - 1]);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(view.location()).toBe('/ai-insights/templates/2');
  });

  it('편집 중 재조회가 404 면 확인 없이 목록으로 가지 않는다 — 확인 창을 띄우고 취소하면 배너가 남는다', async () => {
    const view = renderEditable();
    const name = await startEditing(view.user);
    view.state.single = '404';
    await view.queryClient.invalidateQueries({ queryKey: ['proactive'] });

    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument();
    const dialog = await screen.findByRole('alertdialog');
    expect(view.location()).toBe('/ai-insights/templates/2');
    await view.user.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(await screen.findByText(/삭제되었거나 볼 수 없게 되었습니다/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    expect(name).toHaveValue('고치는 중인 이름');
  });

  it('편집 중이 아니면 재조회 404 는 확인 창 없이 목록으로 간다', async () => {
    const view = renderEditable();
    await screen.findByRole('button', { name: '편집' });
    view.state.single = '404';
    await view.queryClient.invalidateQueries({ queryKey: ['proactive'] });
    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 새 화면(목록 자리표시)을 먼저 기다린 뒤 부재를 본다 (WD-1663)
    expect(await screen.findByText(LIST_SCREEN)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('깨끗한 폼에서 재조회 404 는 push 가 아니라 replace 로 목록에 간다(WD-661)', async () => {
    const view = renderEditable();
    await screen.findByRole('button', { name: '편집' });
    // replace 여야 뒤로 가기가 지워진 상세로 돌아오지 않는다 — push 면 PUSH 로 읽힌다
    view.state.single = '404';
    await view.queryClient.invalidateQueries({ queryKey: ['proactive'] });
    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
    // location() 은 navigate 직후 바로 바뀌고 navType 은 렌더 뒤 effect 로 적혀 늦다(WD-1659) — 기다려 읽는다
    await waitFor(() => expect(view.state.navType).toBe('REPLACE'));
  });

  it('깨끗한 폼에서 재조회 500 도 replace 로 목록에 간다(WD-661)', async () => {
    const view = renderEditable();
    await screen.findByRole('button', { name: '편집' });
    view.state.single = '500';
    await view.queryClient.invalidateQueries({ queryKey: ['proactive'] });
    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
    // location() 은 navigate 직후 바로 바뀌고 navType 은 렌더 뒤 effect 로 적혀 늦다(WD-1659) — 기다려 읽는다
    await waitFor(() => expect(view.state.navType).toBe('REPLACE'));
  });

  it('저장 404 뒤 상세 단건을 다시 받지 않는다 — 확인 창은 한 번만 뜬다', async () => {
    const view = renderEditable([http.put(`${API}/proactive/templates/2`, () => HttpResponse.json({ message: 'nf' }, { status: 404 }))]);
    await startEditing(view.user);
    const before = view.state.singleGets;
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    const dialog = await screen.findByRole('alertdialog');
    // 목록 재조회가 끝난 뒤에도 단건 GET 이 늘지 않아야 한다(접두 일치로 단건까지 무효화하지 않음)
    await waitForStableGets(view.state);
    expect(view.state.singleGets).toBe(before);
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    expect(dialog).toBeInTheDocument();
  });

  it('삭제 404 뒤에도 상세 단건을 다시 받지 않는다', async () => {
    const view = renderEditable([http.delete(`${API}/proactive/templates/2`, () => HttpResponse.json({ message: 'nf' }, { status: 404 }))]);
    await screen.findByRole('button', { name: '삭제' });
    const before = view.state.singleGets;
    await view.user.click(screen.getByRole('button', { name: '삭제' }));
    await view.user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
    await waitForStableGets(view.state);
    expect(view.state.singleGets).toBe(before);
  });

  it('저장 404 → 확인 창 취소 → 편집 취소 뒤 읽기 화면의 「편집」 버튼이 꺼져 있고, 섹션이 없어도 「편집」을 누르라고 하지 않는다 (WD-1949)', async () => {
    const view = renderEditable(
      [http.put(`${API}/proactive/templates/2`, () => HttpResponse.json({ message: 'nf' }, { status: 404 }))],
      { ...custom(), sections: [] },
    );
    await startEditing(view.user);
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
    await screen.findByText(/삭제되었거나 볼 수 없게 되었습니다/);
    // 고친 내용이 있어 편집 취소도 떠나기 확인을 거친다 — 「이탈」로 읽기 화면에 돌아간다
    await view.user.click(screen.getByRole('button', { name: '취소' }));
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
    const edit = await screen.findByRole('button', { name: '편집' });
    expect(edit).toBeDisabled();
    expect(screen.getByText('섹션이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText(/추가해보세요/)).not.toBeInTheDocument();
  });

  it('편집 중 재조회가 500 이면 확인 창 → 취소 뒤 「다시 불러오기」 배너가 보이고, 성공하면 사라진다. 재시도가 또 실패해도 다시 묻지 않는다', async () => {
    const view = renderEditable();
    await startEditing(view.user);
    view.state.single = '500';
    await view.queryClient.invalidateQueries({ queryKey: ['proactive'] });

    const dialog = await screen.findByRole('alertdialog');
    await view.user.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(await screen.findByText(/최신 리포트 양식을 불러오지 못했습니다/)).toBeInTheDocument();
    expect(view.location()).toBe('/ai-insights/templates/2');

    // 같은 실패 구간의 재시도 실패 — 확인 창이 다시 뜨지 않는다
    await view.user.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(await screen.findByText('리포트 양식을 다시 불러오지 못했습니다. 잠시 후 다시 시도하세요.')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    // 서버가 돌아오면 배너가 사라진다. 이때 저장은 켜 둔다(편집 충돌 검사가 지킨다)
    view.state.single = 'ok';
    await view.user.click(screen.getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.queryByText(/최신 리포트 양식을 불러오지 못했습니다/)).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '저장' })).toBeEnabled();
  });

  it('저장 404 에서 취소로 남은 뒤 단건 재조회가 404 여도 토스트·확인 창을 다시 띄우지 않는다 (WD-1500 리뷰 후속)', async () => {
    const view = renderEditable([http.put(`${API}/proactive/templates/2`, () => HttpResponse.json({ message: 'nf' }, { status: 404 }))]);
    await startEditing(view.user);
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
    await screen.findByText(/삭제되었거나 볼 수 없게 되었습니다/);

    // 창 포커스·재연결·다른 변이의 접두 무효화로 단건이 다시 받아져 404 가 오는 경우
    view.state.single = '404';
    await view.queryClient.invalidateQueries({ queryKey: ['proactive'] });
    await waitForStableGets(view.state);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getAllByText(NOT_FOUND)).toHaveLength(1);
  });

  it('저장 404 → 취소 → 편집 취소 뒤에도 배너가 남고, 이어진 단건 재조회 404 는 토스트·확인 창을 다시 띄우지 않는다 (WD-1500 반려)', async () => {
    const view = renderEditable([http.put(`${API}/proactive/templates/2`, () => HttpResponse.json({ message: 'nf' }, { status: 404 }))]);
    await startEditing(view.user);
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
    await screen.findByText(/삭제되었거나 볼 수 없게 되었습니다/);

    // 「편집 취소」→「이탈」로 폼이 깨끗해진다 — 알림 표시가 지워지면 안 된다
    await view.user.click(screen.getByRole('button', { name: '취소' }));
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
    expect(await screen.findByText(/삭제되었거나 볼 수 없게 되었습니다/)).toBeInTheDocument();

    view.state.single = '404';
    await view.queryClient.invalidateQueries({ queryKey: ['proactive'] });
    await waitForStableGets(view.state);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getAllByText(NOT_FOUND)).toHaveLength(1);
  });

  it('배너의 「다시 불러오기」가 404 를 받으면 「잠시 후 다시 시도」 대신 없는 양식 안내를 띄운다 (WD-1500 리뷰 후속)', async () => {
    const view = renderEditable();
    await startEditing(view.user);
    view.state.single = '500';
    await view.queryClient.invalidateQueries({ queryKey: ['proactive'] });
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));

    view.state.single = '404';
    await view.user.click(await screen.findByRole('button', { name: '다시 불러오기' }));
    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument();
    expect(screen.queryByText('리포트 양식을 다시 불러오지 못했습니다. 잠시 후 다시 시도하세요.')).not.toBeInTheDocument();
  });

  it('깨끗한 폼에서 재조회가 실패해 목록으로 replace 이동할 때 삭제·실패 배너가 한 번도 그려지지 않는다 (WD-1500 리뷰 후속)', async () => {
    const view = renderEditable();
    await screen.findByRole('button', { name: '편집' });
    let sawBanner = false;
    const observer = new MutationObserver(() => {
      if (/삭제되었거나 볼 수 없게|최신 리포트 양식을 불러오지 못/.test(document.body.textContent ?? '')) sawBanner = true;
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    view.state.single = '404';
    await view.queryClient.invalidateQueries({ queryKey: ['proactive'] });
    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
    observer.disconnect();
    expect(sawBanner).toBe(false);
  });

  it('삭제가 404 면 「찾을 수 없습니다」 토스트 후 목록으로 가고 삭제 실패 안내는 뜨지 않는다', async () => {
    const view = renderEditable([http.delete(`${API}/proactive/templates/2`, () => HttpResponse.json({ message: 'nf' }, { status: 404 }))]);
    await view.user.click(await screen.findByRole('button', { name: '삭제' }));
    const dialog = await screen.findByRole('dialog');
    await view.user.click(within(dialog).getByRole('button', { name: '삭제' }));

    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument();
    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 새 화면(목록 자리표시)을 먼저 기다린 뒤 부재를 본다 (WD-1663)
    expect(await screen.findByText(LIST_SCREEN)).toBeInTheDocument();
    expect(screen.queryByText('리포트 양식 삭제에 실패했습니다.')).not.toBeInTheDocument();
  });
});

describe('ReportTemplateDetailPage JSON 구문 오류 (WD-1540)', () => {
  const malformedJson = '{\n  "sections": [],\n}';
  const errorMessage = 'JSON 형식이 올바르지 않습니다. 3번째 줄의 쉼표, 큰따옴표, 괄호를 확인하세요.';

  /** MSW로 편집할 양식을 제공하고 실제 CodeMirror 입력 요소를 연다. */
  async function openJsonEditor() {
    const template = createTemplates()[1];
    const view = renderDetail('/ai-insights/templates/7', () => HttpResponse.json({ ...template, id: 7 }));
    await view.user.click(await screen.findByRole('button', { name: '편집' }));
    await view.user.click(await screen.findByRole('tab', { name: 'JSON' }));
    const editor = await screen.findByRole('textbox', { name: '양식 JSON 편집' });
    return { editor, user: view.user };
  }

  /** 입력 이벤트의 브라우저 구현 대신 CodeMirror의 문서 변경으로 화면의 검증을 실행한다. */
  function replaceJson(editor: HTMLElement, value: string) {
    const editorView = EditorView.findFromDOM(editor);
    if (!editorView) throw new Error('CodeMirror 편집기를 찾지 못했습니다.');
    act(() => {
      editorView.dispatch({ changes: { from: 0, to: editorView.state.doc.length, insert: value } });
    });
  }

  it('잘못된 JSON은 편집기 바로 아래의 접근성 오류로 표시되고, 다시 편집하면 줄 번호가 갱신된다', async () => {
    const { editor } = await openJsonEditor();
    replaceJson(editor, malformedJson);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(errorMessage);
    expect(alert).toHaveAttribute('id', 'template-json-error-message');
    expect(editor.closest('.cm-editor')?.parentElement?.nextElementSibling).toBe(alert);
    expect(editor).toHaveAttribute('aria-describedby', alert.id);

    replaceJson(editor, `\n${malformedJson}`);
    expect(alert).toHaveTextContent('4번째 줄의 쉼표, 큰따옴표, 괄호를 확인하세요.');
  });

  it('JSON을 고치면 오류와 편집기의 설명 연결이 사라진다', async () => {
    const { editor } = await openJsonEditor();
    replaceJson(editor, malformedJson);
    expect(screen.getByRole('alert')).toBeInTheDocument();

    replaceJson(editor, '{"sections": []}');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(editor).not.toHaveAttribute('aria-describedby');
  });

  it('잘못된 JSON으로 저장하거나 빌더를 열면 편집 화면에 남고 같은 오류가 토스트에 표시된다', async () => {
    const { editor, user } = await openJsonEditor();
    replaceJson(editor, malformedJson);
    const alert = screen.getByRole('alert');

    await user.click(screen.getByRole('button', { name: '저장' }));
    const saveToast = await waitFor(() => {
      const toast = document.querySelector('[data-sonner-toast]');
      expect(toast?.textContent).toBe(alert.textContent);
      return toast;
    });
    expect(editor).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '빌더' }));
    await waitFor(() => {
      const toasts = Array.from(document.querySelectorAll('[data-sonner-toast]'));
      const tabToasts = toasts.filter((toast) => toast !== saveToast);
      expect(tabToasts).toHaveLength(1);
      expect(tabToasts[0].textContent).toBe(alert.textContent);
    });
    expect(screen.getByRole('tab', { name: 'JSON', selected: true })).toBeInTheDocument();
    expect(alert).toBeInTheDocument();
  });
});

describe('ReportTemplateDetailPage 탭 초점 가드 (WD-1902)', () => {
  /** 새 양식 편집 화면을 띄우고 빌더·JSON 탭과 탭 목록 밖의 입력 칸을 돌려준다 */
  async function openTabs() {
    renderDetail('/ai-insights/templates/new');
    const builder = await screen.findByRole('tab', { name: '빌더' });
    const json = screen.getByRole('tab', { name: 'JSON' });
    return { builder, json, outside: screen.getByPlaceholderText('리포트 양식 이름') };
  }

  it('토스트가 되돌린 초점이 누른 탭을 되돌리지 않는다 (WD-1902)', async () => {
    const { builder, json, outside } = await openTabs();
    pressTabThenReturnFocus(outside, json, builder);
    expect(json).toHaveAttribute('aria-selected', 'true');
    expect(json).toHaveFocus();
  });

  it('전환이 그려지기 전에 초점이 옛 탭으로 돌아와도 누른 탭으로 간다 (WD-1902)', async () => {
    const { builder, json, outside } = await openTabs();
    act(() => outside.focus());
    // 일부러 act 하나로 묶는다 — 탭 전환(startTransition)이 그려지기 전에 초점이 오는 경우다
    act(() => {
      fireEvent.mouseDown(json, { button: 0 });
      builder.focus();
    });
    expect(json).toHaveAttribute('aria-selected', 'true');
    expect(json).toHaveFocus();
  });
});

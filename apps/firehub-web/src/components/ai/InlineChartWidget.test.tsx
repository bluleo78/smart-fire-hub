/**
 * InlineChartWidget 단위 테스트 (이슈 #203)
 *
 * AI 채팅 인라인 차트의 헤더가 분석 제목(title)을 우선 표시하고,
 * title이 없으면 차트 유형명으로 폴백되는지 검증한다.
 *
 * 무겁고 외부 의존성이 많은 ChartRenderer는 vi.mock으로 대체하여
 * 헤더 라벨 렌더링 로직만 격리 테스트한다.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { renderScreen } from '@/test/renderScreen';

// 저장 알림 링크는 AI 를 비키는 함수만 쓴다(WD-1874) — 이 시험은 AIProvider 없이 띄운다
const revealPage = vi.hoisted(() => vi.fn());
vi.mock('./AIProvider', () => ({ useAI: () => ({ revealPage }) }));

// ChartRenderer는 nivo/recharts/Maplibre 등 무거운 의존성을 가지므로 단위 테스트에서는 모킹.
// 값 표까지 보는 시험(WD-1972)만 renderer.real 을 켜 실제 ChartRenderer 를 띄운다.
const renderer = vi.hoisted(() => ({ real: false }));
vi.mock('../analytics/ChartRenderer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../analytics/ChartRenderer')>();
  return {
    ChartRenderer: (props: React.ComponentProps<typeof actual.ChartRenderer>) =>
      renderer.real ? <actual.ChartRenderer {...props} /> : <div data-testid="chart-renderer-mock" />,
  };
});

// react-syntax-highlighter는 ESM 동적 임포트 비용이 크므로 모킹.
vi.mock('react-syntax-highlighter/dist/esm/prism-light', () => ({
  default: Object.assign(({ children }: { children: React.ReactNode }) => <pre>{children}</pre>, {
    registerLanguage: vi.fn(),
  }),
}));
vi.mock('react-syntax-highlighter/dist/esm/languages/prism/sql', () => ({ default: {} }));
vi.mock('react-syntax-highlighter/dist/esm/styles/prism', () => ({ oneDark: {} }));

import { InlineChartWidget } from './InlineChartWidget';

const baseProps = {
  sql: 'SELECT a, b FROM data."t"',
  chartType: 'PIE' as const,
  config: { xAxis: 'a', yAxis: ['b'] },
  columns: ['a', 'b'],
  rows: [
    { a: 'x', b: 1 },
    { a: 'y', b: 2 },
    { a: 'z', b: 3 },
    { a: 'w', b: 4 },
    { a: 'v', b: 5 },
  ],
};

describe('InlineChartWidget 헤더 라벨', () => {
  it('title이 전달되면 헤더에 분석 제목을 표시하고 차트 유형·행수는 보조 라벨로 함께 노출한다', () => {
    renderScreen(<InlineChartWidget {...baseProps} title="출동 유형별 비율" />);

    // 메인 라벨: 사용자 의도가 드러나는 분석 제목
    expect(screen.getByTestId('inline-chart-title')).toHaveTextContent('출동 유형별 비율');
    // 보조 라벨: 차트 유형명(폴백 정보) + 행수
    expect(screen.getByTestId('inline-chart-sublabel')).toHaveTextContent('파이 차트 · 5건');
  });

  it('title이 없으면 헤더에 차트 유형명을 표시하고 보조 라벨은 행수만 표시한다 (회귀 폴백)', () => {
    renderScreen(<InlineChartWidget {...baseProps} />);

    expect(screen.getByTestId('inline-chart-title')).toHaveTextContent('파이 차트');
    expect(screen.getByTestId('inline-chart-sublabel')).toHaveTextContent('5건');
    // 보조 라벨에 차트 유형명이 중복되지 않는다 (title 없을 때는 행수만)
    expect(screen.getByTestId('inline-chart-sublabel').textContent).not.toContain('파이 차트');
  });

  it('title이 빈 문자열·공백이면 차트 유형명으로 폴백한다', () => {
    const { unmount } = renderScreen(<InlineChartWidget {...baseProps} title="" />);
    expect(screen.getByTestId('inline-chart-title')).toHaveTextContent('파이 차트');

    unmount();
    renderScreen(<InlineChartWidget {...baseProps} title="   " />);
    expect(screen.getByTestId('inline-chart-title')).toHaveTextContent('파이 차트');
  });

  it('상속 이름 차트 타입(toString·constructor)은 함수가 아니라 타입 키 그대로 헤더에 쓴다 (WD-831)', () => {
    const { unmount } = renderScreen(<InlineChartWidget {...baseProps} chartType={'toString' as unknown as 'PIE'} />);
    expect(screen.getByTestId('inline-chart-title')).toHaveTextContent('toString');

    unmount();
    renderScreen(<InlineChartWidget {...baseProps} chartType={'constructor' as unknown as 'PIE'} title="분석" />);
    expect(screen.getByTestId('inline-chart-sublabel')).toHaveTextContent('constructor · 5건');
    expect(screen.getByTestId('inline-chart-sublabel').textContent).not.toContain('function');
  });
});

/**
 * SQL 보기 다이얼로그 동작 검증 (#204)
 *
 * 인라인 펼침 영역을 모달로 교체했으므로:
 * - 'SQL 보기' 클릭 시 다이얼로그가 열리고 전체 SQL이 표시되어야 한다
 * - 다이얼로그 외부에는 SQL 코드 블록이 노출되지 않아야 한다 (인라인 펼침 제거)
 * - 복사 버튼이 존재해야 한다
 */
describe('InlineChartWidget SQL 다이얼로그 (#204)', () => {
  const longSql = `WITH base AS (\n  SELECT region, type, COUNT(*) AS cnt\n  FROM data."dispatches"\n  WHERE occurred_at >= '2025-01-01'\n  GROUP BY region, type\n)\nSELECT region, type, cnt FROM base ORDER BY cnt DESC`;

  it('초기 상태에서는 SQL 코드 블록이 표시되지 않는다 (인라인 펼침 제거)', () => {
    renderScreen(<InlineChartWidget {...baseProps} sql={longSql} />);
    // 모달이 닫힌 상태에서는 SQL 본문이 DOM에 없거나 보이지 않아야 한다
    expect(screen.queryByTestId('inline-chart-sql-dialog-content')).toBeNull();
    expect(screen.getByTestId('inline-chart-sql-toggle')).toHaveTextContent('SQL 보기');
  });

  it('SQL 보기 클릭 시 다이얼로그가 열리고 전체 SQL과 복사 버튼이 표시된다', async () => {
    const { user } = renderScreen(<InlineChartWidget {...baseProps} sql={longSql} />);

    await user.click(screen.getByTestId('inline-chart-sql-toggle'));

    const dialogContent = await screen.findByTestId('inline-chart-sql-dialog-content');
    // 전체 SQL이 모달 본문에 들어가 있는지 (CTE 키워드 포함 검증)
    expect(dialogContent.textContent).toContain('WITH base AS');
    expect(dialogContent.textContent).toContain('ORDER BY cnt DESC');

    // 복사 버튼 노출
    expect(screen.getByTestId('inline-chart-sql-copy')).toBeInTheDocument();
  });
});

describe('InlineChartWidget 컬럼 누락 시 저장 버튼 (WD-88)', () => {
  it('설정 컬럼이 결과에 없으면 「차트로 저장」을 숨겨 깨진 설정 저장을 막는다', () => {
    renderScreen(<InlineChartWidget {...baseProps} config={{ xAxis: 'region', yAxis: ['b'] }} />);
    expect(screen.queryByRole('button', { name: '차트로 저장' })).toBeNull();
  });

  it('모르는 차트 타입이면 그릴 수 없으므로 「차트로 저장」을 숨긴다 (WD-831)', () => {
    renderScreen(<InlineChartWidget {...baseProps} chartType={'SANKEY' as unknown as 'PIE'} />);
    expect(screen.queryByRole('button', { name: '차트로 저장' })).toBeNull();
  });

  it('columns 가 표시 라벨이어도 row 키로 컬럼이 있으면 「차트로 저장」을 보인다', () => {
    renderScreen(<InlineChartWidget {...baseProps} columns={['이름', '값']} />);
    expect(screen.getByRole('button', { name: '차트로 저장' })).toBeInTheDocument();
  });
});

describe('차트 저장 알림의 「Analytics에서 확인하기」 (WD-1874)', () => {
  const LINK = 'Analytics에서 확인하기';

  beforeEach(() => {
    revealPage.mockClear();
  });
  // 알림은 sonner 전역 저장소에 남으므로 다음 시험에 섞이지 않게 치운다
  afterEach(() => {
    toast.dismiss();
  });

  function DirtyPage() {
    const { dialog } = useUnsavedChangesGuard(true);
    return (
      <>
        <span>폼 화면</span>
        {dialog}
      </>
    );
  }

  /** 저장 뒤 위젯만 없앨 수 있는 채팅 자리. dirty 화면은 앱처럼 위젯보다 먼저 마운트한다 */
  function Host({ dirty }: { dirty: boolean }) {
    const [shown, setShown] = useState(true);
    return (
      <>
        <Routes>
          <Route path="/form" element={dirty ? <DirtyPage /> : <span>폼 화면</span>} />
          <Route path="*" element={<span>도착 화면</span>} />
        </Routes>
        <button type="button" onClick={() => setShown(false)}>
          위젯 제거
        </button>
        {shown && <InlineChartWidget {...baseProps} />}
      </>
    );
  }

  /** 차트를 저장해 알림을 띄운다 — 알림은 누를 때까지 남긴다 */
  async function saveChart(dirty = false) {
    const view = renderScreen(<Host dirty={dirty} />, {
      path: '/form',
      toastDuration: Infinity,
      handlers: [
        http.post('/api/v1/analytics/queries', () => HttpResponse.json({ id: 77 }, { status: 201 })),
        http.post('/api/v1/analytics/charts', () => HttpResponse.json({ id: 9 }, { status: 201 })),
      ],
    });
    await view.user.click(screen.getByRole('button', { name: '차트로 저장' }));
    await view.user.type(screen.getByRole('textbox', { name: /차트 이름/ }), '새 차트');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    const link = await screen.findByRole('link', { name: LINK });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    return { view, link };
  }

  /** 클릭한 뒤 앱이 기본 동작(문서 새로 불러오기·새 탭)을 막았는지 돌려준다. 확인 뒤에는 happy-dom 의 이동을 직접 막는다 */
  function clickAndReadPrevented(link: HTMLElement, init: MouseEventInit = {}) {
    let preventedByApp: boolean | undefined;
    const record = (e: Event) => {
      preventedByApp = e.defaultPrevented;
      e.preventDefault();
    };
    document.addEventListener('click', record);
    fireEvent.click(link, init);
    document.removeEventListener('click', record);
    return preventedByApp;
  }

  it('누르면 새로 불러오지 않고 /analytics/charts 로 이동한다', async () => {
    const { view, link } = await saveChart();

    expect(clickAndReadPrevented(link)).toBe(true);

    await waitFor(() => expect(view.location()).toBe('/analytics/charts'));
    expect(revealPage).toHaveBeenCalledExactlyOnceWith('/analytics/charts');
  });

  it('이미 그 화면이면 이력을 한 번 더 쌓지 않는다', async () => {
    const { view, link } = await saveChart();
    clickAndReadPrevented(link);
    await waitFor(() => expect(view.location()).toBe('/analytics/charts'));
    const entries = window.history.length;

    expect(clickAndReadPrevented(link)).toBe(true);

    expect(view.location()).toBe('/analytics/charts');
    expect(window.history.length).toBe(entries);
  });

  it('위젯이 사라진 뒤 눌러도 이동한다', async () => {
    const { view, link } = await saveChart();
    await view.user.click(screen.getByRole('button', { name: '위젯 제거' }));
    expect(screen.queryByTestId('inline-chart-title')).not.toBeInTheDocument();

    expect(clickAndReadPrevented(link)).toBe(true);

    await waitFor(() => expect(view.location()).toBe('/analytics/charts'));
    expect(revealPage).toHaveBeenCalledExactlyOnceWith('/analytics/charts');
  });

  it('저장하지 않은 편집이 있으면 확인 창이 뜨고 이동하지 않는다', async () => {
    const { view, link } = await saveChart(true);

    await view.user.click(link);

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(view.location()).toBe('/form');
    expect(revealPage).not.toHaveBeenCalled();
  });

  it('Ctrl 클릭은 브라우저에 맡긴다', async () => {
    const { view, link } = await saveChart();

    expect(clickAndReadPrevented(link, { ctrlKey: true })).toBe(false);

    expect(view.location()).toBe('/form');
    expect(revealPage).not.toHaveBeenCalled();
  });
});

describe('InlineChartWidget 큰 수 원문 (WD-1972)', () => {
  beforeEach(() => {
    renderer.real = true;
  });
  afterEach(() => {
    renderer.real = false;
    vi.restoreAllMocks();
  });

  const rows = [{ id: '9007199254740993', v: '9007199254740995' }];
  const columns = ['id', 'v'];

  it('글자로 온 큰 수를 숫자로 바꿔 그려도 차트 값 표는 원문을 보인다', async () => {
    renderScreen(
      <InlineChartWidget {...baseProps} chartType="BAR" config={{ xAxis: 'id', yAxis: ['v'] }} columns={columns} rows={rows} />,
    );

    expect(await screen.findByRole('cell', { name: '9007199254740993', hidden: true })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '9007199254740995', hidden: true })).toBeInTheDocument();
  });

  it('LINE 위젯의 값 표는 글자로 온 결과도 이른 날짜부터다 (WD-2032)', async () => {
    const dayRows = [
      { day: '2026-01-03', v: '30' },
      { day: '2026-01-05', v: '50' },
      { day: '2026-01-01', v: '10' },
      { day: '2026-01-02', v: '20' },
    ];
    renderScreen(
      <InlineChartWidget {...baseProps} chartType="LINE" config={{ xAxis: 'day', yAxis: ['v'] }} columns={['day', 'v']} rows={dayRows} />,
    );

    const table = await screen.findByRole('table', { hidden: true });
    const firstCells = within(table)
      .getAllByRole('row', { hidden: true })
      .slice(1)
      .map((row) => within(row).getAllByRole('cell', { hidden: true })[0].textContent);
    expect(firstCells).toEqual(['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-05']);
  });

  it('TABLE 은 글자를 그대로 보인다', async () => {
    // happy-dom 은 크기가 0 이라 가상 표가 행을 그리지 않는다 — 스크롤 상자 크기를 준다
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(400);
    renderScreen(
      <InlineChartWidget {...baseProps} chartType="TABLE" config={{ xAxis: '', yAxis: [] }} columns={['id']} rows={[{ id: '9007199254740993' }]} />,
    );

    expect(await screen.findByText('9007199254740993')).toBeInTheDocument();
  });
});

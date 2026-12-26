/**
 * 차트 종류·표시 vitest (WD-1437) — 차트 빌더 화면에서 차트 종류를 바꾸고 종류별 필드를 채워 저장하는 흐름.
 * E2E analytics-chart-types·chart-builder-heatmap·-candlestick·-boxplot·-scatter·chart-missing-columns·chart-malformed-config·
 * chart-truncated-notice·chart-legend-a11y·chart-a11y-figure·chart-bar-truncation·chart-waterfall-funnel-truncation·chart-table-toggle 의
 * 차트 빌더 쪽을 happy-dom + MSW 로 옮긴 것이다(대시보드 위젯 쪽은 src/components/analytics/ChartWidgetDisplay.test.tsx, 지도는 chartBuilderMap.test.tsx).
 * 지키는 것: 종류 전환 때 눌린 버튼·자동 추천 종류·종류별 필드(행/열/값·OHLC·박스 통계·산점도 숫자 X축)·저장 payload·저장 차단 문구·
 * 컬럼 누락·잘못 저장된 config·잘림 안내·범례 아이콘 이름·figure 이름과 값 표·막대/워터폴/퍼널 행 상한·표로 보기 전환.
 * 옮기지 않은 것(E2E 에 판정 태그로 남음): 첫·마지막 막대 hover 툴팁 라벨 n0·n99(@input — vitest 는 막대 path 의 name 속성으로 앞 100행이 그려졌는지만 본다),
 * 안내·그림이 카드 밖으로 넘치는지·라벨 세로 겹침·표 아래 빈칸·미리보기 높이(@layout), 키보드 표 토글(@input),
 * 범례 글자색·축 눈금·격자·툴팁 색의 CSS 계산값(chart-token-resolution, @layout — 스타일시트가 없는 happy-dom 은 계산 색을 줄 수 없다).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createChart,
  createQueryResult,
} from '../../../e2e/factories/analytics.factory';
import {
  API,
  captureRequests,
  chartBuilderHandlers,
  chartDetail,
  chooseOption,
  expectNoRequest,
  fill,
  findToast,
  mockChartSize,
  pickAndRun as pickAndRunShared,
  renderChartBuilder,
  toolbarSave,
  typeButton,
  type UserEvent,
} from './analyticsTest.test-helpers';
import ChartBuilderPage from './ChartBuilderPage';

let restoreSize: (() => void) | undefined;
beforeEach(() => {
  restoreSize = mockChartSize(800, 400);
});
afterEach(() => {
  restoreSize?.();
  restoreSize = undefined;
});

type QueryResult = ReturnType<typeof createQueryResult>;
type Row = Record<string, unknown>;

/** 차트 빌더를 앱 라우트 모양으로 그린다 — 공용 renderChartBuilder 에 이 화면을 끼운 것 */
function renderBuilder(path: string, handlers: RequestHandler[] = [], base: Parameters<typeof chartBuilderHandlers>[0] = {}) {
  return renderChartBuilder(ChartBuilderPage, path, handlers, base);
}
const result = (columns: string[], rows: Row[], extra: Partial<QueryResult> = {}): QueryResult =>
  createQueryResult({ columns, rows: rows as never, totalRows: rows.length, ...extra });

/** 쿼리를 고르고 실행해 요약이 보일 때까지 기다린다 — 요약 줄과 완료 토스트가 같은 글자를 내므로 여러 개여도 된다 */
const pickAndRun = (user: UserEvent, loaded: string | RegExp = /컬럼.*행 로드됨/) => pickAndRunShared(user, loaded, { all: true });

/** 새 차트 저장 — 툴바 「저장」 → 이름 입력 → (공유 켜기) → 「만들기」. 창과 이름 칸을 돌려준다 */
async function saveNew(user: UserEvent, name: string, opts: { share?: boolean } = {}) {
  await user.click(toolbarSave());
  const dialog = await screen.findByRole('dialog', { name: '새 차트' });
  await fill(user, within(dialog).getByRole('textbox', { name: '이름' }), name);
  if (opts.share) await user.click(within(dialog).getByRole('switch', { name: '공유 차트' }));
  await user.click(within(dialog).getByRole('button', { name: '만들기' }));
  return dialog;
}

/** 기존 차트 저장 — 툴바 「저장」 → 창의 「저장」 */
async function saveExisting(user: UserEvent) {
  await user.click(toolbarSave());
  const dialog = await screen.findByRole('dialog', { name: '차트 수정' });
  await user.click(within(dialog).getByRole('button', { name: '저장' }));
  return dialog;
}

/** 토스트 영역에 문구가 뜰 때까지 기다린다 — 같은 문구가 미리보기에도 있을 수 있어 토스트 안으로 한정한다 */
async function findToastText(text: string) {
  await findToast(new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
}

// ───────────────────────── 차트 종류 선택·자동 추천 (analytics-chart-types) ─────────────────────────

describe('신규 차트 타입 선택 — ChartBuilderPage', () => {
  /** 범용 컬럼 구성 — 카테고리·값 */
  const generic = result(['category', 'value'], [
    { category: 'A', value: 10 },
    { category: 'B', value: 20 },
    { category: 'C', value: 30 },
    { category: 'D', value: 40 },
  ]);

  it.each(['히스토그램', '트리맵', '퍼널', '폭포 차트', '박스 플롯', '히트맵', '레이더', '게이지', '캔들스틱', '산점도', '영역 차트'])(
    '%s 타입 선택 시 버튼이 활성 상태가 된다',
    async (label) => {
      const { user } = renderBuilder('/analytics/charts/new', [], { result: generic });
      await pickAndRun(user, '2개 컬럼, 4개 행 로드됨');
      await user.click(typeButton(label));
      expect(typeButton(label)).toHaveAttribute('data-variant', 'default');
      // 이전에 활성이었던 BAR(막대 차트)는 outline 으로 바뀐다
      expect(typeButton('막대 차트')).toHaveAttribute('data-variant', 'outline');
    },
  );

  it('날짜+수치 컬럼 구성으로 쿼리 실행 시 LINE 타입이 자동 추천된다', async () => {
    const { user } = renderBuilder('/analytics/charts/new', [], {
      result: result(['date', 'value'], [
        { date: '2024-01-01', value: 100 },
        { date: '2024-01-02', value: 150 },
      ]),
    });
    await pickAndRun(user, '2개 컬럼, 2개 행 로드됨');
    expect(typeButton('선 차트')).toHaveAttribute('data-variant', 'default');
  });

  it('문자열 숫자(DECIMAL)로 양수·음수가 섞인 값이면 워터폴이 추천된다 (WD-843)', async () => {
    // 서버는 DECIMAL 을 문자열로 보낸다 — 값 컬럼이 문자열이어도 부호를 읽어 워터폴로 추천해야 한다
    const { user } = renderBuilder('/analytics/charts/new', [], {
      result: result(['구분', '값'], [
        { 구분: '가', 값: '10' },
        { 구분: '나', 값: '-3.5' },
        { 구분: '다', 값: '7' },
      ]),
    });
    await pickAndRun(user, '2개 컬럼, 3개 행 로드됨');
    expect(typeButton('폭포 차트')).toHaveAttribute('data-variant', 'default');
  });

  it('음수 문자열에 불리언이 섞여도 불리언을 양수로 세지 않아 워터폴이 아닌 막대가 추천된다 (WD-843)', async () => {
    // 값 컬럼: 음수 문자열 8개 + 불리언 2개 — 읽히는 값은 음수뿐이다. 예전 Number(true)=1 이면 양·음이 섞였다고 보고 워터폴을 추천했다.
    // 카테고리 10종(>5)이라 PIE 가 아닌 BAR 가 추천된다.
    const rows: Row[] = [-2, -3, -4, -5, -6, -7, -8, -9].map((v, i) => ({ 구분: 'a' + (i + 1), 값: String(v) }));
    rows.push({ 구분: 'a9', 값: true }, { 구분: 'a10', 값: true });
    const { user } = renderBuilder('/analytics/charts/new', [], { result: result(['구분', '값'], rows) });
    await pickAndRun(user, '2개 컬럼, 10개 행 로드됨');
    expect(typeButton('막대 차트')).toHaveAttribute('data-variant', 'default');
    expect(typeButton('폭포 차트')).toHaveAttribute('data-variant', 'outline');
  });

  it('컬럼 1개만 있는 경우 TABLE 타입이 자동 추천되고 표로 보기 버튼이 없다', async () => {
    const { user } = renderBuilder('/analytics/charts/new', [], { result: result(['id'], [{ id: 1 }, { id: 2 }]) });
    await pickAndRun(user, '1개 컬럼, 2개 행 로드됨');
    expect(typeButton('테이블')).toHaveAttribute('data-variant', 'default');
    // chart-table-toggle: 표 종류에는 「표로 보기」 버튼이 없다
    expect(screen.queryByRole('button', { name: '표로 보기' })).not.toBeInTheDocument();
  });

  it('새 차트 저장 다이얼로그 — 공유 토글 포함 POST payload 검증', async () => {
    const created = createChart({ id: 99, name: '공유 차트', isShared: true });
    const create = captureRequests('POST', '/analytics/charts', () => created);
    const { user } = renderBuilder('/analytics/charts/new', [create.handler, chartDetail(created)], { result: generic });
    await pickAndRun(user);
    await saveNew(user, '공유 차트', { share: true });
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ name: '공유 차트', isShared: true });
  });
});

describe('차트 빌더 — 표 종류에서 바꾸면 표로 보기 버튼이 사라진다 (WD-832)', () => {
  it('막대 차트에서는 표로 보기 버튼이 하나, 테이블로 바꾸면 없다', async () => {
    const { user } = renderBuilder('/analytics/charts/1', [], {
      chart: createChart({ id: 1, name: '지역별 금액', chartType: 'BAR', config: { xAxis: 'region', yAxis: ['amount'] } }),
      result: result(['region', 'amount'], [{ region: '서울', amount: 10 }, { region: '부산', amount: 20 }]),
    });
    await user.click(await screen.findByRole('button', { name: '쿼리 실행' }));
    await screen.findAllByText(/행 로드됨/);
    expect(screen.getAllByRole('button', { name: '표로 보기' })).toHaveLength(1);
    await user.click(typeButton('테이블'));
    expect(screen.queryByRole('button', { name: '표로 보기' })).not.toBeInTheDocument();
  });
});

// ───────────────────────── 히트맵 행/열/값 (chart-builder-heatmap) ─────────────────────────

describe('히트맵 행/열/값 매핑 — ChartBuilderPage (#664)', () => {
  // hour_slot 값은 "09시"처럼 숫자만이 아닌 문자열로 둔다 — 순수 숫자 문자열("09")은 isNumeric 휴리스틱에 걸려 카테고리가 아니라
  // 수치 컬럼으로 오분류되어 HEATMAP 자동 추천/매핑 조건(카테고리 2개 + 수치 1개)이 깨진다.
  const heatmapResult = result(['day_of_week', 'hour_slot', 'traffic'], [
    { day_of_week: '월', hour_slot: '09시', traffic: 450 },
    { day_of_week: '월', hour_slot: '12시', traffic: 320 },
    { day_of_week: '화', hour_slot: '09시', traffic: 520 },
    { day_of_week: '화', hour_slot: '12시', traffic: 380 },
  ]);
  const OVERLAP_NOTICE = '행/열/값(색상 기준) 컬럼을 서로 다르게 선택하세요.';

  async function openHeatmap(handlers: RequestHandler[] = []) {
    const view = renderBuilder('/analytics/charts/new', handlers, { result: heatmapResult });
    await pickAndRun(view.user);
    await view.user.click(typeButton('히트맵'));
    return view;
  }

  it('축 설정 패널에 행/열/값(색상 기준) 3개의 독립된 select가 나타난다', async () => {
    await openHeatmap();
    // 일반 차트의 "Y축 (다중 선택)" 체크박스 UI가 아니라 행/열/값 3개의 전용 select가 보여야 한다
    expect(screen.queryByText('Y축 (다중 선택)')).not.toBeInTheDocument();
    expect(screen.getByText('행 (카테고리)')).toBeInTheDocument();
    expect(screen.getByText('열 (카테고리)')).toBeInTheDocument();
    expect(screen.getByLabelText('값 (색상 기준)')).toBeInTheDocument();
  });

  it('행/열/값 컬럼이 겹치면 미리보기 경고가 뜨고 저장을 막는다', async () => {
    const create = captureRequests('POST', '/analytics/charts');
    const { user } = await openHeatmap([create.handler]);
    // 열(yAxis[0])을 값(valueColumn)과 동일한 컬럼(traffic)으로 바꿔 겹치게 만든다 — 자동 감지로 이미 valueColumn=traffic 이다
    await chooseOption(user, within(screen.getByText('열 (카테고리)').parentElement!).getByRole('combobox'), 'traffic');
    expect(screen.getByText(OVERLAP_NOTICE)).toBeInTheDocument();

    const dialog = await saveNew(user, '겹친 히트맵');
    await findToastText('행, 열, 값 컬럼은 서로 달라야 합니다.');
    expect(dialog).toBeInTheDocument();
    await expectNoRequest(create.calls);
    expect(create.calls).toHaveLength(0);
  });

  it('행/열/값을 모두 다르게 매핑하면 저장 payload에 valueColumn이 담긴다', async () => {
    const created = createChart({ id: 102, name: '요일별 시간대 트래픽 히트맵', chartType: 'HEATMAP', config: { xAxis: 'day_of_week', yAxis: ['hour_slot'], valueColumn: 'traffic' } });
    const create = captureRequests('POST', '/analytics/charts', () => created);
    const { user } = await openHeatmap([create.handler, chartDetail(created)]);
    // 자동 감지 결과(행=day_of_week, 열=hour_slot, 값=traffic)가 이미 유효하므로 경고가 뜨지 않아야 한다
    expect(screen.queryByText(OVERLAP_NOTICE)).not.toBeInTheDocument();

    await saveNew(user, '요일별 시간대 트래픽 히트맵');
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      name: '요일별 시간대 트래픽 히트맵',
      chartType: 'HEATMAP',
      config: { xAxis: 'day_of_week', yAxis: ['hour_slot'], valueColumn: 'traffic' },
    });
  });

  // 월·09시 칸에 7과 13 두 건이 겹치는 결과 — 「겹친 값 계산」 선택 시험이 함께 쓴다(WD-2022)
  const overlapResult = result(['day_of_week', 'hour_slot', 'traffic'], [
    { day_of_week: '월', hour_slot: '09시', traffic: 7 },
    { day_of_week: '월', hour_slot: '09시', traffic: 13 },
    { day_of_week: '화', hour_slot: '12시', traffic: 5 },
  ]);
  const aggregationSelect = () => screen.getByRole('combobox', { name: '겹친 값 계산' });

  it('겹친 값 계산은 합계가 기본이고, 평균을 고르면 안내와 저장 payload 가 바뀐다 (WD-2022)', async () => {
    const created = createChart({ id: 102, name: '평균 히트맵', chartType: 'HEATMAP', config: { xAxis: 'day_of_week', yAxis: ['hour_slot'], valueColumn: 'traffic', valueAggregation: 'avg' } });
    const create = captureRequests('POST', '/analytics/charts', () => created);
    const { user } = renderBuilder('/analytics/charts/new', [create.handler, chartDetail(created)], { result: overlapResult });
    await pickAndRun(user);
    await user.click(typeButton('히트맵'));
    // 겹친 결과는 표가 추천되므로 히트맵으로 바꾸면 표의 축이 남는다 — 열·값은 직접 고른다
    await chooseOption(user, screen.getByRole('combobox', { name: '열 (카테고리)' }), 'hour_slot');
    await chooseOption(user, screen.getByRole('combobox', { name: '값 (색상 기준)' }), 'traffic');

    expect(aggregationSelect()).toHaveTextContent('합계');
    await user.click(aggregationSelect());
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['합계', '평균', '최댓값', '최솟값', '개수']);
    await user.click(screen.getByRole('option', { name: '평균' }));

    expect(aggregationSelect()).toHaveTextContent('평균');
    expect(await screen.findByTestId('heatmap-aggregation-notice')).toHaveTextContent(
      '행·열이 같은 데이터가 여러 건인 칸 1개는 평균으로 표시됩니다.',
    );

    await saveNew(user, '평균 히트맵');
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ chartType: 'HEATMAP', config: { valueAggregation: 'avg' } });
  });

  it.each([
    ['valueAggregation 이 avg', { valueAggregation: 'avg' }, '평균'],
    ['키가 없음', {}, '합계'],
    ['알 수 없는 median', { valueAggregation: 'median' }, '합계'],
  ])('저장 차트를 열 때 %s — 겹친 값 계산 선택 (WD-2022)', async (_, extra, expected) => {
    const { user } = renderBuilder('/analytics/charts/1', [], {
      chart: createChart({
        id: 1,
        name: '저장 히트맵',
        chartType: 'HEATMAP',
        config: { xAxis: 'day_of_week', yAxis: ['hour_slot'], valueColumn: 'traffic', ...(extra as object) },
      }),
      result: overlapResult,
    });
    await user.click(await screen.findByRole('button', { name: '쿼리 실행' }));
    await screen.findAllByText(/행 로드됨/);
    expect(aggregationSelect()).toHaveTextContent(expected);
  });
});

// ───────────────────────── 자동 추천 축 후보 (WD-1955) ─────────────────────────

// 자동 추천 시험(WD-1955·WD-2023)이 함께 쓰는 도우미
async function run(queryResult: QueryResult, handlers: RequestHandler[] = []) {
  const view = renderBuilder('/analytics/charts/new', handlers, { result: queryResult });
  await pickAndRun(view.user);
  return view;
}
/** 추천 결과를 그대로 저장해 POST 본문으로 타입·축을 확인한다 */
async function runAndSave(queryResult: QueryResult) {
  const created = createChart({ id: 102, name: '추천 차트' });
  const create = captureRequests('POST', '/analytics/charts', () => created);
  const { user } = await run(queryResult, [create.handler, chartDetail(created)]);
  await saveNew(user, '추천 차트');
  await waitFor(() => expect(create.calls).toHaveLength(1));
  return create.calls[0].body;
}
const xAxis = () => screen.getByRole('combobox', { name: 'X축' });

describe('자동 추천·기본 축 후보 — ChartBuilderPage (WD-1955)', () => {
  /** 데이터셋을 SELECT * 로 읽은 결과 — 시스템 컬럼 넷이 섞이고 import_id 는 비어 있다 */
  const rawRows = (rows: Row[]) =>
    rows.map((r, i) => ({ id: i + 1, import_id: null, ...r, created_at: '2026-12-25T10:00:00', _updated_at: '2026-12-25T10:00:00' }));
  const rawResult = (cols: string[], rows: Row[]) =>
    result(['id', 'import_id', ...cols, 'created_at', '_updated_at'], rawRows(rows));
  const textOnly = rawResult(['region'], [{ region: '서울' }, { region: '부산' }]);

  it('문자 컬럼뿐인 데이터셋은 히트맵이 아니라 테이블이 추천된다', async () => {
    const { user } = await run(textOnly);
    expect(typeButton('테이블')).toHaveAttribute('data-variant', 'default');
    expect(typeButton('히트맵')).toHaveAttribute('data-variant', 'outline');
    await user.click(typeButton('막대 차트'));
    expect(xAxis()).toHaveTextContent('region');
  });

  it('문자·숫자 컬럼 데이터셋은 그 두 컬럼으로 차트가 추천된다', async () => {
    const body = await runAndSave(rawResult(['region', 'amount'], [{ region: '서울', amount: 10 }, { region: '부산', amount: 20 }]));
    expect(body).toMatchObject({ chartType: 'PIE', config: { xAxis: 'region', yAxis: ['amount'] } });
  });

  it('숫자 컬럼 하나뿐인 데이터셋은 히스토그램이 추천되고 X축은 그 컬럼이다', async () => {
    await run(rawResult(['amount'], [{ amount: 10 }, { amount: 20 }, { amount: 30 }]));
    expect(typeButton('히스토그램')).toHaveAttribute('data-variant', 'default');
    expect(xAxis()).toHaveTextContent('amount');
  });

  it('쿼리가 직접 고른 created_at 은 그대로 선 차트의 X축이 된다', async () => {
    await run(result(['created_at', 'cnt'], [
      { created_at: '2026-12-24', cnt: 3 },
      { created_at: '2026-12-25', cnt: 5 },
    ]));
    expect(typeButton('선 차트')).toHaveAttribute('data-variant', 'default');
    expect(xAxis()).toHaveTextContent('created_at');
  });

  it('값이 모두 빈 컬럼은 시스템 컬럼이 아니어도 축으로 고르지 않는다', async () => {
    const body = await runAndSave(result(['memo', 'region', 'amount'], [
      { memo: null, region: '서울', amount: 10 },
      { memo: null, region: '부산', amount: 20 },
    ]));
    expect(body).toMatchObject({ chartType: 'PIE', config: { xAxis: 'region', yAxis: ['amount'] } });
  });

  it('빈 open 컬럼만으로는 캔들스틱이 추천되지 않는다', async () => {
    await run(result(['region', 'open', 'amount'], [
      { region: '서울', open: null, amount: 10 },
      { region: '부산', open: null, amount: 20 },
    ]));
    expect(typeButton('파이 차트')).toHaveAttribute('data-variant', 'default');
  });

  it('숫자가 없으면 이름이 close 인 문자 컬럼이 있어도 테이블이 추천된다', async () => {
    await run(result(['region', 'close'], [{ region: '서울', close: '마감' }, { region: '부산', close: '진행' }]));
    expect(typeButton('테이블')).toHaveAttribute('data-variant', 'default');
  });

  it('같은 지역이 여러 행이면 파이가 아니라 테이블이 추천된다', async () => {
    await run(rawResult(['region', 'amount'], ['서울', '부산', '서울'].map((region, i) => ({ region, amount: i + 1 }))));
    expect(typeButton('테이블')).toHaveAttribute('data-variant', 'default');
  });

  it.each([
    ['겹치지 않으면 히트맵', ['1분기', '2분기'], '히트맵'],
    ['겹치면 테이블', ['1분기', '1분기'], '테이블'],
  ])('행·열 조합이 %s 이 추천된다', async (_, quarters, expected) => {
    await run(rawResult(['region', 'quarter', 'amount'], quarters.map((quarter, i) => ({ region: '서울', quarter, amount: i + 1 }))));
    expect(typeButton(expected)).toHaveAttribute('data-variant', 'default');
  });

  // 히트맵의 행·열은 날짜까지 포함한 앞의 두 비수치 컬럼이다 — 문자 두 컬럼의 조합이 달라도 그려질 칸이 겹치면 추천하지 않는다
  it('날짜 컬럼이 행이 되어 칸이 겹치면 히트맵이 추천되지 않는다', async () => {
    await run(result(['day', 'region', 'quarter', 'amount'], [
      { day: '2026-12-24', region: '서울', quarter: '1분기', amount: 1 },
      { day: '2026-12-24', region: '서울', quarter: '2분기', amount: 2 },
    ]));
    expect(typeButton('테이블')).toHaveAttribute('data-variant', 'default');
  });

  it('숫자 컬럼이 하나면 산점도에 다녀와도 원래 X·Y 를 잃지 않는다', async () => {
    const created = createChart({ id: 102, name: '되돌린 차트' });
    const create = captureRequests('POST', '/analytics/charts', () => created);
    const rows = [{ region: '서울', amount: 10 }, { region: '부산', amount: 20 }];
    const { user } = await run(rawResult(['region', 'amount'], rows), [create.handler, chartDetail(created)]);
    for (const name of ['막대 차트', '산점도', '막대 차트']) await user.click(typeButton(name));
    await saveNew(user, '되돌린 차트');
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ chartType: 'BAR', config: { xAxis: 'region', yAxis: ['amount'] } });
  });

  it('X축이 문자로 남은 산점도는 그릴 수 없으므로 저장을 막는다', async () => {
    const create = captureRequests('POST', '/analytics/charts');
    const rows = [{ region: '서울', amount: 10 }, { region: '부산', amount: 20 }];
    const { user } = await run(rawResult(['region', 'amount'], rows), [create.handler]);
    await user.click(typeButton('산점도'));
    await saveNew(user, '그릴 수 없는 산점도');
    await findToastText('산점도의 X축은 숫자 컬럼이어야 합니다');
    await expectNoRequest(create.calls);
  });

  it('X축 값이 이번 결과에서 모두 비어 있는 산점도는 저장된다', async () => {
    const chart = createChart({ id: 1, chartType: 'SCATTER', config: { xAxis: 'height', yAxis: ['amount'] } });
    const update = captureRequests('PUT', '/analytics/charts/1', () => chart);
    const { user } = renderBuilder('/analytics/charts/1', [update.handler], {
      chart,
      result: result(['height', 'amount'], [{ height: null, amount: 10 }, { height: ' ', amount: 20 }]),
    });
    await user.click(await screen.findByRole('button', { name: '쿼리 실행' }));
    await screen.findAllByText(/행 로드됨/);
    await saveExisting(user);
    await waitFor(() => expect(update.calls).toHaveLength(1));
    expect(update.calls[0].body).toMatchObject({ config: { xAxis: 'height', yAxis: ['amount'] } });
  });

  it('앞 20행이 빈 숫자 컬럼도 숫자로 보고 추천한다', async () => {
    const rows = Array.from({ length: 24 }, (_, i) => ({ region: `지역${i}`, amount: i < 21 ? null : i }));
    await run(rawResult(['region', 'amount'], rows));
    expect(typeButton('막대 차트')).toHaveAttribute('data-variant', 'default');
  });

  it.each([
    ['max 하나', ['max'], '파이 차트'],
    ['박스 통계 다섯', ['min', 'q1', 'median', 'q3', 'max'], '박스 플롯'],
    ['close 하나', ['close'], '파이 차트'],
    ['시가·고가·저가·종가', ['open', 'high', 'low', 'close'], '캔들스틱'],
  ])('이름이 %s 인 숫자 컬럼 — 통계가 모두 있을 때만 전용 차트가 추천된다', async (_, cols, expected) => {
    const rows = ['서울', '부산'].map((region, i) => ({ region, ...Object.fromEntries(cols.map((c, j) => [c, i * 10 + j + 1])) }));
    await run(result(['region', ...cols], rows));
    expect(typeButton(expected)).toHaveAttribute('data-variant', 'default');
  });

  it('산점도로 바꿔도 내부 번호 id 를 X축으로 고르지 않는다', async () => {
    const { user } = await run(textOnly);
    await user.click(typeButton('산점도'));
    expect(xAxis()).toHaveTextContent('region');
  });
});

describe('자동 추천 X축·겹치는 X 값 — ChartBuilderPage (WD-2023)', () => {
  /** 카테고리(region)가 날짜(order_date)보다 앞에 있는 결과 */
  const regionBeforeDate = result(['region', 'order_date', 'amount'], [
    { region: '서울', order_date: '2024-01-01', amount: 10 },
    { region: '서울', order_date: '2024-01-02', amount: 20 },
    { region: '부산', order_date: '2024-01-03', amount: 30 },
  ]);

  it('카테고리가 날짜보다 앞에 있어도 선 차트의 X축은 날짜다', async () => {
    const body = await runAndSave(regionBeforeDate);
    expect(body).toMatchObject({ chartType: 'LINE', config: { xAxis: 'order_date', yAxis: ['amount'] } });
  });

  it('막대로 만든 기본 축은 지금처럼 첫 문자 컬럼이다', async () => {
    const { user } = renderBuilder('/analytics/charts/new', [], { result: regionBeforeDate });
    // 실행 전에 타입을 직접 골라 자동 추천이 덮지 않게 한다
    await user.click(typeButton('막대 차트'));
    await pickAndRun(user);
    expect(typeButton('막대 차트')).toHaveAttribute('data-variant', 'default');
    expect(xAxis()).toHaveTextContent('region');
  });

  it('영역 차트를 직접 골라도 기본 X축은 날짜다', async () => {
    const { user } = renderBuilder('/analytics/charts/new', [], { result: regionBeforeDate });
    // 실행 전에 타입을 직접 골라 자동 추천이 덮지 않게 한다
    await user.click(typeButton('영역 차트'));
    await pickAndRun(user);
    expect(typeButton('영역 차트')).toHaveAttribute('data-variant', 'default');
    expect(xAxis()).toHaveTextContent('order_date');
  });

  /** 6가지 지역 — 가짓수가 5를 넘어야 막대 추천 분기를 탄다 */
  const regions = ['서울', '부산', '대구', '인천', '광주', '대전'];

  it('같은 날짜가 여러 행이면 선 차트가 아니라 테이블이 추천된다', async () => {
    await run(result(['order_date', 'amount'], [
      { order_date: '2024-01-01', amount: 10 },
      { order_date: '2024-01-01', amount: 20 },
      { order_date: '2024-01-02', amount: 30 },
    ]));
    expect(typeButton('테이블')).toHaveAttribute('data-variant', 'default');
  });

  it('날짜가 빈 행이 둘 이상이면 테이블이 추천된다', async () => {
    await run(result(['order_date', 'amount'], [
      { order_date: '2024-01-01', amount: 10 },
      { order_date: null, amount: 20 },
      { order_date: null, amount: 30 },
    ]));
    expect(typeButton('테이블')).toHaveAttribute('data-variant', 'default');
  });

  it('같은 카테고리가 여러 행이면 6가지 이상이어도 막대가 아니라 테이블이 추천된다', async () => {
    await run(result(['region', 'amount'], [...regions, ...regions].map((region, i) => ({ region, amount: i + 1 }))));
    expect(typeButton('테이블')).toHaveAttribute('data-variant', 'default');
  });

  it('카테고리 6가지가 모두 다르면 막대가 추천된다', async () => {
    await run(result(['region', 'amount'], regions.map((region, i) => ({ region, amount: i + 1 }))));
    expect(typeButton('막대 차트')).toHaveAttribute('data-variant', 'default');
  });

  // ── 리뷰 후속: 실행 뒤 타입 바꾸기·캔들스틱·앞쪽이 빈 날짜 ──

  /** 쿼리가 이미 골라진 화면(저장된 차트·?queryId=)에서 실행만 하고 결과를 기다린다 */
  async function runSelected(user: UserEvent) {
    await user.click(await screen.findByRole('button', { name: '쿼리 실행' }));
    await screen.findAllByText(/행 로드됨/);
  }

  /** 같은 날짜가 여러 행이라 테이블이 추천되고 X축은 첫 문자 컬럼(region)으로 잡히는 결과 */
  const repeatedDates = result(['region', 'order_date', 'amount'], [
    { region: '서울', order_date: '2024-01-01', amount: 10 },
    { region: '부산', order_date: '2024-01-01', amount: 20 },
    { region: '서울', order_date: '2024-01-02', amount: 30 },
  ]);

  it.each(['선 차트', '영역 차트'])('실행 뒤 %s로 바꾸면 손대지 않은 X축이 날짜가 된다', async (typeName) => {
    const { user } = await run(repeatedDates);
    expect(typeButton('테이블')).toHaveAttribute('data-variant', 'default');
    await user.click(typeButton(typeName));
    expect(xAxis()).toHaveTextContent('order_date');
  });

  it('직접 고른 X축은 선·영역으로 바꿔도 그대로다', async () => {
    const { user } = await run(regionBeforeDate);
    await chooseOption(user, xAxis(), 'region');
    await user.click(typeButton('영역 차트'));
    expect(xAxis()).toHaveTextContent('region');
    await user.click(typeButton('선 차트'));
    expect(xAxis()).toHaveTextContent('region');
  });

  it('직접 고른 X축은 지도를 거쳐 선으로 돌아와도 그대로다', async () => {
    const { user } = await run(regionBeforeDate);
    await chooseOption(user, xAxis(), 'region');
    await user.click(typeButton('지도'));
    await user.click(typeButton('선 차트'));
    expect(xAxis()).toHaveTextContent('region');
  });

  it('저장된 차트의 X축은 선으로 바꿔도 그대로다', async () => {
    const { user } = renderBuilder('/analytics/charts/1', [], {
      chart: createChart({ id: 1, chartType: 'BAR', config: { xAxis: 'region', yAxis: ['amount'] } }),
      result: regionBeforeDate,
    });
    await runSelected(user);
    await user.click(typeButton('선 차트'));
    expect(xAxis()).toHaveTextContent('region');
  });

  it('선으로 바꿨다 테이블로 돌아오면 추천 설정과 같아져 미저장 표시가 사라진다', async () => {
    // 쿼리를 직접 고르면 그것부터 미저장이므로, 쿼리가 골라진 채 들어와 실행한다
    const { user } = renderBuilder('/analytics/charts/new?queryId=1', [], { result: repeatedDates });
    await runSelected(user);
    await user.click(typeButton('선 차트'));
    expect(screen.getByText(/미저장 변경/)).toBeInTheDocument();
    await user.click(typeButton('테이블'));
    expect(screen.queryByText(/미저장 변경/)).not.toBeInTheDocument();
    // 막대로 가도 자동으로 옮긴 날짜가 아니라 막대의 기본 축이다
    await user.click(typeButton('막대 차트'));
    expect(xAxis()).toHaveTextContent('region');
  });

  it('히트맵의 열이던 날짜는 선의 X축으로 옮기면서 Y축에서 빠지고 숫자 컬럼이 Y축이 된다', async () => {
    const { user } = renderBuilder('/analytics/charts/new', [], { result: regionBeforeDate });
    await user.click(typeButton('히트맵'));
    await pickAndRun(user);
    await user.click(typeButton('선 차트'));
    expect(xAxis()).toHaveTextContent('order_date');
    const yGroup = screen.getByRole('group', { name: 'Y축 (다중 선택)' });
    expect(within(yGroup).getByRole('checkbox', { name: 'order_date' })).not.toBeChecked();
    expect(within(yGroup).getByRole('checkbox', { name: 'amount' })).toBeChecked();
  });

  it('산점도가 숫자로 바꾼 X축은 직접 고른 축으로 보지 않아 선으로 바꾸면 날짜가 된다', async () => {
    const { user } = await run(result(['region', 'order_date', 'amount', 'qty'], [
      { region: '서울', order_date: '2024-01-01', amount: 10, qty: 1 },
      { region: '부산', order_date: '2024-01-02', amount: 20, qty: 2 },
    ]));
    await chooseOption(user, xAxis(), 'region');
    await user.click(typeButton('산점도'));
    expect(xAxis()).toHaveTextContent('amount');
    await user.click(typeButton('선 차트'));
    expect(xAxis()).toHaveTextContent('order_date');
  });

  it('날짜가 없으면 선으로 바꿔도 X축이 그대로다', async () => {
    const { user } = await run(result(['region', 'amount'], regions.map((region, i) => ({ region, amount: i + 1 }))));
    await user.click(typeButton('선 차트'));
    expect(xAxis()).toHaveTextContent('region');
  });

  it('종목명이 날짜보다 앞에 있어도 캔들스틱의 X축은 날짜다', async () => {
    const body = await runAndSave(result(['symbol', 'trade_date', 'open', 'high', 'low', 'close'], [
      { symbol: 'AAA', trade_date: '2024-01-01', open: 100, high: 120, low: 90, close: 110 },
      { symbol: 'AAA', trade_date: '2024-01-02', open: 110, high: 130, low: 105, close: 125 },
    ]));
    expect(body).toMatchObject({ chartType: 'CANDLESTICK', config: { xAxis: 'trade_date', open: 'open', close: 'close' } });
  });

  it('앞 10행의 날짜가 비어 있어도 날짜 컬럼으로 본다', async () => {
    const rows = Array.from({ length: 14 }, (_, i) => ({
      region: `지역${i}`,
      order_date: i < 11 ? null : `2024-01-${i}`,
      amount: i + 1,
    }));
    const { user } = renderBuilder('/analytics/charts/new', [], { result: result(['region', 'order_date', 'amount'], rows) });
    await user.click(typeButton('선 차트'));
    await pickAndRun(user);
    expect(xAxis()).toHaveTextContent('order_date');
  });
});

// ───────────────────────── 캔들스틱 OHLC (chart-builder-candlestick) ─────────────────────────

describe('캔들스틱 OHLC 필드 매핑 — ChartBuilderPage (#663)', () => {
  // OHLC 와 무관한 컬럼명 — 자동 감지(#663 원인)가 실패하는 조건을 재현한다.
  const nonOhlc = result(['trade_date', 'start_price', 'peak_price', 'bottom_price', 'end_price'], [
    { trade_date: '2024-01-01', start_price: 100, peak_price: 120, bottom_price: 90, end_price: 110 },
    { trade_date: '2024-01-02', start_price: 110, peak_price: 130, bottom_price: 105, end_price: 125 },
  ]);
  async function openCandlestick(handlers: RequestHandler[] = []) {
    const view = renderBuilder('/analytics/charts/new', handlers, { result: nonOhlc });
    await pickAndRun(view.user);
    await view.user.click(typeButton('캔들스틱'));
    return view;
  }

  it('컬럼명이 open/high/low/close가 아니면 축 설정 패널에 OHLC 매핑 select가 나타난다', async () => {
    await openCandlestick();
    // 일반 차트의 "Y축 (다중 선택)" 체크박스 UI가 아니라 4개의 OHLC 전용 select가 보여야 한다
    expect(screen.queryByText('Y축 (다중 선택)')).not.toBeInTheDocument();
    for (const label of ['시가 (Open)', '고가 (High)', '저가 (Low)', '종가 (Close)']) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }
    // 자동 감지 실패 → 매핑 미설정 상태이므로 미리보기에 명시적 안내가 떠야 한다(구 로직은 0 으로 납작한 캔들을 오류 없이 그렸다)
    expect(screen.getByText('시가/고가/저가/종가 컬럼을 선택하세요.')).toBeInTheDocument();
  });

  it('OHLC 매핑이 비어 있으면 저장을 막는다', async () => {
    const create = captureRequests('POST', '/analytics/charts');
    const { user } = await openCandlestick([create.handler]);
    const dialog = await saveNew(user, '매핑 안 된 캔들스틱');
    // 검증 실패 토스트가 뜨고, 저장 다이얼로그는 닫히지 않으며, API는 호출되지 않아야 한다
    await findToastText('시가/고가/저가/종가 컬럼을 모두 선택하세요.');
    expect(dialog).toBeInTheDocument();
    await expectNoRequest(create.calls);
    expect(create.calls).toHaveLength(0);
  });

  it('OHLC 중 일부만 매핑해도 저장을 막는다', async () => {
    const create = captureRequests('POST', '/analytics/charts');
    const { user } = await openCandlestick([create.handler]);
    await chooseOption(user, screen.getByLabelText('시가 (Open)'), 'start_price');
    await chooseOption(user, screen.getByLabelText('고가 (High)'), 'peak_price');
    await chooseOption(user, screen.getByLabelText('저가 (Low)'), 'bottom_price');
    // 종가(Close)만 비어 있다
    const dialog = await saveNew(user, '종가 없는 캔들스틱');
    await findToastText('시가/고가/저가/종가 컬럼을 모두 선택하세요.');
    expect(dialog).toBeInTheDocument();
    await expectNoRequest(create.calls);
    expect(create.calls).toHaveLength(0);
  });

  it('OHLC 4개 컬럼을 모두 매핑하면 저장 payload에 선택한 컬럼명이 담긴다', async () => {
    const created = createChart({ id: 101, name: '주가 캔들스틱', chartType: 'CANDLESTICK' });
    const create = captureRequests('POST', '/analytics/charts', () => created);
    const { user } = await openCandlestick([create.handler, chartDetail(created)]);
    await chooseOption(user, screen.getByLabelText('시가 (Open)'), 'start_price');
    await chooseOption(user, screen.getByLabelText('고가 (High)'), 'peak_price');
    await chooseOption(user, screen.getByLabelText('저가 (Low)'), 'bottom_price');
    await chooseOption(user, screen.getByLabelText('종가 (Close)'), 'end_price');
    // 매핑 완료 → 경고 문구가 사라진다
    expect(screen.queryByText('시가/고가/저가/종가 컬럼을 선택하세요.')).not.toBeInTheDocument();

    await saveNew(user, '주가 캔들스틱');
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      name: '주가 캔들스틱',
      chartType: 'CANDLESTICK',
      config: { open: 'start_price', high: 'peak_price', low: 'bottom_price', close: 'end_price' },
    });
  });
});

// ───────────────────────── 박스 플롯 통계 컬럼 (chart-builder-boxplot) ─────────────────────────

describe('박스 플롯 통계 컬럼 — ChartBuilderPage (WD-305)', () => {
  /** 통계 컬럼이 없는 일반 쿼리(city·cnt·delta) */
  const plain = result(['city', 'cnt', 'delta'], [
    { city: '서울', cnt: 120, delta: -5.5 },
    { city: '부산', cnt: 80, delta: 3.2 },
    { city: '인천', cnt: 45, delta: 12.75 },
  ]);
  /** 통계 컬럼이 다 있는 쿼리 */
  const stats = result(['region', 'min', 'q1', 'median', 'q3', 'max'], [
    { region: '서울', min: 1, q1: 3, median: 5, q3: 7, max: 9 },
    { region: '부산', min: 2, q1: 4, median: 6, q3: 8, max: 10 },
  ]);
  async function openBoxplot(res: QueryResult, handlers: RequestHandler[] = []) {
    const view = renderBuilder('/analytics/charts/new', handlers, { result: res });
    await pickAndRun(view.user);
    await view.user.click(typeButton('박스 플롯'));
    return view;
  }

  it('통계 컬럼이 없으면 미리보기에 필요한 컬럼을 안내하고 Y축 다중 선택을 숨긴다', async () => {
    await openBoxplot(plain);
    // 쓰이지 않는 Y축 선택 대신 무엇을 읽는지 안내한다
    expect(screen.queryByText('Y축 (다중 선택)')).not.toBeInTheDocument();
    expect(screen.getByTestId('boxplot-stats-hint').textContent).toBe(
      '박스 플롯은 X축 카테고리별로 쿼리 결과의 min·q1·median·q3·max 컬럼을 읽어 그립니다.',
    );
    // 미리보기: 0 에 납작한 박스 대신 빠진 컬럼 안내
    const notice = screen.getByTestId('boxplot-missing-stats');
    expect(notice.textContent).toContain('박스 플롯은 쿼리 결과에 min·q1·median·q3·max 컬럼이 있어야 그릴 수 있습니다.');
    expect(notice.textContent).toContain('없는 컬럼: min, q1, median, q3, max');
  });

  it('통계 컬럼이 없으면 저장을 막는다', async () => {
    const create = captureRequests('POST', '/analytics/charts');
    const { user } = await openBoxplot(plain, [create.handler]);
    const dialog = await saveNew(user, '통계 없는 박스 플롯');
    await findToastText(
      '박스 플롯은 쿼리 결과에 min·q1·median·q3·max 컬럼이 있어야 저장할 수 있습니다. 없는 컬럼: min, q1, median, q3, max',
    );
    expect(dialog).toBeInTheDocument();
    await expectNoRequest(create.calls);
    expect(create.calls).toHaveLength(0);
  });

  it('통계 컬럼이 있으면 박스를 그리고 저장 payload 에 카테고리 X축이 담긴다', async () => {
    const created = createChart({ id: 102, name: '지역별 분포', chartType: 'BOXPLOT', config: { xAxis: 'region', yAxis: [] } });
    const create = captureRequests('POST', '/analytics/charts', () => created);
    const { user } = await openBoxplot(stats, [create.handler, chartDetail(created)]);
    // 안내 없이 카테고리별 박스(IQR rect)가 그려진다 — IQR 박스는 반투명 채움 rect 라 fill-opacity 로 찾는다
    expect(screen.queryByTestId('boxplot-missing-stats')).not.toBeInTheDocument();
    await waitFor(() => expect(document.querySelectorAll('rect[fill-opacity="0.25"]')).toHaveLength(2));

    await saveNew(user, '지역별 분포');
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ name: '지역별 분포', chartType: 'BOXPLOT', config: { xAxis: 'region' } });
  });
});

// ───────────────────────── 산점도 (chart-builder-scatter) ─────────────────────────

describe('차트 빌더 산점도 (WD-308)', () => {
  it('문자 X축 차트에서 산점도로 바꾸면 X축이 숫자 컬럼이 되고 Y축마다 점이 그려진다', async () => {
    // 날짜 컬럼이 있어 처음엔 선 차트(X=city)로 잡힌다 — 이슈 재현 데이터와 같은 모양
    const { user } = renderBuilder('/analytics/charts/new', [], {
      result: result(['city', 'cnt', 'delta', 'size', 'd'], [
        { city: '서울', cnt: 10, delta: -3, size: 5, d: '2026-10-01' },
        { city: '부산', cnt: 20, delta: 4, size: 7, d: '2026-10-02' },
        { city: '대구', cnt: 30, delta: 8, size: 9, d: '2026-10-03' },
      ]),
    });
    await pickAndRun(user, '5개 컬럼, 3개 행 로드됨');
    await user.click(typeButton('산점도'));

    // 안내 문구 없이 점이 그려진다 — cnt 를 X 로 쓰고 delta·size 두 계열 × 3행 = 6점
    await waitFor(() => expect(document.querySelectorAll('.recharts-scatter-symbol')).toHaveLength(6));
    expect(screen.queryByText('산점도의 X축은 숫자 컬럼이어야 합니다', { exact: false })).not.toBeInTheDocument();
    // 두 Y축이 모두 범례에 있다(전에는 첫 번째만)
    const legend = Array.from(document.querySelectorAll('.recharts-legend-item-text')).map((e) => e.textContent);
    expect(legend).toContain('delta');
    expect(legend).toContain('size');
  });

  it('숫자 컬럼이 하나도 없으면 빈 격자 대신 「산점도의 X축은 숫자 컬럼이어야 합니다」를 보여 준다', async () => {
    const { user } = renderBuilder('/analytics/charts/new', [], {
      result: result(['city', 'label'], [
        { city: '서울', label: 'a' },
        { city: '부산', label: 'b' },
      ]),
    });
    await pickAndRun(user, '2개 컬럼, 2개 행 로드됨');
    await user.click(typeButton('산점도'));
    expect(await screen.findByText('산점도의 X축은 숫자 컬럼이어야 합니다', { exact: false })).toBeInTheDocument();
    expect(document.querySelectorAll('.recharts-scatter-symbol')).toHaveLength(0);
  });
});

// ───────────────────────── 컬럼 누락·잘못된 config (chart-missing-columns·chart-malformed-config) ─────────────────────────

describe('차트 편집 미리보기 — 차트 컬럼 누락 안내 (WD-88)', () => {
  const NOTICE_TITLE = '차트에 쓰는 컬럼이 쿼리 결과에 없습니다';
  /** 컬럼 이름이 바뀐 뒤의 쿼리 결과 — region → area, total → sum */
  const RENAMED = result(['area', 'sum'], [
    { area: '서울', sum: 120 },
    { area: '부산', sum: 80 },
  ]);
  /** 기존 차트(id=1)의 저장된 축은 이름이 바뀌기 전 컬럼을 가리킨다 */
  const staleChart = () => createChart({ id: 1, config: { xAxis: 'region', yAxis: ['total'] } });
  const codes = () => Array.from(screen.getByTestId('chart-missing-columns').querySelectorAll('code')).map((e) => e.textContent);
  const yBox = (name: string) => within(screen.getByRole('group', { name: 'Y축 (다중 선택)' })).getByRole('checkbox', { name });

  it('저장된 축이 결과에 없으면 미리보기에 안내가 나오고, 축을 다시 고르면 차트가 그려진다', async () => {
    const { user } = renderBuilder('/analytics/charts/1', [], { chart: staleChart(), result: RENAMED });
    await user.click(await screen.findByRole('button', { name: '쿼리 실행' }));
    await screen.findAllByText(/행 로드됨/);

    // 미리보기: 차트 대신 안내 + 없는 컬럼 이름
    const notice = await screen.findByTestId('chart-missing-columns');
    expect(notice.textContent).toContain(NOTICE_TITLE);
    expect(codes()).toEqual(['region', 'total']);
    expect(document.querySelectorAll('.recharts-surface')).toHaveLength(0);

    // X축을 결과에 있는 컬럼으로 다시 고른다 — Y축(total)이 아직 없으므로 안내는 남고 목록이 줄어든다
    await chooseOption(user, screen.getByRole('combobox', { name: 'X축' }), 'area');
    await waitFor(() => expect(codes()).toEqual(['total']));

    // Y축을 다시 고르면(남아 있던 total 은 걷어 냄) 안내가 사라지고 차트가 그려진다
    await user.click(yBox('sum'));
    await waitFor(() => expect(screen.queryByTestId('chart-missing-columns')).not.toBeInTheDocument());
    await waitFor(() => expect(document.querySelectorAll('.recharts-surface').length).toBeGreaterThan(0));
  });

  it('결과에 없는 컬럼을 가리키면 저장을 막고, 축을 다시 고르면 고친 설정으로 저장된다', async () => {
    const update = captureRequests('PUT', '/analytics/charts/1', () => createChart({ id: 1 }));
    const { user } = renderBuilder('/analytics/charts/1', [update.handler], { chart: staleChart(), result: RENAMED });
    await user.click(await screen.findByRole('button', { name: '쿼리 실행' }));
    await screen.findByTestId('chart-missing-columns');

    // 저장 시도 → 누락 컬럼을 알리는 오류로 막히고 PUT 은 나가지 않는다
    const dialog = await saveExisting(user);
    await findToastText('쿼리 결과에 없는 컬럼이 있어 저장할 수 없습니다: region, total');
    await expectNoRequest(update.calls);
    expect(update.calls).toHaveLength(0);

    // 대화상자를 닫고 축을 다시 고른 뒤 저장하면 결과에 있는 컬럼만으로 저장된다
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await chooseOption(user, screen.getByRole('combobox', { name: 'X축' }), 'area');
    await user.click(yBox('sum'));
    await waitFor(() => expect(screen.queryByTestId('chart-missing-columns')).not.toBeInTheDocument());
    await saveExisting(user);
    await waitFor(() => expect(update.calls).toHaveLength(1));
    expect(update.calls[0].body).toMatchObject({ config: { xAxis: 'area', yAxis: ['sum'] } });
  });
});

describe('잘못 저장된 차트 config — 차트 편집 (WD-413)', () => {
  const PAGE_ERROR = '페이지를 불러오는 중 문제가 발생했습니다';
  const RESULT = result(['region', 'amount', 'total'], [
    { region: '서울', amount: 120, total: 300 },
    { region: '부산', amount: 80, total: 200 },
  ]);
  /** 타입이 틀린 config — 화면 타입(ChartConfig)으로는 만들 수 없어 그대로 실어 보낸다 */
  const malformed = (config: Record<string, unknown>) => createChart({ id: 1, config: config as never });
  const box = (name: string) => screen.getByRole('checkbox', { name });

  it('yAxis 가 없는 차트도 「쿼리 실행」 뒤 축 설정이 보이고, Y축을 골라 저장할 수 있다', async () => {
    const update = captureRequests('PUT', '/analytics/charts/1', () => createChart({ id: 1 }));
    const { user } = renderBuilder('/analytics/charts/1', [update.handler], { chart: malformed({ xAxis: 'region' }), result: RESULT });
    await user.click(await screen.findByRole('button', { name: '쿼리 실행' }));
    await screen.findAllByText(/행 로드됨/);

    expect(screen.queryByText(PAGE_ERROR)).not.toBeInTheDocument();
    expect(box('amount')).not.toBeChecked();
    await user.click(box('amount'));
    expect(box('amount')).toBeChecked();
    await waitFor(() => expect(document.querySelectorAll('.recharts-surface').length).toBeGreaterThan(0));

    await saveExisting(user);
    await waitFor(() => expect(update.calls).toHaveLength(1));
    expect(update.calls[0].body).toMatchObject({ config: { xAxis: 'region', yAxis: ['amount'] } });
  });

  it('yAxis 가 문자열로 저장된 차트는 그 컬럼만 체크된 채 열리고, 다른 컬럼을 더할 수 있다', async () => {
    const { user } = renderBuilder('/analytics/charts/1', [], { chart: malformed({ xAxis: 'region', yAxis: 'amount' }), result: RESULT });
    await user.click(await screen.findByRole('button', { name: '쿼리 실행' }));
    await screen.findAllByText(/행 로드됨/);

    expect(box('amount')).toBeChecked();
    expect(box('total')).not.toBeChecked();
    await user.click(box('total'));
    expect(box('total')).toBeChecked();
    expect(box('amount')).toBeChecked();
    expect(screen.queryByText(PAGE_ERROR)).not.toBeInTheDocument();
  });

  it('서버가 잘못된 config 를 400 으로 거절하면 그 사유를 보인다', async () => {
    // 축은 결과에 있는 컬럼으로 — 없으면 화면의 「없는 컬럼」 검사가 저장 전에 막아 서버까지 가지 않는다
    const reject = http.put(API + '/analytics/charts/1', () =>
      HttpResponse.json({ status: 400, error: 'Bad Request', message: '차트 설정 yAxis 은(는) 문자열 목록(배열)이어야 합니다.' }, { status: 400 }),
    );
    const { user } = renderBuilder('/analytics/charts/1', [reject], {
      chart: createChart({ id: 1, config: { xAxis: 'region', yAxis: ['amount'] } }),
      result: RESULT,
    });
    await user.click(await screen.findByRole('button', { name: '쿼리 실행' }));
    await screen.findAllByText(/행 로드됨/);
    await saveExisting(user);
    expect(await screen.findByText('차트 설정 yAxis 은(는) 문자열 목록(배열)이어야 합니다.')).toBeInTheDocument();
  });
});

// ───────────────────────── 데이터 잘림 안내 (chart-truncated-notice) ─────────────────────────

describe('차트 데이터 잘림 안내 — 차트 빌더 (WD-320)', () => {
  it('저장 쿼리 결과가 잘리면 「상위 N행」으로 안내하고, 다시 실행해 잘리지 않으면 안내하지 않는다', async () => {
    const ROWS: Row[] = [
      { label: '항목 1', v: 7 },
      { label: '항목 2', v: 1 },
      { label: '항목 3', v: 8 },
    ];
    // 첫 실행은 잘린 결과, 두 번째 실행은 전부인 결과를 돌려준다(같은 쿼리를 다시 실행해 안내가 사라지는지 본다)
    let call = 0;
    const execute = http.post(API + '/analytics/queries/:id/execute', () => {
      call += 1;
      return HttpResponse.json(result(['label', 'v'], ROWS, { totalRows: 3, truncated: call === 1 }));
    });
    const { user } = renderBuilder('/analytics/charts/new', [execute]);
    await chooseOption(user, await screen.findByRole('combobox', { name: '저장된 쿼리' }), '저장 쿼리 1');
    // 실행 뒤 버튼이 다시 그려질 수 있어 매번 새로 찾는다
    const run = () => screen.getByRole('button', { name: '쿼리 실행' });

    // 1) 잘린 결과 — 로드 요약·미리보기 기준 모두 「상위 3행」
    await user.click(run());
    const summary = () => screen.getByText(/^2개 컬럼, .*행 로드됨/);
    const basis = () => screen.getByText(/^(상위 )?3행 기준$/);
    await waitFor(() => expect(summary().textContent).toBe('2개 컬럼, 상위 3개 행 로드됨 (행 상한 — 결과가 더 있을 수 있음)'));
    expect(basis().textContent).toBe('상위 3행 기준');

    // 2) 다시 실행해 결과가 전부면 잘림 안내가 사라진다(이전 상태가 남지 않음)
    await waitFor(() => expect(run()).toBeEnabled());
    await user.click(run());
    await waitFor(() => expect(summary().textContent).toBe('2개 컬럼, 3개 행 로드됨'));
    expect(basis().textContent).toBe('3행 기준');
    expect(call).toBe(2);
  });
});

// ───────────────────────── 범례 접근성 (chart-legend-a11y) ─────────────────────────

describe('차트 범례 접근성 (WD-414)', () => {
  // 레이더는 계열이 둘 이상일 때만 범례를 그려 자동 설정에 따라 달라지므로 뺀다 — 같은 Legend 기본 렌더러를 쓴다
  it.each(['막대 차트', '선 차트', '영역 차트', '파이 차트', '산점도'])('%s 범례 아이콘이 계열 이름으로 읽힌다', async (type) => {
    const { user } = renderBuilder('/analytics/charts/new', [], {
      result: result(['region', 'amount', 'cnt'], [
        { region: '서울', amount: 10, cnt: 3 },
        { region: '부산', amount: 20, cnt: 5 },
      ]),
    });
    await pickAndRun(user, '3개 컬럼, 2개 행 로드됨');
    await user.click(typeButton(type));
    await waitFor(() => expect(document.querySelectorAll('.recharts-legend-wrapper svg.recharts-surface').length).toBeGreaterThan(0));
    const icons = Array.from(document.querySelectorAll('.recharts-legend-wrapper svg.recharts-surface'));
    const labels = icons.map((el) => el.getAttribute('aria-label') ?? '');
    for (const label of labels) expect(label).not.toContain('[object Object]');
    // 계열 이름(또는 파이의 항목 이름)이 아이콘 이름에 들어 있다
    const texts = Array.from(document.querySelectorAll('.recharts-legend-wrapper .recharts-legend-item-text')).map((e) => e.textContent);
    expect(labels.map((l) => l.replace(/ legend icon$/, ''))).toEqual(texts);
  });
});

// ───────────────────────── figure 이름·값 표 (chart-a11y-figure 의 차트 빌더 쪽) ─────────────────────────

describe('차트 접근 이름·값 대체 표 — 차트 빌더 (WD-826)', () => {
  const RESULT = result(['region', 'amount'], [
    { region: '서울', amount: 10 },
    { region: '부산', amount: 20 },
  ]);
  /** figure 안 표에 값이 있고, 시각 차트는 aria-hidden 조상 아래에 있으며 그 안에 Tab 정지점이 없다 */
  async function expectFigureContent(name: string) {
    const figure = await screen.findByRole('figure', { name });
    const table = within(figure).getByRole('table');
    for (const cell of ['10', '20', '서울']) expect(within(table).getByRole('cell', { name: cell })).toBeInTheDocument();
    const svg = figure.querySelector('.recharts-wrapper > svg.recharts-surface');
    expect(svg).not.toBeNull();
    expect(svg!.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(svg).not.toHaveAttribute('tabindex');
    expect(figure.querySelectorAll('svg[role="application"]')).toHaveLength(0);
  }

  it('차트 편집 미리보기가 이름 있는 figure 와 값 표를 갖는다 (높이 유지는 E2E @layout)', async () => {
    const { user } = renderBuilder('/analytics/charts/new', [], { result: RESULT });
    await pickAndRun(user, '2개 컬럼, 2개 행 로드됨');
    // 실행하면 차트 종류가 자동 추천되므로 막대로 고정한다. 저장 전 새 차트는 이름이 없어 축 정보 자동 이름을 쓴다.
    await user.click(typeButton('막대 차트'));
    await expectFigureContent('막대 차트: region별 amount');
  });

  it('기존 차트를 열면 저장된 이름이 figure 이름에 들어간다', async () => {
    const { user } = renderBuilder('/analytics/charts/1', [], {
      chart: createChart({ id: 1, name: '지역별 금액', chartType: 'BAR', config: { xAxis: 'region', yAxis: ['amount'] } }),
      result: RESULT,
    });
    await user.click(await screen.findByRole('button', { name: '쿼리 실행' }));
    await expectFigureContent('「지역별 금액」 막대 차트');
  });
});

// ───────────────────────── 막대·워터폴·퍼널 행 상한 (chart-bar-truncation·chart-waterfall-funnel-truncation) ─────────────────────────

describe('차트 빌더 — 많은 행 자르기 안내 (WD-1285·WD-1328)', () => {
  const makeRows = (count: number, withCost = false): Row[] =>
    Array.from({ length: count }, (_, i) => ({ name: 'n' + i, value: i + 1, ...(withCost ? { cost: (i + 1) * 2 } : {}) }));

  /** 쿼리를 실행해 차트 종류·X축 name·Y축을 못박는다 — 실행 뒤 자동 추천이 종류·축을 바꿀 수 있어서다 */
  async function renderBuilderChart(typeLabel: string, rows: Row[], yAxes: string[] = ['value']) {
    const columns = yAxes.includes('cost') ? ['name', 'value', 'cost'] : ['name', 'value'];
    const view = renderBuilder('/analytics/charts/new', [], { result: result(columns, rows) });
    await pickAndRun(view.user, /행 로드됨/);
    await view.user.click(typeButton(typeLabel));
    await chooseOption(view.user, screen.getByRole('combobox', { name: 'X축' }), 'name');
    const yGroup = screen.getByRole('group', { name: 'Y축 (다중 선택)' });
    for (const y of yAxes) {
      const box = within(yGroup).getByRole('checkbox', { name: y });
      if (box.getAttribute('aria-checked') !== 'true') await view.user.click(box);
    }
    // 그린 계열이 yAxes 와 정확히 같아야 모양 수 단언이 뜻을 가진다 — 자동 추천이 켜 둔 다른 컬럼이 남지 않았는지 본다
    for (const col of columns) {
      const box = within(yGroup).getByRole('checkbox', { name: col });
      if (yAxes.includes(col)) expect(box).toBeChecked();
      else expect(box).not.toBeChecked();
    }
    return view;
  }
  /**
   * 그린 첫 막대·마지막 막대가 결과 앞 100행의 처음(n0)·끝(n99)인지 막대가 가진 데이터 이름(recharts 가 막대 path 의 name 속성에 싣는 카테고리)으로 확인한다.
   * 막대 수만 세면 뒤 100행(slice(-100))을 그려도 통과하고, X축 눈금은 recharts 가 겹치는 눈금을 건너뛰어(n0 생략) 못 쓴다.
   * E2E 는 같은 것을 hover 툴팁 라벨로 봤다 — happy-dom 에서는 hover 좌표 계산이 없어 같은 데이터를 막대 속성으로 본다.
   */
  const shapeName = (el: Element | null | undefined) => (el?.matches('path') ? el : el?.querySelector('path'))?.getAttribute('name');
  function expectFirstHundredRows(shapes: ArrayLike<Element>, lastName = 'n99') {
    expect(shapeName(shapes[0])).toBe('n0');
    expect(shapeName(shapes[shapes.length - 1])).toBe(lastName);
  }
  /** 워터폴의 양수 막대(fill var(--success)) — 투명 base·음수 계열 사각형과 섞이지 않게 fill 로 거른다 */
  const positiveBars = () => document.querySelectorAll('.recharts-bar-rectangle path[fill="var(--success)"]');
  const bars = () => document.querySelectorAll('.recharts-bar-rectangle');

  describe('막대 앞 100개 (WD-1285)', () => {
    it('1,000행 막대 차트는 막대 100개만 그리고 안내를 보인다', async () => {
      await renderBuilderChart('막대 차트', makeRows(1000));
      await waitFor(() => expect(bars()).toHaveLength(100));
      expect(screen.getByTestId('bar-truncation-notice').textContent).toBe('막대 1,000개 중 앞 100개만 표시');
      expectFirstHundredRows(bars());
    });

    it('계열 2개면 막대 200개, 안내는 한 번', async () => {
      await renderBuilderChart('막대 차트', makeRows(1000, true), ['value', 'cost']);
      await waitFor(() => expect(bars()).toHaveLength(200));
      expect(screen.getAllByTestId('bar-truncation-notice')).toHaveLength(1);
      expectFirstHundredRows(bars());
    });

    it('20행은 안내가 없고 막대 20개', async () => {
      await renderBuilderChart('막대 차트', makeRows(20));
      await waitFor(() => expect(bars()).toHaveLength(20));
      expect(screen.queryByTestId('bar-truncation-notice')).not.toBeInTheDocument();
    });

    it('표 보기로 바꾸면 잘림 안내가 사라지고 고정 높이가 없으며, 그림 보기로 돌아오면 안내가 다시 보인다 (WD-1385)', async () => {
      const { user } = await renderBuilderChart('막대 차트', makeRows(1000));
      const notice = () => screen.queryByTestId('bar-truncation-notice');
      await waitFor(() => expect(notice()?.textContent).toBe('막대 1,000개 중 앞 100개만 표시'));

      // 표 보기 — 막대가 화면에 없고 표 캡션이 잘림을 이미 알리므로(표는 최대 100행) 막대 잘림 안내는 사라져야 한다
      await user.click(screen.getByRole('button', { name: '표로 보기' }));
      expect(notice()).toBeNull();
      const fig = screen.getByTestId('chart-figure');
      const region = within(fig).getByRole('region');
      // 표 캡션이 잘림을 대신 알린다
      expect(region.querySelector('caption')?.textContent).toContain('전체 1,000행 중 처음 100행');
      // BarChartView 루트에 고정 height 인라인 스타일이 없어야 한다 (WD-1385) — 표 아래 빈칸의 실제 크기는 E2E @layout
      expect(within(fig).getByTestId('bar-chart-root').getAttribute('style') ?? '').not.toContain('height');

      // 그림 보기로 복귀
      await user.click(screen.getByRole('button', { name: '표로 보기' }));
      await waitFor(() => expect(notice()?.textContent).toBe('막대 1,000개 중 앞 100개만 표시'));
      await waitFor(() => expect(bars()).toHaveLength(100));
    });
  });

  describe('워터폴 앞 100개 (WD-1328)', () => {
    it('1,000행 워터폴은 막대 100개만 그리고 안내를 보인다', async () => {
      await renderBuilderChart('폭포 차트', makeRows(1000));
      await waitFor(() => expect(positiveBars()).toHaveLength(100));
      expect(screen.getByTestId('waterfall-truncation-notice').textContent).toBe('단계 1,000개 중 앞 100개만 표시');
      expectFirstHundredRows(positiveBars());
    });

    it('100행 워터폴은 안내가 없다', async () => {
      await renderBuilderChart('폭포 차트', makeRows(100));
      await waitFor(() => expect(positiveBars()).toHaveLength(100));
      expect(screen.queryByTestId('waterfall-truncation-notice')).not.toBeInTheDocument();
    });

    it('누적이 넘치는 워터폴은 넘침 안내만 보인다', async () => {
      // 앞 100행 안에 1e308 두 개 — 누적이 Infinity 가 된다
      await renderBuilderChart('폭포 차트', makeRows(1000).map((r, i) => (i < 2 ? { ...r, value: 1e308 } : r)));
      expect(await screen.findByTestId('waterfall-overflow-notice')).toBeInTheDocument();
      expect(screen.queryByTestId('waterfall-truncation-notice')).not.toBeInTheDocument();
    });

    it('앞 100행 뒤에서만 누적이 넘쳐도 넘침 안내만 보인다', async () => {
      // 그리지 않는 뒤쪽(500·501번째) 행에서 누적이 Infinity 가 된다 — 넘침 판정은 대체 표처럼 전체 행 기준이라
      // 그림 대신 넘침 안내만 보여야 그림과 「표」 보기·대체 표가 어긋나지 않는다
      await renderBuilderChart('폭포 차트', makeRows(1000).map((r, i) => (i === 500 || i === 501 ? { ...r, value: 1e308 } : r)));
      expect(await screen.findByTestId('waterfall-overflow-notice')).toBeInTheDocument();
      expect(screen.queryByTestId('waterfall-truncation-notice')).not.toBeInTheDocument();
      expect(positiveBars()).toHaveLength(0);
    });
  });

  describe('퍼널 앞 20단계 (WD-1328)', () => {
    /** 단계 라벨(「이름: 값」) 글자 */
    const stepLabels = () =>
      Array.from(document.querySelectorAll('svg text')).filter((t) => /^n\d+: /.test(t.textContent ?? '')).map((t) => t.textContent);

    it('1,000행 퍼널은 단계 20개만 그리고 안내를 보인다', async () => {
      await renderBuilderChart('퍼널', makeRows(1000));
      await waitFor(() => expect(document.querySelectorAll('.recharts-funnel-trapezoid')).toHaveLength(20));
      expect(screen.getByTestId('funnel-truncation-notice').textContent).toBe('단계 1,000개 중 앞 20개만 표시');
      // LabelList 텍스트(「이름: 값」)의 처음·끝이 앞 20행의 n0·n19 인지 확인한다(라벨이 겹치지 않는 간격은 E2E @layout)
      await waitFor(() => expect(stepLabels()).toHaveLength(20));
      expect(stepLabels()[0]).toBe('n0: 1');
      expect(stepLabels()[19]).toBe('n19: 20');
    });

    it('20행 퍼널은 안내가 없다', async () => {
      await renderBuilderChart('퍼널', makeRows(20));
      await waitFor(() => expect(document.querySelectorAll('.recharts-funnel-trapezoid')).toHaveLength(20));
      expect(screen.queryByTestId('funnel-truncation-notice')).not.toBeInTheDocument();
    });
  });

  /**
   * 표 보기 전환 (WD-1328 리뷰 후속) — 표로 보기에서는 그림의 잘림 안내와 고정 높이가 사라지고, 그림 보기로 돌아오면 다시 보인다.
   * 워터폴은 표 캡션(표 상한 100 = 워터폴 상한 100)이 잘림을 알리고, 퍼널은 표가 20단계 상한 없이 최대 100행을 보여
   * 그림의 「앞 20개」 안내가 표와 맞지 않는다 — 두 차트가 같은 흐름이라 한 표로 돌린다.
   */
  it.each([
    { typeLabel: '폭포 차트', noticeId: 'waterfall-truncation-notice', noticeText: '단계 1,000개 중 앞 100개만 표시', rootId: 'waterfall-chart-root', shapes: () => positiveBars(), shapeCount: 100 },
    { typeLabel: '퍼널', noticeId: 'funnel-truncation-notice', noticeText: '단계 1,000개 중 앞 20개만 표시', rootId: 'funnel-chart-root', shapes: () => document.querySelectorAll('.recharts-funnel-trapezoid'), shapeCount: 20 },
  ])('$typeLabel — 표 보기로 바꾸면 잘림 안내와 고정 높이가 사라지고, 그림 보기로 돌아오면 안내가 다시 보인다', async (c) => {
    const { user } = await renderBuilderChart(c.typeLabel, makeRows(1000));
    const notice = () => screen.queryByTestId(c.noticeId);
    await waitFor(() => expect(notice()?.textContent).toBe(c.noticeText));
    await user.click(screen.getByRole('button', { name: '표로 보기' }));
    expect(notice()).toBeNull();
    const fig = screen.getByTestId('chart-figure');
    expect(within(fig).getByTestId(c.rootId).getAttribute('style') ?? '').not.toContain('height');
    // 표 캡션이 표 상한(100행)으로 잘렸음을 알린다
    expect(within(fig).getByRole('region').querySelector('caption')?.textContent).toContain('전체 1,000행 중 처음 100행');
    // 그림 보기로 돌아오면 안내와 그린 모양 수가 다시 보인다
    await user.click(screen.getByRole('button', { name: '표로 보기' }));
    await waitFor(() => expect(notice()?.textContent).toBe(c.noticeText));
    await waitFor(() => expect(c.shapes()).toHaveLength(c.shapeCount));
  });
});

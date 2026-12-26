/**
 * 행 추가·편집 대화상자 시험 (WD-1436) — e2e/pages/data/dataset-row-crud.spec.ts·row-varchar-default-length.spec.ts 에서 옮겼다.
 *
 * 화면은 데이터 탭(DatasetDataTab)이다 — 툴바의 「행 추가」와 행 더블클릭이 두 대화상자를 여는 실제 진입점이라서,
 * 대화상자만 따로 그리지 않고 탭 위에서 연다. 가상화 표는 happy-dom 에서 행을 그리지 못해 stubVirtualizerSize 로 크기만 돌린다
 * (크기·위치 단언은 하지 않는다).
 *
 * 남긴 E2E(브라우저가 필요한 것): 대화상자 overscroll-contain(@layout), 키보드로 수정 창 열고 닫기·초점 복귀(@input),
 * 표 폭·체크박스 열 가림(@layout), 날짜 칸 클릭 뒤 Tab 으로 지나가기(@input·브라우저가 날짜 입력을 비우는 동작).
 *
 * 묶음:
 * - 행 추가/편집 payload — 입력 문자열이 타입별로 어떻게 전송되는지(숫자는 문자열 그대로, 비운 NULL 허용 칸은 null)
 * - NULL 허용·NOT NULL 숫자 칸 검증, BOOLEAN 세 상태, GEOMETRY(GeoJSON) 검증, 사용자 정의 PK
 * - 날짜·시각 값 보존(#772) — 바뀐 칸만 전송
 * - 숫자 자릿수·글자 수 한도(WD-98), 길이 미지정 VARCHAR 의 저장소 기본 길이(WD-659)
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createColumn, createDatasetDetail } from '../../../../e2e/factories/dataset.factory';
import { API, captureRequests, expectNoRequest, expectQueriesSettled, findToast, renderDataTabScreen, stubVirtualizerSize } from '../dataTest.test-helpers';


let restoreSize: () => void;
beforeEach(() => {
  restoreSize = stubVirtualizerSize();
});
afterEach(() => {
  restoreSize();
});

/** 입력 칸을 id 로 잡는다 — 행 폼은 add-/edit- 접두사 id 를 쓴다 */
function field(id: string): HTMLInputElement {
  const el = document.querySelector<HTMLInputElement>(`#${id}`);
  if (!el) throw new Error(`#${id} 칸이 없다`);
  return el;
}

/** 칸 값을 한 번에 바꾼다(Playwright fill 과 같은 — 글자별 입력 이벤트 없이 값 하나로 input 이벤트) */
function fill(id: string, value: string) {
  fireEvent.change(field(id), { target: { value } });
}

/** 열려 있는 대화상자 */
const dialog = () => screen.getByRole('dialog');

/** 툴바의 「행 추가」로 대화상자를 연다 — 0행이면 빈 상태 액션도 같은 이름이라 첫 번째(툴바)를 누른다 */
async function openAddRow(user: UserEvent) {
  const buttons = await screen.findAllByRole('button', { name: /행 추가/ });
  await user.click(buttons[0]);
  await screen.findByRole('heading', { name: '행 추가' });
}

/** 행의 셀을 더블클릭해 편집 대화상자를 연다 */
async function openEditRow(user: UserEvent, cellText: string, rowId = 1) {
  await user.dblClick(await screen.findByRole('cell', { name: cellText }));
  await screen.findByRole('heading', { name: new RegExp(`행 편집 \\(ID: ${rowId}\\)`) });
}

/** 대화상자 제출 버튼 */
const submit = (name: '추가' | '저장') => within(dialog()).getByRole('button', { name });

// ─── 기본 데이터셋: id(PK)·name(NOT NULL)·amount(INTEGER NULL)·price(DECIMAL NULL) ───
const basicDataset = createDatasetDetail({
  id: 1,
  rowCount: 2,
  columns: [
    createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true }),
    createColumn({ id: 2, columnName: 'name', displayName: '이름', dataType: 'TEXT', isPrimaryKey: false, isNullable: false, columnOrder: 1 }),
    createColumn({ id: 3, columnName: 'amount', displayName: '금액', dataType: 'INTEGER', isPrimaryKey: false, isNullable: true, columnOrder: 2 }),
    createColumn({ id: 4, columnName: 'price', displayName: '가격', dataType: 'DECIMAL', isPrimaryKey: false, isNullable: true, columnOrder: 3 }),
  ],
});
const basicRows = [
  { id: 1, name: 'Alice', amount: 10, price: 12.5 },
  { id: 2, name: 'Bob', amount: 20, price: 20.75 },
];

describe('행 추가 (POST /data/rows)', () => {
  it('입력한 값이 문자열 그대로 payload 에 실리고 PK 칸에 「기본 키」 표시가 붙는다', async () => {
    const post = captureRequests('post', '/datasets/1/data/rows', () => HttpResponse.json({ id: 3 }));
    const { user } = renderDataTabScreen(basicDataset, basicRows, { handlers: [post.handler] });
    await openAddRow(user);

    // (#673) PK(id) 컬럼도 자동생성 옵션이 없으므로 입력 필드로 노출되고 "(기본 키)" 표시가 붙는다
    expect(document.querySelector('label[for="add-id"]')).toHaveTextContent('기본 키');
    fill('add-id', '3');
    fill('add-name', 'Carol');
    fill('add-amount', '30');
    await user.click(submit('추가'));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    // (WD-98) INTEGER 는 입력 문자열 그대로 보낸다(JS 숫자는 2^53 초과 정수를 깎는다)
    expect((post.calls[0].body as { data: unknown }).data).toMatchObject({ id: '3', name: 'Carol', amount: '30' });
  });

  it('필수(NOT NULL) 칸을 비우고 제출하면 대화상자가 남고 요청이 나가지 않는다', async () => {
    const post = captureRequests('post', '/datasets/1/data/rows');
    const { user } = renderDataTabScreen(basicDataset, basicRows, { handlers: [post.handler] });
    await openAddRow(user);

    await user.click(submit('추가'));

    // 성공하면 자동으로 닫히므로 남아 있는 것이 검증 실패의 증거다 — 늦은 요청까지 기다려 0건을 본다
    expect(dialog()).toBeInTheDocument();
    await expectNoRequest(post.calls);
    expect(dialog()).toBeInTheDocument();
  });
});

describe('행 편집 (PUT /data/rows/:id)', () => {
  it('행 더블클릭으로 편집 창이 기본값과 함께 열리고, 바꾼 값이 PUT 으로 간다', async () => {
    const put = captureRequests('put', '/datasets/1/data/rows/1', () => HttpResponse.json({ id: 1 }));
    const { user } = renderDataTabScreen(basicDataset, basicRows, { handlers: [put.handler] });
    await openEditRow(user, 'Alice');

    expect(field('edit-name')).toHaveValue('Alice');
    expect(field('edit-amount')).toHaveValue('10');
    fill('edit-name', 'Alice Updated');
    fill('edit-amount', '99');
    await user.click(submit('저장'));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { data: unknown }).data).toMatchObject({ name: 'Alice Updated', amount: '99' });
  });

  it('Escape 로 편집 창이 닫힌다', async () => {
    const { user } = renderDataTabScreen(basicDataset, basicRows);
    await openEditRow(user, 'Alice');

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('(#674) NULL 허용 INTEGER/DECIMAL 칸을 비우고 저장하면 0 이 아닌 null 로 전송된다', async () => {
    const put = captureRequests('put', '/datasets/1/data/rows/1', () => HttpResponse.json({ id: 1 }));
    const { user } = renderDataTabScreen(basicDataset, basicRows, { handlers: [put.handler] });
    await openEditRow(user, 'Alice');
    expect(field('edit-amount')).toHaveValue('10');
    expect(field('edit-price')).toHaveValue('12.5');

    fill('edit-amount', '');
    fill('edit-price', '');
    await user.click(submit('저장'));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    const data = (put.calls[0].body as { data: Record<string, unknown> }).data;
    expect(data.amount).toBeNull();
    expect(data.price).toBeNull();
    // falsy-0 함정에 빠지면 0 이 전송된다
    expect(data.amount).not.toBe(0);
    expect(data.price).not.toBe(0);
    // 저장 자체는 정상 완료되어야 한다
    expect(await screen.findByText('행이 수정되었습니다.')).toBeInTheDocument();
  });

  it('(WD-906) NULL 허용 INTEGER/DECIMAL 칸에 공백만 남기고 저장하면 형식 오류 없이 null 로 전송된다', async () => {
    const put = captureRequests('put', '/datasets/1/data/rows/1', () => HttpResponse.json({ id: 1 }));
    const { user } = renderDataTabScreen(basicDataset, basicRows, { handlers: [put.handler] });
    await openEditRow(user, 'Alice');

    fill('edit-amount', '   ');
    fill('edit-price', '  ');
    await user.click(submit('저장'));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    const data = (put.calls[0].body as { data: Record<string, unknown> }).data;
    expect(data.amount).toBeNull();
    expect(data.price).toBeNull();
  });

  it('(#674) NOT NULL INTEGER/DECIMAL 칸을 비우고 저장하면 유효성 오류가 뜨고 요청이 나가지 않는다', async () => {
    // nullable 스키마 수정(z.preprocess)이 NOT NULL 숫자 칸의 필수 검증까지 깨뜨리지 않는지 — 빈 문자열은 여전히 검증 실패해야 한다
    const notNullDataset = createDatasetDetail({
      id: 8,
      rowCount: 1,
      columns: [
        createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true }),
        createColumn({ id: 2, columnName: 'score', displayName: '점수', dataType: 'INTEGER', isPrimaryKey: false, isNullable: false, columnOrder: 1 }),
        createColumn({ id: 3, columnName: 'ratio', displayName: '비율', dataType: 'DECIMAL', isPrimaryKey: false, isNullable: false, columnOrder: 2 }),
      ],
    });
    const put = captureRequests('put', '/datasets/8/data/rows/1');
    const { user } = renderDataTabScreen(notNullDataset, [{ id: 1, score: 90, ratio: 1.5 }], { handlers: [put.handler] });
    await openEditRow(user, '90');

    fill('edit-score', '');
    fill('edit-ratio', '');
    await user.click(submit('저장'));

    // 칸 오류가 보이면 검증이 끝난 것이다 — 그 뒤에도 PUT 이 나가지 않아야 한다(falsy-0 이면 0 으로 "유효"해져 호출된다)
    await waitFor(() => expect(document.querySelector('#edit-score-error')).not.toBeNull());
    expect(dialog()).toBeInTheDocument();
    await expectNoRequest(put.calls);
  });

  it.each([
    ['INTEGER', 'amount', '1e'],
    ['DECIMAL', 'price', '-'],
  ] as const)(
    '(WD-906) NULL 허용 %s 칸에 %s 를 치면(%s) 형식 오류가 보이고 저장 요청이 가지 않는다',
    async (_label, name, text) => {
      // type=number 칸은 덜 된 숫자를 브라우저가 빈 값으로 돌려줘 조용히 null 로 저장됐다 — 지금은 text 칸이라 원문이 검사로 간다
      const put = captureRequests('put', '/datasets/1/data/rows/1');
      const { user } = renderDataTabScreen(basicDataset, basicRows, { handlers: [put.handler] });
      await openEditRow(user, 'Alice');

      fill(`edit-${name}`, text);
      expect(field(`edit-${name}`)).toHaveValue(text);
      await user.click(submit('저장'));

      await waitFor(() => expect(document.querySelector(`#edit-${name}-error`)).toHaveTextContent('숫자를 입력하세요.'));
      expect(dialog()).toBeInTheDocument();
      await expectNoRequest(put.calls);
    },
  );

  /**
   * 행 조회와 실패하는 PUT 을 붙잡는다 (WD-1996) — 행 조회는 PUT 이 나간 뒤에는 Alice 가 지워진 서버 상태(Bob 만)를 돌려준다.
   */
  function captureFailingUpdate(status: number, message: string) {
    const put = captureRequests('put', '/datasets/1/data/rows/1', () => HttpResponse.json({ status, message }, { status }));
    const get = captureRequests('get', '/datasets/1/data', () => {
      const rows = put.calls.length > 0 ? basicRows.slice(1) : basicRows;
      return HttpResponse.json({ columns: basicDataset.columns, rows, page: 0, size: 50, totalElements: rows.length, totalPages: 1 });
    });
    return { put, get };
  }

  it('(WD-1996) 다른 곳에서 지운 행을 저장하면(404) 안내와 함께 표를 다시 읽어 그 행이 사라지고, 창의 입력값은 남는다', async () => {
    const message = '행을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.';
    const { put, get } = captureFailingUpdate(404, message);
    const { user } = renderDataTabScreen(basicDataset, basicRows, { handlers: [put.handler, get.handler] });
    await openEditRow(user, 'Alice');

    fill('edit-name', 'Alice Updated');
    await user.click(submit('저장'));

    await findToast(message);
    await waitFor(() => expect(screen.queryByText('Alice')).not.toBeInTheDocument());
    expect(screen.getByText('Bob')).toBeInTheDocument();
    expect(screen.getByText('데이터 (1행)')).toBeInTheDocument();
    expect(dialog()).toBeInTheDocument();
    expect(field('edit-name')).toHaveValue('Alice Updated');
  });

  it('(WD-1996) 선택해 둔 행이 다른 곳에서 지워졌으면(404) 선택에서도 빠진다', async () => {
    const { put, get } = captureFailingUpdate(404, '행을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.');
    const { user } = renderDataTabScreen(basicDataset, basicRows, { handlers: [put.handler, get.handler] });
    await screen.findByText('Alice');
    await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));
    expect(screen.getByRole('checkbox', { name: '행 1 선택' })).toBeChecked();
    await openEditRow(user, 'Alice');

    fill('edit-name', 'Alice Updated');
    await user.click(submit('저장'));
    await waitFor(() => expect(screen.queryByText('Alice')).not.toBeInTheDocument());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // 선택이 남으면 개수만 맞아 Bob 을 고르지 않았는데도 머리글 「전체 선택」이 켜진다
    expect(screen.getByText('Bob')).toBeInTheDocument();
    for (const box of screen.getAllByRole('checkbox')) expect(box).not.toBeChecked();
  });

  it('(WD-1996) 404 가 아닌 실패(500)는 표를 다시 읽지 않는다', async () => {
    const { put, get } = captureFailingUpdate(500, '서버 오류');
    const { user } = renderDataTabScreen(basicDataset, basicRows, { handlers: [put.handler, get.handler] });
    await openEditRow(user, 'Alice');
    const before = get.calls.length;

    fill('edit-name', 'Alice Updated');
    await user.click(submit('저장'));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    await findToast('서버 오류');
    await expectNoRequest(() => get.calls.slice(before));
    expect(screen.getByText('Alice')).toBeInTheDocument();
  });
});

describe('BOOLEAN 컬럼 (#670)', () => {
  /** id(PK)·is_active(BOOLEAN)·label(TEXT NOT NULL) — is_active 의 NULL 허용 여부만 바꾼다 */
  const boolDataset = (id: number, nullable: boolean) =>
    createDatasetDetail({
      id,
      rowCount: 0,
      columns: [
        createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true }),
        createColumn({ id: 2, columnName: 'is_active', displayName: '활성화', dataType: 'BOOLEAN', isPrimaryKey: false, isNullable: nullable, columnOrder: 1 }),
        createColumn({ id: 3, columnName: 'label', displayName: '라벨', dataType: 'TEXT', isPrimaryKey: false, isNullable: false, columnOrder: 2 }),
      ],
    });

  it('NULL 허용 BOOLEAN 은 tri-state Select 이고 「예」를 고르면 true 가 전송된다', async () => {
    const post = captureRequests('post', '/datasets/2/data/rows', () => HttpResponse.json({ id: 1 }));
    const { user } = renderDataTabScreen(boolDataset(2, true), [], { handlers: [post.handler] });
    await openAddRow(user);
    fill('add-id', '1');

    // 기본값은 "(비어있음)" = NULL — "예"를 고르면 true 로 바뀐다
    expect(field('add-is_active')).toHaveTextContent('(비어있음)');
    await user.click(field('add-is_active'));
    await user.click(await screen.findByRole('option', { name: '예' }));
    fill('add-label', '테스트');
    await user.click(submit('추가'));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    const data = (post.calls[0].body as { data: Record<string, unknown> }).data;
    expect(data.is_active).toBe(true);
    expect(data.label).toBe('테스트');
  });

  it('NULL 허용 BOOLEAN 을 고르지 않고 추가하면 null 로 전송된다', async () => {
    const post = captureRequests('post', '/datasets/4/data/rows', () => HttpResponse.json({ id: 1 }));
    const { user } = renderDataTabScreen(boolDataset(4, true), [], { handlers: [post.handler] });
    await openAddRow(user);
    fill('add-id', '1');

    expect(field('add-is_active')).toHaveTextContent('(비어있음)');
    fill('add-label', '테스트');
    await user.click(submit('추가'));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect((post.calls[0].body as { data: Record<string, unknown> }).data.is_active).toBeNull();
  });

  it('NULL 인 NULL 허용 BOOLEAN 행을 편집 창에서 그대로 저장하면 NULL 이 유지된다', async () => {
    const put = captureRequests('put', '/datasets/5/data/rows/1', () => HttpResponse.json({ id: 1 }));
    const { user } = renderDataTabScreen(boolDataset(5, true), [{ id: 1, is_active: null, label: '기존값' }], { handlers: [put.handler] });
    await openEditRow(user, '기존값');

    // 기존 값이 NULL 이었으므로 "(비어있음)" — false 로 왜곡되면 안 된다
    expect(field('edit-is_active')).toHaveTextContent('(비어있음)');
    await user.click(submit('저장'));

    // (#772) 바뀐 칸만 전송한다 — 아무것도 안 바꿨으니 빈 객체(false 로 왜곡된 값이 가지 않는다)
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { data: unknown }).data).toEqual({});
  });

  it('NOT NULL BOOLEAN 은 이진 Switch 로 동작해 켜면 true 가 전송된다', async () => {
    const post = captureRequests('post', '/datasets/6/data/rows', () => HttpResponse.json({ id: 1 }));
    const { user } = renderDataTabScreen(boolDataset(6, false), [], { handlers: [post.handler] });
    await openAddRow(user);
    fill('add-id', '1');

    // Select 가 아니라 Switch — 기본값 false
    expect(field('add-is_active')).toHaveAttribute('role', 'switch');
    await user.click(field('add-is_active'));
    fill('add-label', '테스트');
    await user.click(submit('추가'));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect((post.calls[0].body as { data: Record<string, unknown> }).data.is_active).toBe(true);
  });
});

describe('GEOMETRY 컬럼', () => {
  const geoDataset = createDatasetDetail({
    id: 3,
    rowCount: 0,
    columns: [
      createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true }),
      createColumn({ id: 2, columnName: 'label', displayName: '이름', dataType: 'TEXT', isPrimaryKey: false, isNullable: false, columnOrder: 1 }),
      createColumn({ id: 3, columnName: 'geom', displayName: '위치 (지오메트리)', dataType: 'GEOMETRY', isPrimaryKey: false, isNullable: true, columnOrder: 2 }),
    ],
  });
  const POINT = '{"type":"Point","coordinates":[126.97,37.56]}';

  it('GeoJSON 이 아닌 값은 클라이언트 오류를 보이고 서버로 보내지 않는다', async () => {
    const post = captureRequests('post', '/datasets/3/data/rows');
    const { user } = renderDataTabScreen(geoDataset, [], { handlers: [post.handler] });
    await openAddRow(user);
    fill('add-id', '1');
    fill('add-label', '테스트');
    fill('add-geom', '잘못된값');
    await user.click(submit('추가'));

    expect(await screen.findByText('GeoJSON 형식으로 입력하세요', { exact: false })).toBeInTheDocument();
    expect(dialog()).toBeInTheDocument();
    await expectNoRequest(post.calls);
  });

  it('유효한 GeoJSON Point 는 그대로 제출된다', async () => {
    const post = captureRequests('post', '/datasets/3/data/rows', () => HttpResponse.json({ id: 1 }));
    const { user } = renderDataTabScreen(geoDataset, [], { handlers: [post.handler] });
    await openAddRow(user);
    fill('add-id', '1');
    fill('add-label', '테스트');
    fill('add-geom', POINT);
    await user.click(submit('추가'));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect((post.calls[0].body as { data: unknown }).data).toMatchObject({ id: '1', label: '테스트', geom: POINT });
  });

  it('(WD-201) FeatureCollection 은 한국어 안내로 막고, Feature 는 그대로 제출된다', async () => {
    const onlyGeom = createDatasetDetail({
      id: 3,
      rowCount: 0,
      columns: [
        createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true }),
        createColumn({ id: 3, columnName: 'geom', displayName: '위치 (지오메트리)', dataType: 'GEOMETRY', isPrimaryKey: false, isNullable: true, columnOrder: 1 }),
      ],
    });
    const post = captureRequests('post', '/datasets/3/data/rows', () => HttpResponse.json({ id: 1 }));
    const { user } = renderDataTabScreen(onlyGeom, [], { handlers: [post.handler] });
    await openAddRow(user);
    fill('add-id', '1');

    // FeatureCollection — 한 칸에 위치 하나만 들어가므로 서버와 같은 문구로 막고 POST 를 보내지 않는다
    fill('add-geom', '{"type":"FeatureCollection","features":[]}');
    await user.click(submit('추가'));
    expect(await screen.findByText('FeatureCollection 은 저장할 수 없습니다', { exact: false })).toBeInTheDocument();
    // 오류가 뜬 뒤 늦게 나가는 POST 도 잡도록 잠시 기다려 본다
    await expectNoRequest(post.calls);

    // Feature — 클라이언트는 통과시키고 서버가 안의 geometry 를 꺼내 저장한다
    const feature = '{"type":"Feature","properties":{},"geometry":{"type":"Point","coordinates":[126.97,37.56]}}';
    fill('add-geom', feature);
    await user.click(submit('추가'));

    // 첫 POST 가 Feature 여야 한다 — FeatureCollection 이 먼저 전송됐다면 여기서 드러난다
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect((post.calls[0].body as { data: unknown }).data).toMatchObject({ id: '1', geom: feature });
  });
});

describe('사용자 정의 PK (#672·#673)', () => {
  const pkColumns = [
    createColumn({ id: 1, columnName: 'row_key', displayName: '행 키', dataType: 'INTEGER', isPrimaryKey: true, isNullable: false, columnOrder: 0 }),
    createColumn({ id: 2, columnName: 'label', displayName: '라벨', dataType: 'TEXT', isPrimaryKey: false, isNullable: false, columnOrder: 1 }),
  ];

  it('편집 시 PK 는 읽기 전용으로 값이 보이고, 바꾼 칸만 전송된다', async () => {
    const pkDataset = createDatasetDetail({ id: 7, rowCount: 1, columns: pkColumns });
    const put = captureRequests('put', '/datasets/7/data/rows/1', () => HttpResponse.json({ id: 1 }));
    const { user } = renderDataTabScreen(pkDataset, [{ id: 1, row_key: 42, label: '기존라벨' }], { handlers: [put.handler] });
    await openEditRow(user, '기존라벨');

    // PK 컬럼은 읽기 전용 입력으로 기존 값(42)을 그대로 보여준다
    const pkInput = field('edit-pk-row_key');
    expect(pkInput).toHaveValue('42');
    expect(pkInput).toBeDisabled();
    // 일반 편집 칸과 달리 PK 용 입력 id(#edit-row_key)는 그려지지 않는다
    expect(document.querySelector('#edit-row_key')).toBeNull();

    fill('edit-label', '새라벨');
    await user.click(submit('저장'));

    // (#772) 바뀐 칸(label)만 — PK(row_key)는 페이로드에 없고 서버 부분 업데이트(#672)가 기존 값을 유지한다
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { data: unknown }).data).toEqual({ label: '새라벨' });
  });

  it('행 추가 시 PK 입력 칸이 켜진 채 노출되고 값이 payload 에 실린다', async () => {
    const pkDataset = createDatasetDetail({ id: 8, rowCount: 0, columns: pkColumns });
    const post = captureRequests('post', '/datasets/8/data/rows', () => HttpResponse.json({ id: 1 }));
    const { user } = renderDataTabScreen(pkDataset, [], { handlers: [post.handler] });
    await openAddRow(user);

    expect(field('add-row_key')).toBeEnabled();
    expect(document.querySelector('label[for="add-row_key"]')).toHaveTextContent('기본 키');
    fill('add-label', '새행');
    fill('add-row_key', '99');
    await user.click(submit('추가'));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    const data = (post.calls[0].body as { data: Record<string, unknown> }).data;
    expect(data.row_key).toBe('99');
    expect(data.label).toBe('새행');
  });
});

/**
 * (#772) 행 편집 — DATE/TIMESTAMP 기존 값 보존. vitest 의 TZ 는 Asia/Seoul 로 고정이다(vitest.config env).
 * 날짜 칸을 클릭한 뒤 Tab 으로 지나가기만 하면 브라우저가 칸을 비우던 결함·「infinity」 칸 같은 브라우저 입력 위젯 동작은
 * happy-dom 이 흉내 내지 못해 E2E(@input)에 남겼다.
 */
describe('날짜·시각 값 보존 (#772)', () => {
  const temporalDataset = createDatasetDetail({
    id: 9,
    rowCount: 3,
    columns: [
      createColumn({ id: 1, columnName: 'label', displayName: 'label', dataType: 'TEXT', isPrimaryKey: false, isNullable: true, columnOrder: 0 }),
      createColumn({ id: 2, columnName: 'd', displayName: 'd', dataType: 'DATE', isPrimaryKey: false, isNullable: true, columnOrder: 1 }),
      createColumn({ id: 3, columnName: 'ts', displayName: 'ts', dataType: 'TIMESTAMP', isPrimaryKey: false, isNullable: true, columnOrder: 2 }),
    ],
  });
  // 실제 데이터 탭 API 응답 모양 — 정상 TIMESTAMP 는 오프셋 없는 벽시계(WD-2056), 범위 밖 값은 PG 원문(#769)
  const rows = [
    { id: 1, label: 'n002', d: '2020-01-03', ts: '2020-01-03T10:15:30.5' },
    { id: 3, label: 'bc', d: '0044-03-15 BC', ts: '0044-03-15 10:00:00 BC' },
  ];

  it('정상 TIMESTAMP 행 — 기존 시각이 입력란에 담기고, label 만 바꿔 저장하면 날짜·시각 칸은 전송되지 않는다', async () => {
    const put = captureRequests('put', '/datasets/9/data/rows/1', () => HttpResponse.json({}));
    const { user } = renderDataTabScreen(temporalDataset, rows, { handlers: [put.handler] });
    await openEditRow(user, 'n002');

    // 저장한 벽시계 시각 그대로 — 데이터 탭 셀과 같다
    expect(field('edit-ts').value).toMatch(/^2020-01-03T10:15:30\.50*$/);
    expect(field('edit-d')).toHaveValue('2020-01-03');

    fill('edit-label', 'n002_e');
    await user.click(submit('저장'));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { data: unknown }).data).toEqual({ label: 'n002_e' });
    expect(await screen.findByText('행이 수정되었습니다.')).toBeInTheDocument();
  });

  it('TIMESTAMP 를 직접 바꾸면 오프셋 없는 로컬 날짜시각(서버 LocalDateTime 형식)으로 전송된다', async () => {
    const put = captureRequests('put', '/datasets/9/data/rows/1', () => HttpResponse.json({}));
    const { user } = renderDataTabScreen(temporalDataset, rows, { handlers: [put.handler] });
    await openEditRow(user, 'n002');

    fill('edit-ts', '2021-06-01T09:30');
    await user.click(submit('저장'));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    const data = (put.calls[0].body as { data: Record<string, unknown> }).data;
    expect(Object.keys(data)).toEqual(['ts']);
    expect(data.ts).toMatch(/^2021-06-01T09:30(:00(\.0+)?)?$/);
  });

  it('표·편집 창이 저장한 벽시계 시각을 그대로 보이고, 분만 고치면 초는 보존돼 전송된다 (WD-2056)', async () => {
    const put = captureRequests('put', '/datasets/9/data/rows/1', () => HttpResponse.json({}));
    const { user } = renderDataTabScreen(temporalDataset, [{ id: 1, label: 'wall', d: null, ts: '2026-12-26T09:00:30' }], {
      handlers: [put.handler],
    });
    // 로컬 성분으로 만들어 ICU 의 「오전/AM」 차이와 무관하고, 시간대 밀림은 잡는다
    const shown = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(2026, 11, 26, 9, 0));
    expect(await screen.findByRole('cell', { name: shown })).toBeInTheDocument();
    await openEditRow(user, 'wall');

    expect(field('edit-ts')).toHaveValue('2026-12-26T09:00:30');
    fill('edit-ts', '2026-12-26T09:05:30');
    await user.click(submit('저장'));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { data: unknown }).data).toEqual({ ts: '2026-12-26T09:05:30' });
  });

  it('마이크로초가 있는 시각에서 분만 고치면 마이크로초가 남아 전송된다 (WD-2056)', async () => {
    const put = captureRequests('put', '/datasets/9/data/rows/1', () => HttpResponse.json({}));
    const { user } = renderDataTabScreen(temporalDataset, [{ id: 1, label: 'micro', d: null, ts: '2026-12-26T09:00:30.123456' }], {
      handlers: [put.handler],
    });
    await openEditRow(user, 'micro');

    expect(field('edit-ts')).toHaveValue('2026-12-26T09:00:30.123');
    fill('edit-ts', '2026-12-26T09:05:30.123');
    await user.click(submit('저장'));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { data: unknown }).data).toEqual({ ts: '2026-12-26T09:05:30.123456' });
  });

  it('BC 값 칸은 원문으로 보이고, 사용자가 명시적으로 지운 경우에만 null 로 전송된다', async () => {
    const put = captureRequests('put', '/datasets/9/data/rows/3', () => HttpResponse.json({}));
    const { user } = renderDataTabScreen(temporalDataset, rows, { handlers: [put.handler] });
    await openEditRow(user, 'bc', 3);

    expect(field('edit-d')).toHaveValue('0044-03-15 BC');
    expect(field('edit-ts')).toHaveValue('0044-03-15 10:00:00 BC');

    fill('edit-d', '');
    await user.click(submit('저장'));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { data: unknown }).data).toEqual({ d: null });
  });
});

/**
 * (WD-98) 행 추가·편집의 물리 타입 한도 — DECIMAL=NUMERIC(18,6)(정수부 12자리·소수 6자리), VARCHAR 는 문자 수.
 * 수정 전에는 정수부 13자리가 서버까지 가서 영문 오류로 실패하고, 소수 7자리는 반올림된 다른 값이 저장됐다.
 */
describe('소수 자릿수·글자 수 한도 (WD-98)', () => {
  const limitDataset = createDatasetDetail({
    id: 7,
    rowCount: 1,
    columns: [
      createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true }),
      createColumn({ id: 2, columnName: 'price', displayName: '가격', dataType: 'DECIMAL', isPrimaryKey: false, isNullable: true, columnOrder: 1 }),
      createColumn({ id: 3, columnName: 'code', displayName: '코드', dataType: 'VARCHAR', maxLength: 5, isPrimaryKey: false, isNullable: true, columnOrder: 2 }),
    ],
  });

  /**
   * 데이터 조회 응답 — price 를 JSON 숫자 리터럴 그대로 넣는다. 서버처럼 JSON 숫자로 보내야 브라우저의 double 변환이 재현된다.
   * 행 쓰기(POST·PUT)는 모두 붙잡아 막혀야 할 때 0건인지 본다.
   */
  function setup(priceLiteral = '12.5') {
    const body = JSON.stringify({
      columns: limitDataset.columns,
      rows: [{ id: 1, price: '__PRICE__', code: 'abc' }],
      page: 0,
      size: 50,
      totalElements: 1,
      totalPages: 1,
    }).replace('"__PRICE__"', priceLiteral);
    const post = captureRequests('post', '/datasets/7/data/rows', () => HttpResponse.json({ id: 2, data: {}, createdAt: null }, { status: 201 }));
    const put = captureRequests('put', '/datasets/7/data/rows/1', () => HttpResponse.json({ id: 1, data: {}, createdAt: null }));
    const view = renderDataTabScreen(limitDataset, [], {
      handlers: [
        http.get(`${API}/datasets/7/data`, () => new HttpResponse(body, { headers: { 'Content-Type': 'application/json' } })),
        post.handler,
        put.handler,
      ],
    });
    return { ...view, post, put };
  }

  it.each([
    { value: '12345678901234', message: '정수부는 최대 12자리까지 입력할 수 있습니다.' },
    { value: '0.0000001', message: '소수점 아래는 최대 6자리까지 입력할 수 있습니다.' },
  ])('소수 $value 입력 시 「$message」 안내가 뜨고 요청을 보내지 않는다', async ({ value, message }) => {
    const { user, post, put } = setup();
    await openAddRow(user);
    fill('add-id', '2');

    fill('add-price', value);
    await user.click(submit('추가'));

    expect(await within(dialog()).findByText(message)).toBeInTheDocument();
    expect(screen.queryByText('행이 추가되었습니다.')).not.toBeInTheDocument();
    await expectNoRequest(() => [...post.calls, ...put.calls]);
  });

  it('숫자는 double 로 깎이지 않고 입력 문자열 그대로, 이모지 5자(VARCHAR(5))도 그대로 전송된다', async () => {
    const { user, post, put } = setup();
    await openAddRow(user);

    // JS 숫자로 보내면 9007199254740992 · 123456789012.12346 이 된다
    fill('add-id', '9007199254740993');
    fill('add-price', '123456789012.123456');
    fill('add-code', '😀😀😀😀😀');
    await user.click(submit('추가'));

    expect(await screen.findByText('행이 추가되었습니다.')).toBeInTheDocument();
    expect(post.calls).toHaveLength(1);
    expect(put.calls).toHaveLength(0);
    expect((post.calls[0].body as { data: unknown }).data).toEqual({
      id: '9007199254740993',
      price: '123456789012.123456',
      code: '😀😀😀😀😀',
    });
  });

  it('저장값이 double 표시로 13자리처럼 보여도(999999999999.999999) 손대지 않으면 다른 칸 편집이 저장된다', async () => {
    const { user, post, put } = setup('999999999999.999999');
    await openEditRow(user, 'abc');
    // 브라우저가 JSON 숫자를 double 로 읽어 정수부 13자리로 보인다 — 이 칸은 건드리지 않는다
    expect(field('edit-price')).toHaveValue('1000000000000');

    fill('edit-code', 'xyz');
    await user.click(submit('저장'));

    expect(await screen.findByText('행이 수정되었습니다.')).toBeInTheDocument();
    expect(put.calls).toHaveLength(1);
    expect(post.calls).toHaveLength(0);
    // 손대지 않은 price 는 전송하지 않는다(#772) — 서버 값이 그대로 남는다
    expect((put.calls[0].body as { data: unknown }).data).toEqual({ code: 'xyz' });
  });

  it('행 편집에서도 정수부 13자리는 안내하고 PUT 을 보내지 않는다', async () => {
    const { user, post, put } = setup();
    await openEditRow(user, 'abc');

    fill('edit-price', '1234567890123');
    await user.click(submit('저장'));

    expect(await within(dialog()).findByText('정수부는 최대 12자리까지 입력할 수 있습니다.')).toBeInTheDocument();
    expect(screen.queryByText('행이 수정되었습니다.')).not.toBeInTheDocument();
    await expectNoRequest(() => [...post.calls, ...put.calls]);
  });
});

/**
 * (WD-659) 길이를 정하지 않은 VARCHAR 필드의 실제 길이는 저장소마다 다르다(PostgreSQL 255, Tibero 4000).
 * 행 추가 폼은 GET /data-store/capabilities 의 defaultVarcharLength 로 길이를 검사한다 — 예전엔 255 고정이라
 * Tibero 에서 저장소가 받는 300자 값을 폼이 막았다. 응답을 받은 뒤에 폼을 열어야 그 값으로 스키마가 만들어진다.
 */
describe('길이 미지정 VARCHAR 는 저장소 기본 길이를 따른다 (WD-659)', () => {
  const memoDataset = createDatasetDetail({
    id: 1,
    rowCount: 0,
    columns: [
      createColumn({ id: 1, columnName: 'memo', displayName: '메모', dataType: 'VARCHAR', maxLength: null, isPrimaryKey: false, isNullable: true, columnOrder: 0 }),
    ],
  });
  const VALUE_300 = '가'.repeat(300);
  const caps = (backend: string, defaultVarcharLength: number) => ({
    backend,
    geometry: backend === 'POSTGRESQL',
    rowSearch: backend === 'POSTGRESQL',
    // PG 만 10000 이고 Tibero·MySQL 은 4000 이다(WD-1512 로 MYSQL 도 이 분기에 든다)
    maxVarcharLength: backend === 'POSTGRESQL' ? 10000 : 4000,
    defaultVarcharLength,
  });

  /** 저장소 기능 응답이 도착해 쿼리가 정착한 뒤 행 추가 창을 열고 memo 칸을 채운다 */
  async function openAddRowAndFill(backend: string, defaultVarcharLength: number, value: string = VALUE_300) {
    const capsCall = captureRequests('get', '/data-store/capabilities', () => HttpResponse.json(caps(backend, defaultVarcharLength)));
    const post = captureRequests('post', '/datasets/1/data/rows', () => HttpResponse.json({ id: 1, data: { memo: VALUE_300 }, createdAt: null }));
    const view = renderDataTabScreen(memoDataset, [], { handlers: [capsCall.handler, post.handler] });
    await waitFor(() => expect(capsCall.calls.length).toBeGreaterThan(0));
    await expectQueriesSettled(view.queryClient);
    await openAddRow(view.user);
    fill('add-memo', value);
    return { ...view, post };
  }

  it('tibero(기본 4000): 300자를 통과시켜 그대로 전송한다', async () => {
    const { user, post } = await openAddRowAndFill('TIBERO', 4000);
    await user.click(submit('추가'));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect((post.calls[0].body as { data: unknown }).data).toEqual({ memo: VALUE_300 });
    // 성공하면 창이 닫히므로 화면 전체에서 길이 오류 문구가 없는지 본다
    expect(screen.queryByText('최대 255자', { exact: true })).not.toBeInTheDocument();
  });

  it('postgres(기본 255): 300자는 「최대 255자」로 막고 전송하지 않는다', async () => {
    const { user, post } = await openAddRowAndFill('POSTGRESQL', 255);
    await user.click(submit('추가'));

    expect(await within(dialog()).findByText('최대 255자', { exact: true })).toBeInTheDocument();
    await expectNoRequest(post.calls);
  });

  // (WD-1512) MySQL 도 길이 미지정 VARCHAR 는 255 — 256자는 막고 255자는 그대로 전송한다
  it('mysql(기본 255): 256자는 「최대 255자」로 막고 전송하지 않는다', async () => {
    const { user, post } = await openAddRowAndFill('MYSQL', 255, 'a'.repeat(256));
    await user.click(submit('추가'));

    expect(await within(dialog()).findByText('최대 255자', { exact: true })).toBeInTheDocument();
    await expectNoRequest(post.calls);
  });

  it('mysql(기본 255): 255자는 통과해 그대로 전송한다', async () => {
    const { user, post } = await openAddRowAndFill('MYSQL', 255, 'a'.repeat(255));
    await user.click(submit('추가'));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect((post.calls[0].body as { data: unknown }).data).toEqual({ memo: 'a'.repeat(255) });
    expect(screen.queryByText('최대 255자', { exact: true })).not.toBeInTheDocument();
  });
});

/**
 * 필드 추가 대화상자(ColumnDialog) 시험 (WD-1436) — e2e/pages/data/varchar-length-limit.spec.ts 의 필드 추가 2건을 옮겼다.
 *
 * WD-636: 문자열(VARCHAR) 길이 입력 상한은 저장소마다 다르다(PostgreSQL 10000, Tibero 4000).
 * GET /data-store/capabilities 의 maxVarcharLength 를 필드 추가 대화상자가 상한으로 쓴다. 예전에는 Tibero 에서도
 * 10000 까지 폼을 통과해 서버 400 토스트로만 알 수 있었다. 생성 폼 쪽은 DatasetCreatePage.test.tsx 에 있다.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import { createColumn, createDatasetDetail } from '../../../../e2e/factories/dataset.factory';
import { useDataset, useUpdateColumn } from '../../../hooks/queries/useDatasets';
import type { DatasetColumnResponse, DataStoreCapabilities } from '../../../types/dataset';
import { chooseOption } from '../../admin/adminShared.test-helpers';
import { API, captureRequests, expectNoRequest, expectQueriesSettled, MYSQL_CAPS, PG_CAPS, TIBERO_CAPS } from '../dataTest.test-helpers';
import { ColumnDialog } from './ColumnDialog';


/**
 * 저장소 기능 응답을 준 채 필드 추가 대화상자를 열고 memo 필드를 VARCHAR(length) 로 채운다.
 * 응답이 정착한 뒤에 입력해야 그 상한으로 만든 검증이 쓰인다.
 */
async function openAndFill(caps: DataStoreCapabilities, length: string) {
  const capsCall = captureRequests('get', '/data-store/capabilities', () => HttpResponse.json(caps));
  const add = captureRequests('post', '/datasets/1/columns', () => HttpResponse.json(createDatasetDetail({ id: 1 }).columns[0]));
  const view = renderScreen(<ColumnDialog mode="add" datasetId={1} open onOpenChange={() => {}} />, {
    handlers: [capsCall.handler, add.handler, http.get(`${API}/datasets/1`, () => HttpResponse.json(createDatasetDetail({ id: 1 })))],
  });
  const { user } = view;
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(capsCall.calls.length).toBeGreaterThan(0));
  await expectQueriesSettled(view.queryClient);
  await user.type(within(dialog).getByRole('textbox', { name: '필드명' }), 'memo');
  await user.click(within(dialog).getByRole('combobox'));
  await user.click(await screen.findByRole('option', { name: '문자열(크기지정)' }));
  const input = within(dialog).getByRole('spinbutton', { name: '최대 길이' });
  await user.click(input);
  await user.paste(length);
  return { user, dialog, add, input };
}

/** 수정 창이 열릴 때 읽는 저장소 기능·데이터셋 상세 응답 (WD-1923) */
function editHandlers() {
  return [
    http.get(`${API}/data-store/capabilities`, () => HttpResponse.json(PG_CAPS)),
    http.get(`${API}/datasets/1`, () => HttpResponse.json(createDatasetDetail({ id: 1 }))),
  ];
}

/** 필드 수정 창을 열고 수정 요청을 잡는다 — hasData 면 필드명·타입·길이가 잠긴 창이다 (WD-1923) */
async function openEdit(
  column: DatasetColumnResponse,
  hasData = false,
  existingColumns: Pick<DatasetColumnResponse, 'id' | 'columnName'>[] = [],
) {
  const update = captureRequests('put', `/datasets/1/columns/${column.id}`, () => HttpResponse.json(column));
  const { user } = renderScreen(
    <ColumnDialog
      mode="edit"
      datasetId={1}
      column={column}
      hasData={hasData}
      existingColumns={existingColumns}
      open
      onOpenChange={() => {}}
    />,
    { handlers: [update.handler, ...editHandlers()] },
  );
  return { user, dialog: await screen.findByRole('dialog'), update };
}

describe('필드 추가 — VARCHAR 길이 상한은 저장소 기능 응답을 따른다 (WD-636)', () => {
  it('tibero: 5000 은 「최대 4000」으로 막고 추가 요청을 보내지 않는다', async () => {
    const { user, dialog, add, input } = await openAndFill(TIBERO_CAPS, '5000');

    expect(input).toHaveAttribute('max', '4000');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    expect(await within(dialog).findByText('최대 4000', { exact: true })).toBeInTheDocument();
    await expectNoRequest(add.calls);
  });

  it('postgres: 5000 은 통과해 그대로 전송한다', async () => {
    const { user, dialog, add } = await openAndFill(PG_CAPS, '5000');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    await waitFor(() => expect(add.calls).toHaveLength(1));
    expect(add.calls[0].body).toMatchObject({ columnName: 'memo', dataType: 'VARCHAR', maxLength: 5000 });
  });

  // (WD-1512) MySQL 은 Tibero 와 같은 상한 4000 — 4001 은 막고 4000 은 통과한다
  it('mysql: 4001 은 「최대 4000」으로 막고 추가 요청을 보내지 않는다', async () => {
    const { user, dialog, add, input } = await openAndFill(MYSQL_CAPS, '4001');

    expect(input).toHaveAttribute('max', '4000');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    expect(await within(dialog).findByText('최대 4000', { exact: true })).toBeInTheDocument();
    await expectNoRequest(add.calls);
  });

  it('mysql: 4000 은 통과해 그대로 전송한다', async () => {
    const { user, dialog, add } = await openAndFill(MYSQL_CAPS, '4000');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    await waitFor(() => expect(add.calls).toHaveLength(1));
    expect(add.calls[0].body).toMatchObject({ columnName: 'memo', dataType: 'VARCHAR', maxLength: 4000 });
  });
});

/** (WD-1512) 저장소 GEOMETRY 지원 여부에 따라 타입 목록의 「지오메트리」 옵션이 갈린다 */
describe('필드 추가 — GEOMETRY 타입 옵션은 저장소 기능 응답을 따른다 (WD-1512)', () => {
  async function openTypeOptions(caps: DataStoreCapabilities) {
    const capsCall = captureRequests('get', '/data-store/capabilities', () => HttpResponse.json(caps));
    const view = renderScreen(<ColumnDialog mode="add" datasetId={1} open onOpenChange={() => {}} />, {
      handlers: [capsCall.handler, http.get(`${API}/datasets/1`, () => HttpResponse.json(createDatasetDetail({ id: 1 })))],
    });
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(capsCall.calls.length).toBeGreaterThan(0));
    await expectQueriesSettled(view.queryClient);
    await view.user.click(within(dialog).getByRole('combobox'));
    // 목록이 열린 것을 확인한 뒤 GEOMETRY 유무를 본다
    await screen.findByRole('option', { name: '문자열(크기지정)' });
  }

  it('mysql: 지오메트리 옵션이 없다', async () => {
    await openTypeOptions(MYSQL_CAPS);
    expect(screen.queryByRole('option', { name: '지오메트리(좌표)' })).not.toBeInTheDocument();
  });

  it('postgres: 지오메트리 옵션이 있다(대조)', async () => {
    await openTypeOptions(PG_CAPS);
    expect(await screen.findByRole('option', { name: '지오메트리(좌표)' })).toBeInTheDocument();
  });
});

/** (WD-1923) 길이 칸은 VARCHAR 일 때만 보인다 — 숨은 칸에 남은 값이 검증에 걸리면 버튼을 눌러도 요청도 안내도 없다 */
describe('길이 칸이 사라진 타입에서는 길이를 보지 않는다 (WD-1923)', () => {
  it.each([
    ['비운', ''],
    ['범위 밖(99999)', '99999'],
  ])('추가: 길이를 %s 채 TEXT 로 바꾸면 길이 없이 추가한다', async (_label, length) => {
    const { user, dialog, add, input } = await openAndFill(PG_CAPS, '100');
    await user.clear(input);
    if (length) await user.type(input, length);
    await chooseOption(user, within(dialog).getByRole('combobox'), '텍스트');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    await waitFor(() => expect(add.calls).toHaveLength(1));
    expect(add.calls[0].body).toMatchObject({ columnName: 'memo', dataType: 'TEXT' });
    expect(add.calls[0].body).not.toHaveProperty('maxLength');
  });

  it('추가: TEXT 를 거쳐 VARCHAR 로 돌아오면 친 길이가 남아 있다', async () => {
    const { user, dialog } = await openAndFill(PG_CAPS, '100');
    await chooseOption(user, within(dialog).getByRole('combobox'), '텍스트');
    await chooseOption(user, within(dialog).getByRole('combobox'), '문자열(크기지정)');

    expect(within(dialog).getByRole('spinbutton', { name: '최대 길이' })).toHaveValue(100);
  });

  it('추가: VARCHAR 인 채 길이를 비우면 길이 칸 아래에 안내하고 보내지 않는다', async () => {
    const { user, dialog, add, input } = await openAndFill(PG_CAPS, '100');
    await user.clear(input);
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    // 문구와 자리(길이 칸 바로 아래)를 함께 본다
    await waitFor(() =>
      expect(input.parentElement?.querySelector('p.text-destructive')).toHaveTextContent('VARCHAR 타입은 길이를 입력해야 합니다'),
    );
    await expectNoRequest(add.calls);
  });

  it('수정: VARCHAR 길이를 비우고 TEXT 로 바꾸면 길이 없이 수정한다', async () => {
    const column = createColumn({ columnName: 'memo', dataType: 'VARCHAR', maxLength: 100, isPrimaryKey: false });
    const { user, dialog, update } = await openEdit(column);
    await user.clear(within(dialog).getByRole('spinbutton', { name: '최대 길이' }));
    await chooseOption(user, within(dialog).getByRole('combobox'), '텍스트');
    await user.click(within(dialog).getByRole('button', { name: '수정' }));

    await waitFor(() => expect(update.calls).toHaveLength(1));
    expect(update.calls[0].body).toMatchObject({ dataType: 'TEXT' });
    expect(update.calls[0].body).not.toHaveProperty('maxLength');
  });
});

/** (WD-1923) 데이터가 있으면 길이 칸이 잠긴다 — 고칠 수 없는 길이가 검증에 걸리면 설명도 고칠 수 없다 */
describe('길이 칸이 잠긴 수정에서는 길이를 보지 않는다 (WD-1923)', () => {
  it.each([
    ['없이 저장된', null],
    ['100 인', 100],
  ])('길이 %s VARCHAR 필드의 설명을 고치면 길이 없이 수정한다', async (_label, maxLength) => {
    const column = createColumn({ columnName: 'memo', dataType: 'VARCHAR', maxLength, isPrimaryKey: false });
    const { user, dialog, update } = await openEdit(column, true);
    expect(within(dialog).getByRole('spinbutton', { name: '최대 길이' })).toBeDisabled();
    const description = within(dialog).getByRole('textbox', { name: '설명' });
    await user.clear(description);
    await user.type(description, '비고');
    await user.click(within(dialog).getByRole('button', { name: '수정' }));

    await waitFor(() => expect(update.calls).toHaveLength(1));
    expect(update.calls[0].body).toMatchObject({ dataType: 'VARCHAR', description: '비고' });
    expect(update.calls[0].body).not.toHaveProperty('maxLength');
  });

  it('창을 연 사이 데이터가 들어와 잠기면 친 길이를 저장된 값으로 되돌린다', async () => {
    const column = createColumn({ columnName: 'memo', dataType: 'VARCHAR', maxLength: 100, isPrimaryKey: false });
    // 같은 창을 둔 채 데이터 유무만 바꾸는 틀 — 버튼은 창 밖이라 창이 포인터를 막으므로 이벤트로 바로 누른다
    function Harness() {
      const [hasData, setHasData] = useState(false);
      return (
        <>
          <button onClick={() => setHasData(true)}>데이터 들어옴</button>
          <ColumnDialog mode="edit" datasetId={1} column={column} hasData={hasData} open onOpenChange={() => {}} />
        </>
      );
    }
    const { user } = renderScreen(<Harness />, { handlers: editHandlers() });
    const input = within(await screen.findByRole('dialog')).getByRole('spinbutton', { name: '최대 길이' });
    await user.clear(input);
    await user.type(input, '200');
    fireEvent.click(screen.getByText('데이터 들어옴'));

    await waitFor(() => expect(input).toBeDisabled());
    expect(input).toHaveValue(100);
  });
});

/** (WD-2108) 검사에 걸린 칸은 aria-invalid·오류 문구로 이어져야 낭독되고, 저장을 막은 칸으로 초점이 가야 한다 */
describe('오류를 입력칸에 잇는다 (WD-2108)', () => {
  const existingColumns = [{ id: 1, columnName: 'station' }];

  async function openAdd() {
    const add = captureRequests('post', '/datasets/1/columns', () => HttpResponse.json(createDatasetDetail({ id: 1 }).columns[0]));
    const { user } = renderScreen(
      <ColumnDialog mode="add" datasetId={1} existingColumns={existingColumns} open onOpenChange={() => {}} />,
      { handlers: [add.handler, ...editHandlers()] },
    );
    const dialog = await screen.findByRole('dialog');
    const name = within(dialog).getByRole('textbox', { name: '필드명' });
    return { user, dialog, add, name };
  }

  /** 칸 오류가 낭독되고, 칸에 이어지고, 초점이 그 칸에 있다 — 토스트와 섞이지 않게 창 안에서만 찾는다 */
  async function expectFieldError(dialog: HTMLElement, input: HTMLElement, message: string | RegExp) {
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(input).toBeInvalid();
    expect(input).toHaveAccessibleDescription(message);
    expect(input).toHaveFocus();
  }

  it.each([
    ['station', '이미 있는 필드명입니다'],
    ['id', /시스템 예약어라 쓸 수 없는 이름입니다/],
  ])('추가: 필드명 %s 은 오류를 낭독하고 필드명 칸으로 초점을 옮긴다', async (value, message) => {
    const { user, dialog, add, name } = await openAdd();
    await user.type(name, value);
    await user.type(within(dialog).getByRole('textbox', { name: '표시명' }), 'x{Enter}');

    await expectFieldError(dialog, name, message);
    await expectNoRequest(add.calls);
  });

  it('추가: 중복 오류 뒤 이름을 고치면 오류와 연결이 함께 사라진다', async () => {
    const { user, dialog, name } = await openAdd();
    await user.type(name, 'station{Enter}');
    await within(dialog).findByRole('alert');

    await user.type(name, '2');

    await waitFor(() => expect(name).not.toBeInvalid());
    expect(name).not.toHaveAttribute('aria-describedby');
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('수정: 다른 필드 이름으로 바꾸면 추가 창과 같이 알리고 수정 요청을 보내지 않는다', async () => {
    const column = createColumn({ id: 2, columnName: 'body', isPrimaryKey: false });
    const { user, dialog, update } = await openEdit(column, false, existingColumns);
    const name = within(dialog).getByRole('textbox', { name: '필드명' });
    await user.clear(name);
    await user.type(name, 'station');
    await user.type(within(dialog).getByRole('textbox', { name: '표시명' }), 'x{Enter}');

    await expectFieldError(dialog, name, '이미 있는 필드명입니다');
    await expectNoRequest(update.calls);
  });

  it.each([
    ['표시명', '표시 이름은 100자 이하여야 합니다', 'a'.repeat(101)],
    // 설명 칸은 maxLength=255 라 타자로는 256자가 들어가지 않는다 — 그래서 아래에서 fireEvent.change 로 값을 직접 넣는다
    ['설명', '설명은 255자 이하여야 합니다', 'a'.repeat(256)],
    ['최대 길이', 'VARCHAR 타입은 길이를 입력해야 합니다', ''],
  ])('추가: %s 칸의 검사 오류는 그 칸에 이어지고 초점이 간다', async (label, message, value) => {
    const { user, dialog, add, name } = await openAdd();
    await user.type(name, 'memo');
    if (label === '최대 길이') await chooseOption(user, within(dialog).getByRole('combobox'), '문자열(크기지정)');
    const input = within(dialog).getByLabelText(new RegExp(`^${label}`));
    if (value) fireEvent.change(input, { target: { value } });
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    await expectFieldError(dialog, input, message);
    await expectNoRequest(add.calls);
  });
});

/**
 * 필드 수정 창의 편집 충돌 보호(WD-1953) — 창에서 본 값을 expected 로 싣고, 서버가 409 EDIT_CONFLICT 를 내면 고르게 한다.
 * column prop 은 바깥 틀의 상태라 「창을 연 채 재조회가 새 값을 가져온 것」을 흉내 낼 수 있다.
 */
describe('필드 수정 — 편집 충돌 보호 (WD-1953)', () => {
  const CONFLICT_MESSAGE = '이 필드는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.';
  const CONFLICT_TITLE = '다른 곳에서 먼저 변경되었습니다';
  const original = createColumn({
    columnName: 'memo',
    displayName: '메모',
    dataType: 'VARCHAR',
    maxLength: 100,
    isNullable: true,
    isIndexed: false,
    isPrimaryKey: false,
    description: '처음 설명',
  });
  /** 창에서 본 7칸 — 기본 키는 없다 */
  const originalBase = {
    columnName: 'memo',
    displayName: '메모',
    dataType: 'VARCHAR',
    maxLength: 100,
    isNullable: true,
    isIndexed: false,
    description: '처음 설명',
  };

  type PutBody = Record<string, unknown> & { expected?: Record<string, unknown> };

  /** conflicts 만큼은 expected 가 실린 PUT 을 409 로 거부한다. gate 가 있으면 응답을 붙잡는다 */
  function setup({ conflicts = 0, existingColumns = [] as Pick<DatasetColumnResponse, 'id' | 'columnName'>[] } = {}) {
    const server = {
      conflicts,
      gate: null as Promise<void> | null,
      latestColumns: [original] as DatasetColumnResponse[],
      /** 상세 조회 응답 상태 — 200 이 아니면 실패 */
      detailStatus: 200,
      detailCalls: 0,
      puts: [] as PutBody[],
      closed: 0,
      patch: {} as Partial<DatasetColumnResponse>,
    };
    function Harness() {
      // 실제 화면처럼 상세를 구독한다 — 404 뒤의 「상세를 다시 읽기」는 켜져 있는 조회가 있어야 일어난다
      useDataset(1);
      const [column, setColumn] = useState(original);
      const [open, setOpen] = useState(true);
      const cellSave = useUpdateColumn();
      const saveFromCell = () =>
        cellSave.mutate({
          datasetId: 1,
          columnId: original.id,
          data: { description: '칸 설명', expected: { description: original.description } },
        });
      return (
        <>
          <button onClick={() => setOpen(true)}>다시 열기</button>
          {/* 표의 설명 칸에서 보낸 내 저장 */}
          <button onClick={saveFromCell}>칸에서 저장</button>
          {/* 재조회가 가져온 새 필드 값 — 창 밖 버튼이라 이벤트로 바로 누른다(초점은 그대로) */}
          <button onClick={() => setColumn((current) => ({ ...current, ...server.patch }))}>필드 바뀜</button>
          <ColumnDialog
            mode="edit"
            datasetId={1}
            column={column}
            open={open}
            onOpenChange={(next) => {
              if (!next) server.closed += 1;
              setOpen(next);
            }}
            existingColumns={existingColumns}
          />
        </>
      );
    }
    const { user } = renderScreen(<Harness />, {
      handlers: [
        http.get(`${API}/data-store/capabilities`, () => HttpResponse.json(PG_CAPS)),
        http.get(`${API}/datasets/1`, () => {
          server.detailCalls += 1;
          if (server.detailStatus !== 200) {
            return HttpResponse.json({ message: '상세 조회 실패' }, { status: server.detailStatus });
          }
          return HttpResponse.json(createDatasetDetail({ id: 1, columns: server.latestColumns }));
        }),
        http.put(`${API}/datasets/1/columns/${original.id}`, async ({ request }) => {
          const body = (await request.json()) as PutBody;
          server.puts.push(body);
          if (server.gate) await server.gate;
          if (server.conflicts > 0 && body.expected) {
            server.conflicts -= 1;
            return HttpResponse.json({ code: 'EDIT_CONFLICT', message: CONFLICT_MESSAGE }, { status: 409 });
          }
          return HttpResponse.json({});
        }),
      ],
    });
    const change = (patch: Partial<DatasetColumnResponse>) => {
      server.patch = patch;
      fireEvent.click(screen.getByText('필드 바뀜'));
    };
    return { user, server, change };
  }

  const dialog = () => screen.findByRole('dialog');
  const displayName = () => screen.getByRole('textbox', { name: '표시명' });
  const description = () => screen.getByRole('textbox', { name: '설명' });
  const save = () => screen.getByRole('button', { name: '수정' });

  async function typeInto(user: ReturnType<typeof setup>['user'], input: HTMLElement, text: string) {
    await user.clear(input);
    await user.type(input, text);
  }

  /** 표시명을 고쳐 저장해 충돌 창까지 */
  async function reachConflict(options: Parameters<typeof setup>[0] = {}) {
    const context = setup({ conflicts: 1, ...options });
    await dialog();
    await typeInto(context.user, displayName(), '내 표시명');
    await context.user.click(save());
    await screen.findByRole('alertdialog', { name: CONFLICT_TITLE });
    return context;
  }

  it('저장 본문의 expected 는 창을 열 때 본 7칸이다', async () => {
    const { user, server } = setup();
    await dialog();
    await typeInto(user, displayName(), '내 표시명');
    await user.click(save());

    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0].expected).toStrictEqual(originalBase);
  });

  it('추가 모드 본문에는 expected 가 없다', async () => {
    const { user, dialog: addDialog, add } = await openAndFill(PG_CAPS, '100');
    await user.click(within(addDialog).getByRole('button', { name: '추가' }));

    await waitFor(() => expect(add.calls).toHaveLength(1));
    expect(add.calls[0].body).not.toHaveProperty('expected');
  });

  it('고치지 않은 칸이 새 값으로 바뀌면 그 값이 본 값이고, 고친 칸은 처음 본 값이다', async () => {
    const { user, server, change } = setup();
    await dialog();
    await typeInto(user, displayName(), '내 표시명');
    change({ description: '남의 설명', displayName: '남의 표시명' });
    await waitFor(() => expect(description()).toHaveValue('남의 설명'));
    await user.click(save());

    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0]).toMatchObject({ displayName: '내 표시명', description: '남의 설명' });
    expect(server.puts[0].expected).toStrictEqual({ ...originalBase, description: '남의 설명' });
  });

  it('고치는 중인 칸을 남이 바꿔도 본 값은 처음 값이라 충돌로 가려진다', async () => {
    const { user, server, change } = setup();
    await dialog();
    await typeInto(user, description(), '내 설명');
    change({ description: '남의 설명' });
    // 두 번 바뀌어도 그대로다
    change({ description: '남의 설명 2' });
    await user.click(save());

    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0].description).toBe('내 설명');
    expect(server.puts[0].expected).toStrictEqual(originalBase);
  });

  it('EDIT_CONFLICT 는 충돌 창을 띄우고 토스트를 내지 않는다 — 다시 불러오면 최신 값이 새 기준이다', async () => {
    const { user, server } = await reachConflict();
    expect(screen.queryByText(CONFLICT_MESSAGE)).not.toBeInTheDocument();
    server.latestColumns = [{ ...original, displayName: '남의 표시명', description: '남의 설명' }];

    await user.click(screen.getByRole('button', { name: '다시 불러오기' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(displayName()).toHaveValue('남의 표시명');
    expect(description()).toHaveValue('남의 설명');

    await user.click(save());
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expected).toStrictEqual({
      ...originalBase,
      displayName: '남의 표시명',
      description: '남의 설명',
    });
  });

  it('다시 불러올 때 필드가 사라졌으면 안내하고 창을 닫는다', async () => {
    const { user, server } = await reachConflict();
    server.latestColumns = [];

    await user.click(screen.getByRole('button', { name: '다시 불러오기' }));

    expect(await screen.findByText('필드를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('덮어쓰기는 expected 없이 다시 보내고 성공하면 닫는다', async () => {
    const { user, server } = await reachConflict();

    await user.click(screen.getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(server.puts).toHaveLength(2);
    expect(server.puts[1]).not.toHaveProperty('expected');
    expect(server.puts[1].displayName).toBe('내 표시명');
  });

  it('덮어쓰기가 중복 이름 검사에 걸리면 충돌 창을 닫아 이름 칸 오류를 보인다', async () => {
    const context = setup({ conflicts: 1, existingColumns: [{ id: original.id + 1, columnName: 'taken' }] });
    const { user, server, change } = context;
    await dialog();
    await typeInto(user, displayName(), '내 표시명');
    await user.click(save());
    await screen.findByRole('alertdialog', { name: CONFLICT_TITLE });
    // 충돌 창이 떠 있는 사이 재조회가 와 이름이 다른 필드의 것과 겹치게 됐다
    change({ columnName: 'taken' });

    await user.click(screen.getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    const name = screen.getByRole('textbox', { name: '필드명' });
    expect(name.parentElement?.querySelector('p.text-destructive')).toBeInTheDocument();
    await waitFor(() => expect(name).toHaveFocus());
    expect(server.puts).toHaveLength(1);
  });

  it('저장 중 닫은 창의 EDIT_CONFLICT 는 충돌 창 없이 필드 이름을 넣은 토스트로 알린다', async () => {
    const { user, server } = setup({ conflicts: 1 });
    await dialog();
    let release = () => {};
    server.gate = new Promise<void>((resolve) => (release = resolve));
    await typeInto(user, displayName(), '내 표시명');
    await user.click(save());
    await waitFor(() => expect(server.puts).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: '취소' }));
    release();

    expect(await screen.findByText(`「memo」 필드 수정에 실패했습니다 — 사유: ${CONFLICT_MESSAGE}`)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('저장 중 닫았다 다시 열어 더 고치면 다음 저장의 expected 는 앞 저장 뒤 재조회한 값이다', async () => {
    const { user, server, change } = setup();
    await dialog();
    let release = () => {};
    server.gate = new Promise<void>((resolve) => (release = resolve));
    await typeInto(user, displayName(), '첫 표시명');
    await user.click(save());
    await waitFor(() => expect(server.puts).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: '취소' }));
    await user.click(screen.getByRole('button', { name: '다시 열기' }));
    await typeInto(user, description(), '더 쓴 설명');
    release();
    await screen.findByText('「memo」 필드가 수정되었습니다.');
    server.gate = null;
    // 앞 저장 뒤 재조회가 가져온 값
    change({ displayName: '첫 표시명' });

    await user.click(save());

    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expected).toStrictEqual({ ...originalBase, displayName: '첫 표시명' });
  });

  it('저장 뒤 재조회 전의 옛 값으로 채운 창은 새 값이 오면 그 값을 본 값으로 삼는다 (내 저장과 충돌하지 않게)', async () => {
    const { user, server, change } = setup();
    await dialog();
    // 앞 저장(인덱스 켬)의 재조회가 아직인 필드로 다시 연 상황 — 화면 값은 옛 것이다
    await user.click(screen.getByRole('checkbox', { name: '인덱스 생성' }));
    await user.click(save());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    change({ awaitingRefetch: { isIndexed: true } });
    await user.click(screen.getByRole('button', { name: '다시 열기' }));
    await user.click(screen.getByRole('checkbox', { name: '인덱스 생성' }));
    change({ awaitingRefetch: undefined, isIndexed: true, isNullable: false });
    await user.click(save());

    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expected).toStrictEqual({ ...originalBase, isIndexed: true, isNullable: false });
  });

  it('재조회를 기다리는 창에서 고친 칸을 그 틈에 남이 바꿨으면, 내가 저장한 값이 본 값이라 충돌로 가려진다', async () => {
    const { user, server, change } = setup();
    await dialog();
    await typeInto(user, description(), '내 설명');
    await user.click(save());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    change({ description: '내 설명', awaitingRefetch: { description: '내 설명' } });
    await user.click(screen.getByRole('button', { name: '다시 열기' }));
    await typeInto(user, description(), '더 쓴 설명');
    change({ awaitingRefetch: undefined, description: '남의 설명', displayName: '남의 표시명' });
    await user.click(save());

    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].description).toBe('더 쓴 설명');
    // 고치지 않은 표시명은 화면이 새 값을 보이므로 그 값이 본 값이다
    expect(server.puts[1].expected).toStrictEqual({ ...originalBase, description: '내 설명', displayName: '남의 표시명' });
  });

  it('저장 중 다시 열어 더 고친 칸을 재조회 전에 남이 바꿨으면, 앞서 보낸 값이 본 값이다', async () => {
    const { user, server, change } = setup();
    await dialog();
    let release = () => {};
    server.gate = new Promise<void>((resolve) => (release = resolve));
    await typeInto(user, description(), '첫 설명');
    await user.click(save());
    await waitFor(() => expect(server.puts).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: '취소' }));
    await user.click(screen.getByRole('button', { name: '다시 열기' }));
    await typeInto(user, description(), '더 쓴 설명');
    release();
    await screen.findByText('「memo」 필드가 수정되었습니다.');
    server.gate = null;
    change({ description: '남의 설명' });
    await user.click(save());

    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expected).toStrictEqual({ ...originalBase, description: '첫 설명' });
  });

  it('설명 칸의 내 저장이 창을 고치는 사이 끝나면 바뀐 설명만 본 값이 되고, 그 틈에 남이 바꾼 표시명은 충돌로 가려진다', async () => {
    const { user, server, change } = setup();
    await dialog();
    let release = () => {};
    server.gate = new Promise<void>((resolve) => (release = resolve));
    fireEvent.click(screen.getByText('칸에서 저장'));
    await waitFor(() => expect(server.puts).toHaveLength(1));
    await typeInto(user, displayName(), '내 표시명');
    await typeInto(user, description(), '내 설명');
    server.latestColumns = [{ ...original, displayName: '남의 표시명' }];
    change({ displayName: '남의 표시명' });
    release();
    server.gate = null;
    await waitFor(() => expect(save()).not.toHaveAttribute('aria-disabled'));
    await user.click(save());

    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expected).toStrictEqual({ ...originalBase, description: '칸 설명' });
  });

  it('타입을 VARCHAR 에서 바꾸는 사이 남이 길이를 바꿨으면 처음 본 길이가 본 값이다 — 사라질 길이를 충돌로 가린다', async () => {
    const { user, server, change } = setup();
    await dialog();
    await chooseOption(user, screen.getByRole('combobox'), '텍스트');
    change({ maxLength: 200 });
    await user.click(save());

    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0]).toMatchObject({ dataType: 'TEXT', expected: { ...originalBase, maxLength: 100 } });
  });

  // 재조회 값이 남이 고친 설명이어도 고친 칸의 본 값은 앞 저장이 보낸 값이다
  it.each(['첫 설명', '남의 설명'])('앞 저장이 끝나기 전에 새로 만든 창에서 고치면 앞 저장의 값이 본 값이다 — 재조회한 설명 「%s」', async (refetched) => {
    const puts: PutBody[] = [];
    let columns: DatasetColumnResponse[] = [original];
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    // 다른 필드의 창을 거쳐 다시 연 것처럼 창을 새로 만든다 — 필드 값은 실제 화면처럼 상세 캐시에서 온다
    function Harness() {
      const { data } = useDataset(1);
      const [instance, setInstance] = useState(0);
      if (!data) return null;
      return (
        <>
          <button onClick={() => setInstance((n) => n + 1)}>새 창</button>
          <ColumnDialog key={instance} mode="edit" datasetId={1} column={data.columns[0]} open onOpenChange={() => {}} />
        </>
      );
    }
    const { user } = renderScreen(<Harness />, {
      handlers: [
        http.get(`${API}/data-store/capabilities`, () => HttpResponse.json(PG_CAPS)),
        http.get(`${API}/datasets/1`, () => HttpResponse.json(createDatasetDetail({ id: 1, columns }))),
        http.put(`${API}/datasets/1/columns/${original.id}`, async ({ request }) => {
          puts.push((await request.json()) as PutBody);
          if (puts.length === 1) {
            await gate;
            columns = [{ ...original, isIndexed: true, description: refetched }];
          }
          return HttpResponse.json({});
        }),
      ],
    });
    await dialog();
    await user.click(screen.getByRole('checkbox', { name: '인덱스 생성' }));
    await typeInto(user, description(), '첫 설명');
    await user.click(save());
    await waitFor(() => expect(puts).toHaveLength(1));
    fireEvent.click(screen.getByText('새 창'));
    await user.click(await screen.findByRole('checkbox', { name: '인덱스 생성' }));
    await typeInto(user, description(), '더 쓴 설명');
    release();
    await waitFor(() => expect(save()).not.toHaveAttribute('aria-disabled'));
    await user.click(save());

    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1].description).toBe('더 쓴 설명');
    expect(puts[1].expected).toStrictEqual({ ...originalBase, isIndexed: true, description: '첫 설명' });
  });

  it('앞 저장이 실패한 뒤에는 남이 바꾼 값을 다시 충돌로 가린다', async () => {
    const puts: PutBody[] = [];
    let columns: DatasetColumnResponse[] = [original];
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    function Harness() {
      const { data, refetch } = useDataset(1);
      const [instance, setInstance] = useState(0);
      if (!data) return null;
      return (
        <>
          <button onClick={() => setInstance((n) => n + 1)}>새 창</button>
          <button onClick={() => void refetch()}>재조회</button>
          <ColumnDialog key={instance} mode="edit" datasetId={1} column={data.columns[0]} open onOpenChange={() => {}} />
        </>
      );
    }
    const { user } = renderScreen(<Harness />, {
      handlers: [
        http.get(`${API}/data-store/capabilities`, () => HttpResponse.json(PG_CAPS)),
        http.get(`${API}/datasets/1`, () => HttpResponse.json(createDatasetDetail({ id: 1, columns }))),
        http.put(`${API}/datasets/1/columns/${original.id}`, async ({ request }) => {
          puts.push((await request.json()) as PutBody);
          if (puts.length > 1) return HttpResponse.json({});
          await gate;
          return HttpResponse.json({ message: '저장 실패' }, { status: 500 });
        }),
      ],
    });
    await dialog();
    await typeInto(user, description(), '첫 설명');
    await user.click(save());
    await waitFor(() => expect(puts).toHaveLength(1));
    fireEvent.click(screen.getByText('새 창'));
    await screen.findByRole('dialog');
    await typeInto(user, description(), '더 쓴 설명');
    release();
    await waitFor(() => expect(save()).not.toHaveAttribute('aria-disabled'));
    // 그 뒤 남이 설명과 표시명을 바꿨다
    columns = [{ ...original, description: '남의 설명', displayName: '남의 표시명' }];
    fireEvent.click(screen.getByText('재조회'));
    await waitFor(() => expect(displayName()).toHaveValue('남의 표시명'));
    await user.click(save());

    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1].expected).toStrictEqual({ ...originalBase, displayName: '남의 표시명' });
  });

  it('저장 중에 필드명을 비운 뒤 온 충돌에서 덮어쓰면 충돌 창이 닫히고 필드명 칸에 오류와 포커스가 간다', async () => {
    const { user, server } = setup({ conflicts: 1 });
    await dialog();
    let release = () => {};
    server.gate = new Promise<void>((resolve) => (release = resolve));
    await typeInto(user, displayName(), '내 표시명');
    await user.click(save());
    await waitFor(() => expect(server.puts).toHaveLength(1));
    const name = screen.getByRole('textbox', { name: '필드명' });
    await user.clear(name);
    release();
    await screen.findByRole('alertdialog', { name: CONFLICT_TITLE });
    server.gate = null;

    await user.click(screen.getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(name.parentElement?.querySelector('p.text-destructive')).toBeInTheDocument();
    await waitFor(() => expect(name).toHaveFocus());
    expect(server.puts).toHaveLength(1);
  });

  it('「다시 불러오기」 조회가 500 이면 토스트로 알리고 충돌 창이 남는다', async () => {
    const { user, server } = await reachConflict();
    server.detailStatus = 500;

    await user.click(screen.getByRole('button', { name: '다시 불러오기' }));

    expect(await screen.findByText('상세 조회 실패')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('「다시 불러오기」 조회가 404 면 상세를 다시 읽는다', async () => {
    const { user, server } = await reachConflict();
    server.detailStatus = 404;
    const before = server.detailCalls;

    await user.click(screen.getByRole('button', { name: '다시 불러오기' }));

    expect(await screen.findByText('상세 조회 실패')).toBeInTheDocument();
    // 다시 불러오기 1번 + 상세 재조회 1번
    await waitFor(() => expect(server.detailCalls).toBe(before + 2));
  });
});

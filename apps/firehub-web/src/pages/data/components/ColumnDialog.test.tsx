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
async function openEdit(column: DatasetColumnResponse, hasData = false) {
  const update = captureRequests('put', `/datasets/1/columns/${column.id}`, () => HttpResponse.json(column));
  const { user } = renderScreen(
    <ColumnDialog mode="edit" datasetId={1} column={column} hasData={hasData} open onOpenChange={() => {}} />,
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

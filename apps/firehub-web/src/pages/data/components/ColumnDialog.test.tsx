/**
 * 필드 추가 대화상자(ColumnDialog) 시험 (WD-1436) — e2e/pages/data/varchar-length-limit.spec.ts 의 필드 추가 2건을 옮겼다.
 *
 * WD-636: 문자열(VARCHAR) 길이 입력 상한은 저장소마다 다르다(PostgreSQL 10000, Tibero 4000).
 * GET /data-store/capabilities 의 maxVarcharLength 를 필드 추가 대화상자가 상한으로 쓴다. 예전에는 Tibero 에서도
 * 10000 까지 폼을 통과해 서버 400 토스트로만 알 수 있었다. 생성 폼 쪽은 DatasetCreatePage.test.tsx 에 있다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import { createDatasetDetail } from '../../../../e2e/factories/dataset.factory';
import type { DataStoreCapabilities } from '../../../types/dataset';
import { API, captureRequests, expectNoRequest, expectQueriesSettled,PG_CAPS, TIBERO_CAPS } from '../dataTest.test-helpers';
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
});

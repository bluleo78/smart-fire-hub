/**
 * SchemaExplorer 빈 목록 상태 단위 테스트 (WD-912 리뷰 후속)
 *
 * 마지막 조회 오류(lastError)는 데이터 없이 재조회하는 동안 오류 UI 를 붙잡아 두는 용도다.
 * - 재조회가 성공하면 기억한 오류를 비워, 나중에 쿼리가 데이터 없이 다시 pending 이 되어도(쿼리 reset·캐시 제거)
 *   옛 오류와 잠긴 「다시 시도」가 아니라 「불러오는 중」이 보인다.
 * - 오프라인으로 멈춘(paused) 재조회는 성공이 아니라 오류 UI 를 지키고, 버튼은 재조회 중(isFetching)일 때만 잠근다.
 * - 다시 실패하면 새 오류를 기억해, 이어지는 자동 재조회 동안에도 최신 문구가 보인다.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { createSchemaColumn, createSchemaTableList } from '../../../../e2e/factories/analytics.factory';
import { SchemaExplorer } from './SchemaExplorer';

type Props = ComponentProps<typeof SchemaExplorer>;

const base: Props = {
  tables: [],
  onInsertAtCursor: () => {},
  onRetry: () => {},
};

/** 서버 문구(message)를 담은 axios 오류 — 오류 UI 가 상세 문구로 보여 준다 */
function apiError(message: string) {
  const response = { status: 500, data: { message }, headers: {}, config: {}, statusText: '' } as unknown as AxiosResponse;
  return new AxiosError(message, 'ERR_BAD_RESPONSE', undefined, undefined, response);
}

const failure = apiError('서버 오류');

describe('SchemaExplorer 빈 목록 — 다시 시도 오류 기억 (WD-912)', () => {
  it('다시 시도가 성공한 뒤 쿼리가 다시 pending 이 되면 옛 오류가 아니라 불러오는 중을 보인다', () => {
    const onRetry = vi.fn();
    const { rerender } = render(<SchemaExplorer {...base} onRetry={onRetry} error={failure} />);

    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    // 재조회 중 — react-query 가 error 를 비우고 pending 으로 돌린다. 오류 UI 는 유지되고 버튼은 잠긴다.
    rerender(<SchemaExplorer {...base} onRetry={onRetry} isLoading isFetching error={null} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toHaveAttribute('aria-disabled', 'true');

    // 재조회 성공(0건)
    rerender(<SchemaExplorer {...base} onRetry={onRetry} error={null} />);
    expect(screen.getByText('표시할 테이블이 없습니다.')).toBeInTheDocument();

    // 쿼리 reset·캐시 제거로 데이터 없이 다시 pending(아직 요청 전)
    rerender(<SchemaExplorer {...base} onRetry={onRetry} isLoading error={null} />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('테이블 정보를 불러오는 중...')).toBeInTheDocument();
  });

  it('오류가 있어도 재조회 중이 아니면 다시 시도 버튼은 잠기지 않는다', () => {
    render(<SchemaExplorer {...base} error={failure} isFetching={false} />);
    expect(screen.getByRole('button', { name: '다시 시도' })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('재조회가 다시 실패하면 새 오류와 풀린 다시 시도 버튼이 보인다', () => {
    const { rerender } = render(<SchemaExplorer {...base} error={failure} />);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    rerender(<SchemaExplorer {...base} isLoading isFetching error={null} />);

    rerender(<SchemaExplorer {...base} error={apiError('두 번째 실패')} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('오프라인으로 멈춘 재조회(pending·isFetching false)에서는 오류 UI 와 풀린 버튼을 지킨다', () => {
    const { rerender } = render(<SchemaExplorer {...base} error={failure} />);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    rerender(<SchemaExplorer {...base} isLoading isFetching={false} error={null} />);

    expect(screen.getByRole('alert')).toHaveTextContent('서버 오류');
    expect(screen.getByRole('button', { name: '다시 시도' })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('다시 실패한 뒤 자동 재조회 동안에는 가장 최근 오류 문구를 보인다', () => {
    const { rerender } = render(<SchemaExplorer {...base} error={failure} />);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    rerender(<SchemaExplorer {...base} isLoading isFetching error={null} />);
    rerender(<SchemaExplorer {...base} error={apiError('두 번째 실패')} />);

    // 창 포커스 등 사용자가 누르지 않은 재조회
    rerender(<SchemaExplorer {...base} isLoading isFetching error={null} />);
    expect(screen.getByRole('alert')).toHaveTextContent('두 번째 실패');
    expect(screen.getByRole('alert')).not.toHaveTextContent('서버 오류');
  });

  it('다시 시도를 누른 적이 없어도 자동 재조회 동안 오류 UI 를 지키고 버튼을 잠근다', () => {
    const { rerender } = render(<SchemaExplorer {...base} error={failure} />);
    rerender(<SchemaExplorer {...base} isLoading isFetching error={null} />);

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toHaveAttribute('aria-disabled', 'true');
  });
});

/** 테이블 목록 그룹 안에서 펼쳐진 테이블 줄(버튼) 수 */
const expandedCount = () =>
  screen.getByRole('group', { name: /테이블 목록/ }).querySelectorAll('button[aria-expanded="true"]').length;
const searchBox = () => screen.getByRole('textbox', { name: '테이블 · 컬럼 검색' });
const rowButton = (name: string) => screen.getByRole('button', { name });

describe('SchemaExplorer 검색 — 자동 펼침 상한 (WD-1284)', () => {
  // 모든 테이블이 이름(perf_ds_*)·컬럼(part) 양쪽에서 「p」에 걸리는 120개 테이블
  const tables = createSchemaTableList(120, {
    tablePrefix: 'perf_ds_',
    datasetPrefix: '성능 데이터셋 ',
    columns: () => [
      createSchemaColumn({ columnName: 'id', dataType: 'BIGINT', displayName: '아이디' }),
      createSchemaColumn({ columnName: 'name', displayName: '이름' }),
      createSchemaColumn({ columnName: 'part', displayName: '부품' }),
      createSchemaColumn({ columnName: 'region', displayName: '지역' }),
    ],
  });

  it('컬럼이 걸린 테이블이 120개여도 자동으로 펼쳐지는 것은 앞의 10개뿐이다', async () => {
    render(<SchemaExplorer {...base} tables={tables} />);
    fireEvent.change(searchBox(), { target: { value: 'p' } });
    await waitFor(() => expect(expandedCount()).toBe(10));
    expect(rowButton('perf_ds_1')).toHaveAttribute('aria-expanded', 'true');
    expect(rowButton('perf_ds_10')).toHaveAttribute('aria-expanded', 'true');
    expect(rowButton('perf_ds_11')).toHaveAttribute('aria-expanded', 'false');
    expect(rowButton('perf_ds_120')).toHaveAttribute('aria-expanded', 'false');
  });

  it('자동으로 펼쳐지지 않은 테이블을 눌러 펼치면, 검색을 비워도 그 테이블만 펼친 채 남는다', async () => {
    render(<SchemaExplorer {...base} tables={tables} />);
    fireEvent.change(searchBox(), { target: { value: 'p' } });
    await waitFor(() => expect(expandedCount()).toBe(10));

    fireEvent.click(rowButton('perf_ds_120'));
    expect(rowButton('perf_ds_120')).toHaveAttribute('aria-expanded', 'true');

    // 검색을 비우면 자동 펼침은 사라지고 사용자가 직접 펼친 perf_ds_120 만 남는다
    fireEvent.change(searchBox(), { target: { value: '' } });
    await waitFor(() => expect(expandedCount()).toBe(1));
    expect(rowButton('perf_ds_120')).toHaveAttribute('aria-expanded', 'true');
    expect(rowButton('perf_ds_1')).toHaveAttribute('aria-expanded', 'false');
  });

  it('컬럼이 걸린 테이블이 상한(10개)보다 적으면 모두 자동으로 펼쳐지고, 걸리지 않은 테이블은 목록에서 걸러진다', async () => {
    // 앞의 3개만 zzcol 컬럼을 가진다. 테이블 이름에는 zzcol 이 없어 컬럼으로만 걸린다.
    const small = createSchemaTableList(10, {
      tablePrefix: 'small_ds_',
      datasetPrefix: '작은 데이터셋 ',
      columns: (i) =>
        i < 3
          ? [
              createSchemaColumn({ columnName: 'id', dataType: 'BIGINT', displayName: '아이디' }),
              createSchemaColumn({ columnName: 'zzcol', displayName: '특수컬럼' }),
            ]
          : [createSchemaColumn({ columnName: 'id', dataType: 'BIGINT', displayName: '아이디' })],
    });
    render(<SchemaExplorer {...base} tables={small} />);
    fireEvent.change(searchBox(), { target: { value: 'zzcol' } });
    await waitFor(() => expect(expandedCount()).toBe(3));
    for (const name of ['small_ds_1', 'small_ds_2', 'small_ds_3']) expect(rowButton(name)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('button', { name: 'small_ds_4' })).not.toBeInTheDocument();
  });
});

describe('SchemaExplorer 접근성 — 검색 이름과 Tab 정지 (WD-1288·WD-526)', () => {
  it('검색 입력은 접근 가능 이름 「테이블 · 컬럼 검색」을 aria-label 로 가진다', () => {
    render(<SchemaExplorer {...base} tables={createSchemaTableList(2, { tablePrefix: 't_', datasetPrefix: '데이터셋 ' })} />);
    const box = screen.getByRole('textbox', { name: '테이블 · 컬럼 검색' });
    expect(box).toHaveAttribute('aria-label', '테이블 · 컬럼 검색');
    expect(box).toHaveAttribute('placeholder', '테이블 · 컬럼 검색...');
  });

  it('테이블이 40개여도 목록이 Tab 순서에 남기는 것은 활성 줄 3개뿐이다(이름·삽입·빠른 쿼리)', () => {
    render(<SchemaExplorer {...base} tables={createSchemaTableList(40, { tablePrefix: 't_', datasetPrefix: '데이터셋 ' })} />);
    const list = screen.getByRole('group', { name: /테이블 목록/ });
    // 목록 안에서 Tab 으로 닿는(tabindex 가 -1 이 아닌) 컨트롤 수 — 예전에는 테이블 수 × 3 = 120개였다
    const tabbable = Array.from(list.querySelectorAll<HTMLElement>('button, [href], input, [tabindex]')).filter(
      (n) => n.tabIndex >= 0 && !(n as HTMLButtonElement).disabled,
    );
    expect(tabbable).toHaveLength(3);
  });
});

describe('SchemaExplorer 검색 0건 뒤 복구 (WD-1395)', () => {
  it('일치 0건 뒤 검색을 지우면 목록과 Tab 정지 하나가 돌아온다', async () => {
    const tables = createSchemaTableList(150, {
      tablePrefix: 'perf_ds_',
      datasetPrefix: '성능 데이터셋 ',
      columns: () => [createSchemaColumn({ columnName: 'id', dataType: 'BIGINT', displayName: '아이디' })],
    });
    render(<SchemaExplorer {...base} tables={tables} />);
    fireEvent.change(searchBox(), { target: { value: 'zz_none' } });
    expect(await screen.findByText('일치하는 테이블이 없습니다')).toBeVisible();
    fireEvent.change(searchBox(), { target: { value: '' } });
    const rows = () =>
      Array.from(screen.getByRole('group', { name: /테이블 목록/ }).querySelectorAll<HTMLElement>('button[aria-expanded]:not([aria-haspopup])'));
    await waitFor(() => expect(rows()).toHaveLength(150));
    expect(rows().filter((n) => n.getAttribute('tabindex') === '0')).toHaveLength(1);
  });
});

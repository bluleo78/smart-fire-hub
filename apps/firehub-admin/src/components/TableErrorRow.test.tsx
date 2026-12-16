/**
 * TableErrorRow 단위 테스트 (WD-1351) — 문구는 role=alert 안(지연 낭독), 동작 버튼은 alert 밖 형제.
 */
import { act, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ANNOUNCE_DELAY_MS } from '@/components/ui/table-empty';

import { TableErrorRow } from './TableErrorRow';

function renderRow(props: Parameters<typeof TableErrorRow>[0]) {
  return render(
    <table>
      <tbody>
        <TableErrorRow {...props} />
      </tbody>
    </table>,
  );
}

describe('TableErrorRow', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('message 가 role=alert(assertive) 안에 렌더된다', () => {
    renderRow({ colSpan: 3, message: 'DB 연결 실패' });
    // 낭독 지연(ANNOUNCE_DELAY_MS)을 넘겨 숨김이 풀린 노드를 확인한다
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_DELAY_MS + 10);
    });
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('aria-live')).toBe('assertive');
    expect(within(alert).getByText('DB 연결 실패')).toBeTruthy();
  });

  it('message 를 주지 않으면 기본 문구', () => {
    renderRow({ colSpan: 3 });
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_DELAY_MS + 10);
    });
    expect(within(screen.getByRole('alert')).getByText('데이터를 불러오는 데 실패했습니다.')).toBeTruthy();
  });

  it('action 은 alert 바깥에 렌더된다', () => {
    renderRow({ colSpan: 3, action: <button type="button">다시 시도</button> });
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_DELAY_MS + 10);
    });
    const button = screen.getByRole('button', { name: '다시 시도' });
    expect(screen.getByRole('alert').contains(button)).toBe(false);
  });
  it('announceKey 가 바뀌면 같은 문구라도 alert 안 노드를 갈아 끼워 다시 낭독한다 (WD-1351)', () => {
    const row = (key: string) => (
      <table>
        <tbody>
          <TableErrorRow colSpan={3} message="계속 실패" announceKey={key} />
        </tbody>
      </table>
    );
    const { rerender } = render(row('1'));
    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_DELAY_MS + 10);
    });
    const first = within(screen.getByRole('alert')).getByText('계속 실패');
    // 같은 키로 다시 그리면 노드가 그대로다 — 낭독되지 않는다
    rerender(row('1'));
    expect(within(screen.getByRole('alert')).getByText('계속 실패')).toBe(first);
    // 실패가 새로 나 키가 바뀌면 새 노드로 바뀐다 — 보조기술이 다시 읽는다
    rerender(row('2'));
    expect(within(screen.getByRole('alert')).getByText('계속 실패')).not.toBe(first);
  });

  // WD-1575: 긴 서버 오류 문구가 셀의 whitespace-nowrap 때문에 표를 가로로 부풀리지 않도록
  // 오류 행 셀 안에 가시폭 상자(data-slot="table-visible-content")를 두고 그 안에서 줄바꿈·좌측 고정되는지 확인한다.
  it('긴 서버 문구는 가시폭 상자 안에서 줄바꿈되고 셀은 좌우 여백을 비운다 (WD-1575)', () => {
    const { container } = renderRow({ colSpan: 5, message: '서버 오류 문구 '.repeat(20), action: <button>다시 시도</button> });
    const cell = container.querySelector('td');
    expect(cell).not.toBeNull();
    // 셀 좌우 여백은 상자가 맡는다(웹 가시폭 상자와 같은 규칙)
    expect(cell!.className).toMatch(/(^|\s)px-0(\s|$)/);
    const box = container.querySelector('[data-slot="table-visible-content"]');
    expect(box).not.toBeNull();
    // 가시폭 상자 클래스는 한 개라도 빠지면 회귀다(줄바꿈·좌측 고정·보이는 폭) — 문자열 일치로 고정한다
    expect(box!.className).toBe('sticky left-0 w-[100cqw] max-w-full px-10 whitespace-normal [overflow-wrap:anywhere]');
    // 문구와 버튼은 모두 그 상자 안에 있다
    expect(box!.textContent).toContain('서버 오류 문구');
    expect(box!.querySelector('button')).not.toBeNull();
  });
});

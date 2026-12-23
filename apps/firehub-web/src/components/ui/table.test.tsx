import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './table';

/**
 * Table 의 stickyHeader prop (WD-1735).
 *
 * happy-dom 은 실제 폭을 재지 못하므로 scrollWidth/clientWidth 를 덮어 넘침을 흉내 내고 class·속성만 본다.
 * 실제로 머리글이 화면 위에 붙는지는 브라우저(E2E)에서 확인한다.
 */
const originalScrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');
const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');

/** 덮었던 폭 속성을 되돌린다 — 원래 HTMLElement 에 없던 속성이면 지운다. */
function restore(name: 'scrollWidth' | 'clientWidth', original: PropertyDescriptor | undefined) {
  if (original) Object.defineProperty(HTMLElement.prototype, name, original);
  else Reflect.deleteProperty(HTMLElement.prototype, name);
}

function mockWidths(scrollWidth: number, clientWidth: number) {
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get: () => scrollWidth });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => clientWidth });
}

/** 표를 그리고 scroll 이벤트로 넘침을 다시 재게 한 뒤 표 상자와 table 을 돌려준다. */
function renderTable(stickyHeader?: boolean) {
  render(
    <Table stickyHeader={stickyHeader}>
      <TableHeader>
        <TableRow>
          <TableHead>이름</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>값</TableCell>
        </TableRow>
      </TableBody>
    </Table>,
  );
  const table = screen.getByRole('table');
  const container = table.parentElement as HTMLElement;
  act(() => {
    fireEvent.scroll(container);
  });
  return { container, table };
}

describe('Table stickyHeader (WD-1735)', () => {
  afterEach(() => {
    restore('scrollWidth', originalScrollWidth);
    restore('clientWidth', originalClientWidth);
  });

  it('stickyHeader 를 주지 않으면 표 상자는 가로 스크롤 상자 그대로다 (WD-1735)', () => {
    mockWidths(327, 327);
    const { container, table } = renderTable();
    expect(container).toHaveClass('overflow-x-auto');
    expect(container).not.toHaveAttribute('data-sticky-header');
    expect(table).not.toHaveClass('not-print:[&>thead]:sticky');
  });

  it('stickyHeader 이고 넘치지 않으면 표 상자를 clip 으로 바꾼다 (WD-1735)', () => {
    mockWidths(327, 327);
    const { container, table } = renderTable(true);
    expect(container).toHaveAttribute('data-sticky-header', 'true');
    expect(container).toHaveClass('overflow-clip');
    expect(container).not.toHaveClass('overflow-x-auto');
    expect(table).toHaveClass('not-print:[&>thead]:sticky', 'not-print:[&>thead]:top-0');
    // 고정 머리글은 불투명해야 뒤로 지나가는 행이 비치지 않는다 — tailwind-merge 가 그라데이션과 함께 지우지 않는지도 본다.
    expect(table).toHaveClass('not-print:[&>thead]:bg-background');
  });

  it('stickyHeader 여도 가로로 넘치면 가로 스크롤을 지킨다 (WD-1735)', () => {
    mockWidths(558, 327);
    const { container, table } = renderTable(true);
    expect(container).toHaveClass('overflow-x-auto');
    expect(container).not.toHaveClass('overflow-clip');
    expect(container).not.toHaveAttribute('data-sticky-header');
    expect(table).not.toHaveClass('not-print:[&>thead]:sticky');
  });

  it('stickyHeader 는 table 요소의 DOM 속성으로 새지 않는다 (WD-1735)', () => {
    mockWidths(327, 327);
    const { table } = renderTable(true);
    expect(table).not.toHaveAttribute('stickyheader');
  });
});

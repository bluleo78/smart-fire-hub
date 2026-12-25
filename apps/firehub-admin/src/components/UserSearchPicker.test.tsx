import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { UserSearchPicker } from '@/components/UserSearchPicker';
import type { PlatformUserSearch } from '@/hooks/usePlatformUserSearch';

// 검색 상태는 호출자가 내려주는 값이라 훅 없이 비활성 모양으로 만든다.
const search = {
  enabled: false,
  results: undefined,
  showError: false,
  showResults: false,
  noResults: false,
  searched: '',
} as unknown as PlatformUserSearch;

const ERROR = 'Owner 사용자를 선택하세요.';

function renderPicker(props: Partial<React.ComponentProps<typeof UserSearchPicker>> = {}) {
  return render(
    <UserSearchPicker
      value={null}
      onChange={vi.fn()}
      keyword=""
      onKeywordChange={vi.fn()}
      search={search}
      label="초기 Owner"
      clearLabel="Owner 선택 해제"
      listLabel="사용자 검색 결과"
      emptyText="검색 결과가 없습니다."
      capNoticeHint="좁혀보세요."
      {...props}
    />,
  );
}

describe('UserSearchPicker 오류', () => {
  it('오류는 도움말·상한 안내·footer 뒤 맨 끝에 그린다', () => {
    const { container } = renderPicker({
      help: <p>도움말</p>,
      footer: <p>푸터</p>,
      error: ERROR,
    });
    const root = container.firstElementChild!;
    expect(root.lastElementChild?.textContent).toBe(ERROR);
    const help = screen.getByText('도움말');
    const errorNode = screen.getByText(ERROR);
    expect(help.compareDocumentPosition(errorNode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('오류가 있으면 입력이 aria-invalid 이고 오류 p 를 aria-describedby 로 가리킨다', () => {
    renderPicker({ error: ERROR });
    const input = screen.getByRole('combobox');
    const errorNode = screen.getByText(ERROR);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(errorNode.id).not.toBe('');
    expect(input).toHaveAttribute('aria-describedby', errorNode.id);
  });

  it('오류 문구는 role="alert" 로 화면 읽기 프로그램에 알린다', () => {
    renderPicker({ error: ERROR });
    expect(screen.getByRole('alert')).toHaveTextContent(ERROR);
  });

  it('오류가 없으면 aria-invalid·aria-describedby 가 없고 오류 p 도 없다', () => {
    renderPicker();
    const input = screen.getByRole('combobox');
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument();
  });

  it('고른 상태에서는 오류를 그리지 않는다', () => {
    renderPicker({ value: { id: 1, name: '박소', email: 'a@b.c' }, error: ERROR });
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument();
  });
});

describe('UserSearchPicker 초점', () => {
  const user = { id: 1, name: '박소유', email: 'owner@example.com' };
  const props = {
    onChange: vi.fn(),
    keyword: '',
    onKeywordChange: vi.fn(),
    search,
    label: '초기 Owner',
    clearLabel: 'Owner 선택 해제',
    listLabel: '사용자 검색 결과',
    emptyText: '검색 결과가 없습니다.',
    capNoticeHint: '좁혀보세요.',
  };

  // 서버 거부로 풀리거나 새 계정 생성으로 골라지는 경우 — 사용자가 누른 것이 아니면 초점을 빼앗지 않는다(WD-1976).
  it('호출자가 value 를 바꾼 것만으로는 초점을 옮기지 않는다', () => {
    const { rerender } = render(<UserSearchPicker {...props} value={null} />);
    rerender(<UserSearchPicker {...props} value={user} />);
    expect(document.body).toHaveFocus();
    rerender(<UserSearchPicker {...props} value={null} />);
    expect(document.body).toHaveFocus();
  });
});

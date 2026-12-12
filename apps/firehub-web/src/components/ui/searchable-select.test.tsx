/**
 * SearchableSelect 단위 테스트 (WD-1404)
 *
 * 감사 로그 사용자 필터가 이 컴포넌트를 쓰도록 바꾸기 위해 더한 aria-label·contentClassName·라벨 한 줄 자르기를 고정한다.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { SearchableSelect } from './searchable-select';

// cmdk 가 쓰는 ResizeObserver·scrollIntoView 가 환경에 따라 없을 수 있어(jsdom 에는 없고 happy-dom 은 빈 구현이 있다) 없을 때만(??=) 이 파일 안에서 최소 스텁을 둔다
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => {};
});

const OPTIONS = [
  { value: 'a', label: '가' },
  { value: 'b', label: '나' },
];

describe('SearchableSelect (WD-1404)', () => {
  it('aria-label 을 트리거 combobox 이름으로 쓴다', () => {
    render(<SearchableSelect aria-label="사용자 필터" options={OPTIONS} value="a" onChange={vi.fn()} />);
    expect(screen.getByRole('combobox', { name: '사용자 필터' })).toBeInTheDocument();
  });

  it('aria-label 이 없으면 트리거에 aria-label 속성이 없다', () => {
    render(<SearchableSelect options={OPTIONS} value="a" onChange={vi.fn()} />);
    expect(screen.getByRole('combobox')).not.toHaveAttribute('aria-label');
  });

  it('선택 라벨을 한 줄로 자른다', () => {
    render(<SearchableSelect options={OPTIONS} value="a" onChange={vi.fn()} />);
    expect(screen.getByRole('combobox').querySelector('span')).toHaveTextContent('가');
    expect(screen.getByText('가')).toHaveClass('truncate');
  });

  it('contentClassName 을 팝업에 붙인다', async () => {
    const user = userEvent.setup();
    render(<SearchableSelect contentClassName="w-80" options={OPTIONS} value="a" onChange={vi.fn()} />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('dialog')).toHaveClass('w-80');
  });

  it('열 때 지금 고른 항목을 강조한다(리뷰 후속)', async () => {
    const user = userEvent.setup();
    render(<SearchableSelect options={OPTIONS} value="b" onChange={vi.fn()} />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('option', { name: '나' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('option', { name: '가' })).toHaveAttribute('aria-selected', 'false');
  });

  it('keywords 로도 검색된다(리뷰 후속)', async () => {
    const user = userEvent.setup();
    render(<SearchableSelect options={[{ value: 'x', label: '표시 이름', keywords: ['hidden-key'] }, { value: 'y', label: '다른 것' }]} onChange={vi.fn()} />);
    await user.click(screen.getByRole('combobox'));
    await user.type(screen.getByRole('combobox', { name: /검색/ }), 'hidden-key');
    expect(screen.getByRole('option', { name: '표시 이름' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '다른 것' })).not.toBeInTheDocument();
  });

  it('이미 고른 값을 다시 고르면 onChange 없이 닫힌다', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<SearchableSelect options={OPTIONS} value="a" onChange={onChange} />);
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByRole('option', { name: '가' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('옵션을 고르면 onChange 에 값을 넘기고 닫힌다', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<SearchableSelect options={OPTIONS} value="a" onChange={onChange} />);
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByText('나'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('라벨이 같은 두 항목이어도 고른 항목 하나만 강조한다(리뷰 후속)', async () => {
    const user = userEvent.setup();
    render(
      <SearchableSelect
        options={[
          { value: '1', label: '홍길동' },
          { value: '2', label: '홍길동' },
        ]}
        value="2"
        onChange={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('combobox'));
    const [first, second] = screen.getAllByRole('option', { name: '홍길동' });
    expect(first).toHaveAttribute('aria-selected', 'false');
    expect(second).toHaveAttribute('aria-selected', 'true');
  });

  it('앞뒤 공백이 있는 라벨도 열 때 강조한다(리뷰 후속)', async () => {
    const user = userEvent.setup();
    render(
      <SearchableSelect
        options={[
          { value: 'a', label: '가' },
          { value: 'b', label: ' 나 ' },
        ]}
        value="b"
        onChange={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('option', { name: '나' })).toHaveAttribute('aria-selected', 'true');
  });

  it('옵션 값(id)이 아니라 라벨로 검색한다(리뷰 후속)', async () => {
    const user = userEvent.setup();
    render(
      <SearchableSelect
        options={[
          { value: '42', label: '가' },
          { value: 'b', label: '나 42호' },
        ]}
        onChange={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('combobox'));
    await user.type(screen.getByRole('combobox', { name: /검색/ }), '42');
    expect(screen.getByRole('option', { name: '나 42호' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '가' })).not.toBeInTheDocument();
  });

  it('이미 비어 있을 때 「선택 안 함」을 고르면 onChange 없이 닫힌다(리뷰 후속)', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<SearchableSelect allowClear options={OPTIONS} onChange={onChange} />);
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByRole('option', { name: '선택 안 함' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('값이 있을 때 「선택 안 함」을 고르면 onChange(undefined)', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<SearchableSelect allowClear options={OPTIONS} value="a" onChange={onChange} />);
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByRole('option', { name: '선택 안 함' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(undefined);
  });
});

describe('SearchableSelect 서버 검색 알림 (WD-1413)', () => {
  it('검색 칸에 입력하면 onSearchChange 로 입력값을 알린다', async () => {
    const user = userEvent.setup();
    const onSearchChange = vi.fn();
    render(<SearchableSelect options={OPTIONS} onChange={vi.fn()} onSearchChange={onSearchChange} />);
    await user.click(screen.getByRole('combobox'));
    await user.type(screen.getByRole('combobox', { name: /검색/ }), '김');
    expect(onSearchChange).toHaveBeenCalledWith('김');
  });

  it('입력 후 팝업을 닫으면 onSearchChange("") 로 알리고, 다시 열면 입력 칸이 비어 있다', async () => {
    const user = userEvent.setup();
    const onSearchChange = vi.fn();
    render(<SearchableSelect options={OPTIONS} onChange={vi.fn()} onSearchChange={onSearchChange} />);
    await user.click(screen.getByRole('combobox'));
    await user.type(screen.getByRole('combobox', { name: /검색/ }), '김');
    onSearchChange.mockClear();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onSearchChange).toHaveBeenCalledWith('');
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('combobox', { name: /검색/ })).toHaveValue('');
  });

  it('loading 이고 일치 항목이 없으면 「검색 중...」, loading 이 아니면 emptyText 를 보인다', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<SearchableSelect loading options={[]} onChange={vi.fn()} emptyText="결과 없음" />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByText('검색 중...')).toBeInTheDocument();
    expect(screen.queryByText('결과 없음')).not.toBeInTheDocument();
    rerender(<SearchableSelect options={[]} onChange={vi.fn()} emptyText="결과 없음" />);
    expect(screen.getByText('결과 없음')).toBeInTheDocument();
    expect(screen.queryByText('검색 중...')).not.toBeInTheDocument();
  });

  it('error 면 빈 목록 문구 대신 errorText 와 「다시 시도」를 보이고, 누르면 onRetry 를 부른다(리뷰)', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(
      <SearchableSelect error errorText="불러오지 못함" onRetry={onRetry} options={[]} onChange={vi.fn()} emptyText="결과 없음" />,
    );
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('alert')).toHaveTextContent('불러오지 못함');
    expect(screen.queryByText('결과 없음')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('error 이면서 loading 이면(다시 불러오는 중) 「검색 중...」이 먼저다(리뷰)', async () => {
    const user = userEvent.setup();
    render(<SearchableSelect error loading options={[]} onChange={vi.fn()} />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByText('검색 중...')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('onRetry 가 없으면 「다시 시도」 버튼을 그리지 않는다(리뷰)', async () => {
    const user = userEvent.setup();
    render(<SearchableSelect error options={[{ value: 'a', label: '가' }]} onChange={vi.fn()} />);
    await user.click(screen.getByRole('combobox'));
    // 남은 항목이 있어도 실패를 알린다
    expect(screen.getByRole('alert')).toHaveTextContent('목록을 불러오지 못했습니다.');
    expect(screen.getByRole('option', { name: '가' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('오류 알림과 「다시 시도」는 listbox 밖(검색 칸과 목록 사이)에 있다(WD-1413 리뷰 후속)', async () => {
    // listbox 는 option·group 만 허용 — 안에 두면 화면 읽기 프로그램이 알림·버튼을 건너뛸 수 있다
    const user = userEvent.setup();
    render(
      <SearchableSelect
        error
        errorText="불러오지 못함"
        onRetry={vi.fn()}
        options={[{ value: 'a', label: '가' }]}
        onChange={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('combobox'));
    const alert = screen.getByRole('alert');
    const listbox = screen.getByRole('listbox');
    expect(listbox).not.toContainElement(alert);
    expect(listbox).not.toContainElement(screen.getByRole('button', { name: '다시 시도' }));
    // 검색 칸 뒤, 목록 앞 — 키보드·읽기 순서가 검색 → 알림 → 목록
    const searchbox = screen.getByRole('combobox', { name: /검색/ });
    expect(searchbox.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(alert.compareDocumentPosition(listbox) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 남은 항목은 그대로 고를 수 있다
    expect(within(listbox).getByRole('option', { name: '가' })).toBeInTheDocument();
  });
});

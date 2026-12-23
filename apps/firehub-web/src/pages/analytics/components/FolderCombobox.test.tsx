/**
 * FolderCombobox 단위 테스트 (WD-1517)
 *
 * 쿼리 저장 대화상자의 폴더 칸이 「검색 + 새 폴더 이름 직접 입력」 콤보박스로 동작하는지 고정한다.
 * 제어 컴포넌트라 작은 하니스로 감싸 onChange 호출을 vi.fn 에 기록하면서 value 도 실제로 갱신한다.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { COMPOSING_ESCAPES, expectKeptOnComposingEscape } from '@/test/ime';

import { FolderCombobox } from './FolderCombobox';

const SEARCH_PLACEHOLDER = '폴더 검색 또는 새 폴더 이름 입력';

/** 제어 컴포넌트 하니스 — 외부 Label 이 트리거 접근 이름을 준다(실제 SaveDialog 와 같은 구성) */
function Harness({
  folders,
  initial = '',
  onChange,
}: {
  folders: string[];
  initial?: string;
  onChange: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <div>
      <label htmlFor="query-folder">폴더</label>
      <FolderCombobox
        id="query-folder"
        value={value}
        folders={folders}
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
      />
    </div>
  );
}

/** 트리거를 눌러 팝업을 열고 검색 칸을 돌려준다 */
async function openPopup(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('combobox', { name: '폴더' }));
  return screen.getByPlaceholderText(SEARCH_PLACEHOLDER);
}

describe('FolderCombobox (WD-1517)', () => {
  it('폴더가 없을 때 입력한 이름이 「새 폴더 「분기 보고」」 항목으로 보이고 고르면 onChange("분기 보고")', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness folders={[]} onChange={onChange} />);
    const input = await openPopup(user);
    await user.type(input, '분기 보고');
    const item = screen.getByRole('option', { name: '새 폴더 「분기 보고」' });
    await user.click(item);
    expect(onChange).toHaveBeenCalledWith('분기 보고');
    expect(screen.getByRole('combobox', { name: '폴더' })).toHaveTextContent('분기 보고');
  });

  it('기존 폴더 「운영」 이 있을 때 「운」 을 치면 기존 폴더는 「운영」 만 보인다(「운」 은 정확히 같지 않아 새 폴더 후보는 따로 나온다)', async () => {
    const user = userEvent.setup();
    render(<Harness folders={['운영', '분석']} onChange={vi.fn()} />);
    const input = await openPopup(user);
    await user.type(input, '운');
    expect(screen.getByRole('option', { name: '운영' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '분석' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '폴더 없음' })).not.toBeInTheDocument();
    // 새 폴더 항목은 「기존 폴더와 자른 값이 정확히 같을 때만」 없다 — 「운」 은 「운영」 과 달라 후보로 남는다
    expect(screen.getByRole('option', { name: '새 폴더 「운」' })).toBeInTheDocument();
  });

  it('기존 폴더 이름을 정확히 치면(앞뒤 공백 포함) 새 폴더 항목이 나오지 않는다', async () => {
    const user = userEvent.setup();
    render(<Harness folders={['운영']} onChange={vi.fn()} />);
    const input = await openPopup(user);
    await user.type(input, '  운영 ');
    expect(screen.getByRole('option', { name: '운영' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /새 폴더/ })).not.toBeInTheDocument();
  });

  it('앞뒤 공백을 넣으면 새 폴더 항목과 onChange 값이 자른 값이다', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness folders={[]} onChange={onChange} />);
    const input = await openPopup(user);
    await user.type(input, '  분기  ');
    await user.click(screen.getByRole('option', { name: '새 폴더 「분기」' }));
    expect(onChange).toHaveBeenCalledWith('분기');
  });

  it.each([
    ['공백만', '   '],
    ['폭 없는 문자(U+200B)만', '\u200B'],
  ])('%s 치면 새 폴더 항목도 길이 안내도 없다', async (_label, typed) => {
    const user = userEvent.setup();
    render(<Harness folders={['운영']} onChange={vi.fn()} />);
    const input = await openPopup(user);
    await user.type(input, typed);
    expect(screen.queryByRole('option', { name: /새 폴더/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('100자는 새 폴더로 고를 수 있고 101자는 항목 대신 「폴더 이름은 100자까지」 안내만 보인다', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness folders={[]} onChange={onChange} />);
    const input = await openPopup(user);
    const name100 = 'a'.repeat(100);
    await user.click(input);
    await user.paste(name100);
    await user.click(screen.getByRole('option', { name: `새 폴더 「${name100}」` }));
    expect(onChange).toHaveBeenCalledWith(name100);

    // 다시 열어 101자 — 안내만 보이고 새 폴더 항목은 없다(앞뒤 공백은 길이에 세지 않는다)
    const input2 = await openPopup(user);
    await user.click(input2);
    await user.paste(` ${'a'.repeat(101)} `);
    expect(screen.getByRole('status')).toHaveTextContent('폴더 이름은 100자까지');
    expect(screen.queryByRole('option', { name: /새 폴더/ })).not.toBeInTheDocument();
  });

  it('「폴더 없음」 을 고르면 onChange("")', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness folders={['운영']} initial="운영" onChange={onChange} />);
    await openPopup(user);
    await user.click(screen.getByRole('option', { name: '폴더 없음' }));
    expect(onChange).toHaveBeenCalledWith('');
    expect(screen.getByRole('combobox', { name: '폴더' })).toHaveTextContent('폴더 선택 (선택사항)');
  });

  it('키보드(Enter 로 열기→입력→ArrowDown→Enter)로 새 폴더를 고르고 닫히면 초점이 트리거로 돌아온다', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness folders={[]} onChange={onChange} />);
    const trigger = screen.getByRole('combobox', { name: '폴더' });
    trigger.focus();
    await user.keyboard('{Enter}');
    await user.keyboard('분기 보고');
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledWith('분기 보고');
    expect(screen.queryByPlaceholderText(SEARCH_PLACEHOLDER)).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('value 가 목록에 없는 새 폴더여도 트리거에 값이 보인다', () => {
    render(<Harness folders={['운영']} initial="신규폴더" onChange={vi.fn()} />);
    expect(screen.getByRole('combobox', { name: '폴더' })).toHaveTextContent('신규폴더');
  });

  it('값이 없으면 트리거에 placeholder 「폴더 선택 (선택사항)」 이 보인다', () => {
    render(<Harness folders={[]} onChange={vi.fn()} />);
    expect(screen.getByRole('combobox', { name: '폴더' })).toHaveTextContent('폴더 선택 (선택사항)');
  });

  it('Esc 로 닫으면 값은 그대로이고 다시 열면 검색어가 비워져 있다', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness folders={['운영']} initial="신규" onChange={onChange} />);
    const input = await openPopup(user);
    await user.type(input, '운');
    await user.keyboard('{Escape}');
    // Esc 는 고르기가 아니다 — 값이 바뀌지 않아야 한다
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('combobox', { name: '폴더' })).toHaveTextContent('신규');
    const input2 = await openPopup(user);
    expect(input2).toHaveValue('');
  });
});

describe('FolderCombobox 한글 조합 Esc (WD-1754)', () => {
  // 저장 대화상자 안의 폴더 칸 — 조합 취소 Esc 가 바깥 대화상자까지 닫으면 입력하던 내용이 모두 사라진다
  it.each(COMPOSING_ESCAPES)('대화상자 안에서도 조합 중 Esc($form)는 검색 칸·대화상자를 남기고, 보통 Esc 한 번은 검색 칸만 닫는다 (WD-1754)', async ({ event }) => {
    const user = userEvent.setup();
    render(
      <Dialog defaultOpen>
        <DialogContent>
          <DialogTitle>쿼리 저장</DialogTitle>
          <DialogDescription>저장할 폴더를 고른다</DialogDescription>
          <Harness folders={['운영']} onChange={vi.fn()} />
        </DialogContent>
      </Dialog>,
    );
    const input = await openPopup(user);

    expectKeptOnComposingEscape(input, event);
    expect(screen.getByText('쿼리 저장')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(input).not.toBeInTheDocument());
    expect(screen.getByText('쿼리 저장')).toBeInTheDocument();
  });
});

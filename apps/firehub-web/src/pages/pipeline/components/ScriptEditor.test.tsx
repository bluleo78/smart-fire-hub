/** 스크립트 편집기 — 부모 값과 문서를 맞추는 일이 사용자 편집으로 세이지 않는지 (WD-1761 리뷰 후속) */
import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import ScriptEditor from './ScriptEditor';

it('CRLF 로 저장된 스크립트를 수정 모드로 열기만 해서는 편집으로 세지 않는다', () => {
  const onChange = vi.fn();
  const props = { value: 'SELECT 1\r\nFROM t', onChange, language: 'SQL' as const };
  const { rerender } = render(<ScriptEditor {...props} readOnly />);
  rerender(<ScriptEditor {...props} readOnly={false} />);
  expect(onChange).not.toHaveBeenCalled();
});

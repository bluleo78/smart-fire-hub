import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { FormField } from './form-field';

/**
 * FormField 필수 칸 접근성 시험 (WD-1254).
 * 별표는 장식이라 접근 가능 이름에서 빼고(aria-hidden), 필수 정보는 입력의 aria-required 로 전한다.
 */
describe('FormField 필수 칸 접근성 (WD-1254)', () => {
  it('required 면 id 가 htmlFor 와 같은 입력에만 aria-required 를 달고, 별표는 aria-hidden 이다', () => {
    render(
      <FormField label="이름" htmlFor="x" required>
        <input id="x" />
        <p>도움말</p>
      </FormField>,
    );
    // 별표가 이름에 섞이지 않아 정확한 이름 「이름」으로 찾힌다(getByLabelText 는 aria-hidden 글자도 세므로 role 이름으로 본다)
    const input = screen.getByRole('textbox', { name: '이름' });
    expect(input).toHaveAttribute('aria-required', 'true');
    expect(screen.getByText('도움말')).not.toHaveAttribute('aria-required');
    expect(screen.getByText('*')).toHaveAttribute('aria-hidden', 'true');
  });

  it('required 가 없으면 입력에 aria-required 를 달지 않는다', () => {
    render(
      <FormField label="이름" htmlFor="x">
        <input id="x" />
      </FormField>,
    );
    expect(screen.getByRole('textbox', { name: '이름' })).not.toHaveAttribute('aria-required');
  });

  // WD-1254 리뷰 후속: 입력이 필수가 아니라고 직접 정했으면 입력이 필수를 알리지 않으므로, 별표가 그 정보를 보조 기술에 남겨야 한다
  it('자식이 aria-required={false} 를 정했으면 그대로 두고 별표를 숨기지 않는다', () => {
    render(
      <FormField label="이름" htmlFor="x" required>
        <input id="x" aria-required={false} />
      </FormField>,
    );
    const input = screen.getByRole('textbox', { name: /^이름/ });
    expect(input).toHaveAttribute('aria-required', 'false');
    expect(screen.getByText('*')).not.toHaveAttribute('aria-hidden');
  });

  it('자식이 required={false} 를 정했으면 aria-required 를 달지 않고 별표를 숨기지 않는다', () => {
    render(
      <FormField label="이름" htmlFor="x" required>
        <input id="x" required={false} />
      </FormField>,
    );
    expect(screen.getByRole('textbox', { name: /^이름/ })).not.toHaveAttribute('aria-required');
    expect(screen.getByText('*')).not.toHaveAttribute('aria-hidden');
  });

  it('div 로 감싼 입력이 aria-required={false} 여도 별표를 숨기지 않는다', () => {
    render(
      <FormField label="이름" htmlFor="x" required>
        <div>
          <input id="x" aria-required={false} />
        </div>
      </FormField>,
    );
    expect(screen.getByText('*')).not.toHaveAttribute('aria-hidden');
  });

  it('자식이 aria-required 나 required 를 참으로 정했으면 그대로 두고 별표를 숨긴다', () => {
    render(
      <>
        <FormField label="이름" htmlFor="x" required>
          <input id="x" aria-required="true" />
        </FormField>
        <FormField label="별명" htmlFor="y" required>
          <input id="y" required />
        </FormField>
      </>,
    );
    expect(screen.getByRole('textbox', { name: '이름' })).toHaveAttribute('aria-required', 'true');
    expect(screen.getByRole('textbox', { name: '별명' })).toBeRequired();
    for (const star of screen.getAllByText('*')) expect(star).toHaveAttribute('aria-hidden', 'true');
  });

  it('화면이 넣은 aria-invalid·aria-describedby 는 덮어쓰지 않는다', () => {
    render(
      <FormField label="이름" htmlFor="x" required>
        <input id="x" aria-invalid aria-describedby="x-error" />
      </FormField>,
    );
    const input = screen.getByRole('textbox', { name: '이름' });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', 'x-error');
    expect(input).toHaveAttribute('aria-required', 'true');
  });

  it('div 로 감싼 입력도 찾아 aria-required 를 달고 별표를 숨긴다', () => {
    render(
      <FormField label="이름" htmlFor="x" required>
        <div>
          <div>
            <input id="x" />
          </div>
          <button type="button">재생성</button>
        </div>
      </FormField>,
    );
    expect(screen.getByRole('textbox', { name: '이름' })).toHaveAttribute('aria-required', 'true');
    expect(screen.getByRole('button', { name: '재생성' })).not.toHaveAttribute('aria-required');
    expect(screen.getByText('*')).toHaveAttribute('aria-hidden', 'true');
  });

  it('입력을 찾지 못하면 별표를 보조 기술에 남긴다 — 필수 정보를 잃지 않게', () => {
    render(
      <FormField label="이름" htmlFor="x" required>
        <input id="other" />
      </FormField>,
    );
    expect(screen.getByText('*')).not.toHaveAttribute('aria-hidden');
  });
});

/**
 * FormField 오류 낭독 시험 (WD-1576).
 * 제출로 오류가 뜬 칸은 role="alert" 로 한 번 낭독되고, 노드 id 는 aria-describedby 가 가리킬 `${htmlFor}-error` 여야 한다.
 */
describe('FormField 오류 낭독 (WD-1576)', () => {
  it('오류가 있으면 오류 문구에 role="alert" 이 있고 id 는 htmlFor-error 이다', () => {
    render(
      <FormField label="아이디" htmlFor="username" error="아이디를 입력하세요">
        <input id="username" />
      </FormField>,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveAttribute('id', 'username-error');
    expect(alert).toHaveTextContent('아이디를 입력하세요');
  });

  it('오류가 없으면 role="alert" 요소가 없다', () => {
    render(
      <FormField label="아이디" htmlFor="username">
        <input id="username" />
      </FormField>,
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

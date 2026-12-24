/**
 * 답변 안 # 링크의 대상 찾기 (WD-1874) — 답변마다 같은 id 가 생기므로 누른 답변 안에서만 찾아야 한다.
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { goToAnswerAnchor } from './answer-anchor';

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

const link = (name: string) => screen.getByText(name);

describe('goToAnswerAnchor (WD-1874)', () => {
  it('답변 둘에 같은 id 가 있으면 누른 답변의 것으로 간다', () => {
    render(
      <>
        <div data-ai-answer>
          <div data-ai-answer-block>
            <p id="user-content-fn-1">첫 답변 각주</p>
          </div>
        </div>
        <div data-ai-answer>
          <div data-ai-answer-block>
            <a>누름</a>
            <p id="user-content-fn-1">둘째 답변 각주</p>
          </div>
        </div>
      </>,
    );

    expect(goToAnswerAnchor(link('누름'), '#user-content-fn-1')).toBe(true);

    const target = screen.getByText('둘째 답변 각주');
    expect(target).toHaveFocus();
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
    expect(vi.mocked(target.scrollIntoView).mock.contexts).toEqual([target]);
  });

  it('한 답변의 블록 둘에 같은 id 가 있으면 누른 블록의 것, 블록에 없으면 답변의 다른 블록에서 찾는다', () => {
    render(
      <div data-ai-answer>
        <div data-ai-answer-block>
          <p id="same">앞 블록</p>
          <p id="only">앞 블록에만</p>
        </div>
        <div data-ai-answer-block>
          <a>누름</a>
          <p id="same">뒤 블록</p>
        </div>
      </div>,
    );

    expect(goToAnswerAnchor(link('누름'), '#same')).toBe(true);
    expect(screen.getByText('뒤 블록')).toHaveFocus();

    expect(goToAnswerAnchor(link('누름'), '#only')).toBe(true);
    expect(screen.getByText('앞 블록에만')).toHaveFocus();
  });

  it.each([
    ['#%EC%9A%94%EC%95%BD', '요약'],
    ['#요약-1', '요약 (둘째)'],
    ['#1-결과-요약', '1. 결과 (요약)'],
    ['#user-content-fn-%EC%A3%BC', '원문 id'],
    ['#%EA%B0%81%EC%A3%BC', '디코딩 id'],
  ])('%s → 「%s」', (hash, name) => {
    render(
      <div data-ai-answer>
        <div data-ai-answer-block>
          <a>누름</a>
          <h2 data-testid="요약">요약</h2>
          <h3 data-testid="요약 (둘째)">요약</h3>
          <h2 data-testid="1. 결과 (요약)">1. 결과 (요약)</h2>
          <p id="user-content-fn-%EC%A3%BC" data-testid="원문 id">가</p>
          <p id="각주" data-testid="디코딩 id">나</p>
        </div>
      </div>,
    );

    expect(goToAnswerAnchor(link('누름'), hash)).toBe(true);
    expect(screen.getByTestId(name)).toHaveFocus();
  });

  it.each(['#없는-곳', '#', '#%E0%A4%A'])('%s 는 false 이고 던지지 않는다', (hash) => {
    render(
      <div data-ai-answer>
        <div data-ai-answer-block>
          <a>누름</a>
          <h2>!!!</h2>
        </div>
      </div>,
    );

    expect(goToAnswerAnchor(link('누름'), hash)).toBe(false);
    expect(document.body).toHaveFocus();
  });
});

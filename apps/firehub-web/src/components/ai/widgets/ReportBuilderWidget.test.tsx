/**
 * ReportBuilderWidget 시험 — 옮긴 E2E: e2e/pages/ai-report-builder.spec.ts 의 위젯 렌더·cards·미리보기 내용·빈 섹션·저장 이동 인자 (WD-1440).
 * 왜 vitest 인가: SSE 로 위젯을 띄우는 부분을 빼면 남는 것은 입력(input) → 섹션 렌더 → 미리보기·저장 콜백이라 컴포넌트 하나로 잴 수 있다.
 * (채팅 SSE → 위젯 대표 흐름·저장 뒤 폼 프리필·미리보기 스크롤 구조는 E2E 에 남는다.)
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import ReportBuilderWidget from './ReportBuilderWidget';

/** E2E REPORT_TOOL_INPUT 과 같은 generate_report 입력 */
const REPORT_INPUT = {
  title: '매출 분석 리포트',
  question: '이번 달 매출이 왜 떨어졌나요?',
  templateStructure: {
    sections: [
      { key: 'executive_summary', label: '핵심 요약', type: 'text', required: true },
      { key: 'key_metrics', label: '주요 지표', type: 'cards', required: true },
      { key: 'root_cause', label: '원인 분석', type: 'list', required: true },
      { key: 'action_items', label: '권장 조치', type: 'recommendation' },
      { key: 'period_comparison', label: '기간 비교', type: 'comparison' },
    ],
    output_format: 'markdown',
  },
  sectionContents: {
    executive_summary: '이번 달 매출은 전월 대비 **15% 감소**했습니다. 주요 원인은 계절적 수요 감소와 경쟁사 프로모션입니다.',
    key_metrics:
      '주요 지표 요약:\n\n```json\n[{"title":"총 매출","value":"₩4,250만","description":"전월 대비 -15%"},{"title":"주문 건수","value":"1,230건","description":"전월 대비 -8%"},{"title":"객단가","value":"₩34,500","description":"전월 대비 -7%"}]\n```',
    root_cause:
      '- **계절적 수요 감소**: 비수기 진입으로 전체 시장 수요 하락\n- **경쟁사 프로모션**: A사의 대규모 할인 행사로 고객 이탈\n- **신규 유입 감소**: 마케팅 예산 축소로 신규 고객 유입률 20% 하락',
    action_items:
      '1. **마케팅 예산 재배분** — SNS 광고 비중 확대 (기대 효과: 신규 유입 15% 증가, 우선순위: 높음)\n2. **멤버십 할인 이벤트** — 기존 고객 재구매 유도 (기대 효과: 객단가 10% 개선, 우선순위: 중간)',
    period_comparison: '이번 달 vs 지난 달: 매출 -15% (₩5,000만 → ₩4,250만)\n이번 달 vs 전년 동기: 매출 +3% (₩4,120만 → ₩4,250만)',
  },
};

type ReportInput = Omit<typeof REPORT_INPUT, 'sectionContents'> & { sectionContents: Record<string, string> };

function renderWidget(input: ReportInput = REPORT_INPUT, onNavigate = vi.fn()) {
  const user = userEvent.setup();
  render(<ReportBuilderWidget input={input} displayMode="side" onNavigate={onNavigate} />);
  return { user, onNavigate };
}

/** 미리보기를 열어 다이얼로그를 돌려준다 */
async function openPreview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: '미리보기' }));
  return screen.findByRole('dialog');
}

describe('위젯 본문 렌더', () => {
  it('제목·원본 질문·섹션 레이블·타입 뱃지·마크다운 볼드가 그려진다', () => {
    renderWidget();
    expect(screen.getByText('매출 분석 리포트')).toBeInTheDocument();
    expect(screen.getByText('"이번 달 매출이 왜 떨어졌나요?"')).toBeInTheDocument();
    for (const label of ['핵심 요약', '주요 지표', '원인 분석']) {
      expect(screen.getByText(label, { exact: true })).toBeInTheDocument();
    }
    const badges = [...document.querySelectorAll('[data-slot="badge"]')].map((b) => b.textContent);
    expect(badges).toEqual(expect.arrayContaining(['text', 'cards', 'list']));
    // 볼드 구간은 strong 으로 렌더링되어 「15% 감소」 만 따로 잡힌다
    expect(screen.getByText('15% 감소').tagName).toBe('STRONG');
  });

  it('섹션 콘텐츠가 없으면 「(내용 없음)」, 있는 섹션은 그대로 보인다', () => {
    renderWidget({ ...REPORT_INPUT, sectionContents: { executive_summary: '요약 내용만 있습니다.' } });
    expect(screen.getByText('요약 내용만 있습니다.')).toBeInTheDocument();
    // 나머지 4개 섹션이 빈 상태
    expect(screen.getAllByText('(내용 없음)')).toHaveLength(4);
  });
});

describe('미리보기 다이얼로그', () => {
  it('cards 섹션의 JSON 이 카드(제목·값·설명)로 파싱되어 표시된다', async () => {
    const { user } = renderWidget();
    const dialog = await openPreview(user);
    for (const text of ['총 매출', '₩4,250만', '전월 대비 -15%', '주문 건수', '1,230건', '객단가', '₩34,500']) {
      expect(within(dialog).getByText(text, { exact: true })).toBeInTheDocument();
    }
  });

  it('모든 섹션·recommendation·comparison 내용을 보이고 「닫기」 로 닫힌다', async () => {
    const { user } = renderWidget();
    const dialog = await openPreview(user);
    for (const label of ['핵심 요약', '주요 지표', '원인 분석', '권장 조치', '기간 비교']) {
      expect(within(dialog).getByText(label, { exact: true })).toBeInTheDocument();
    }
    expect(within(dialog).getByText('마케팅 예산 재배분')).toBeInTheDocument();
    expect(within(dialog).getByText(/₩5,000만 → ₩4,250만/)).toBeInTheDocument();

    // 푸터 닫기 버튼(data-slot=button) — X 의 sr-only 버튼과 구분한다
    await user.click(within(dialog).getAllByRole('button', { name: '닫기' }).find((b) => b.dataset.slot === 'button')!);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('저장 버튼', () => {
  it('리포트 제목을 작업 이름·원본 질문을 분석 프롬프트로 담아 스마트 작업 생성으로 이동을 요청한다(#213 전달부)', async () => {
    const { user, onNavigate } = renderWidget();
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith('/ai-insights/jobs/new', {
      name: '매출 분석 리포트',
      prompt: '이번 달 매출이 왜 떨어졌나요?',
    });
  });
});

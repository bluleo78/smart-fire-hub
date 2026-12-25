/**
 * 스마트 작업 개요 실행 상태 줄 시험 (WD-1550)
 *
 * 「지금 실행」을 눌러도 결과는 1440 첫 화면 밖의 카드와 실행 이력 탭에만 있어 화면과 보조기술
 * 모두로 끝남을 알 수 없었다(WCAG 2.2 AA 4.1.3). 이 파일은 헤더 아래 실행 상태 줄이 실행 id·상태
 * 배지·사유·상세 링크를 보여 주고, 끝남 전이 때 role="status" 로 한 번만 안내하는지를 시험한다.
 *
 * 안내는 role=status 로 찾고 문구로 단언한다 — 이 화면에는 안내 말고도 텍스트가 여럿이라
 * 텍스트 단독 검색은 우연히 다른 자리에 걸릴 수 있기 때문이다.
 */
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { JobExecutionStatusLine, type JobExecutionView } from './JobExecutionStatusLine';

/** 이 시험이 보는 실행 최소형 — 줄은 id·jobId·status·errorMessage·deliveredChannels 만 읽는다 */
function viewFixture(overrides: Partial<JobExecutionView> = {}): JobExecutionView {
  return { id: 7, jobId: 3, status: 'RUNNING', errorMessage: null, deliveredChannels: null, ...overrides };
}

/** 라우터가 필요한 줄(실행 상세 링크)을 올리고 다음 실행으로 다시 그리게 한다 */
function renderLine(execution: JobExecutionView | undefined) {
  const result = render(
    <MemoryRouter>
      <JobExecutionStatusLine execution={execution} />
    </MemoryRouter>,
  );
  const rerenderLine = (next: JobExecutionView | undefined) =>
    result.rerender(
      <MemoryRouter>
        <JobExecutionStatusLine execution={next} />
      </MemoryRouter>,
    );
  return { ...result, rerenderLine };
}

describe('JobExecutionStatusLine — 스마트 작업 개요 실행 상태 줄', () => {
  it('실행 정보가 있으면 줄이 보인다', () => {
    renderLine(viewFixture());

    expect(screen.getByText('실행 #7')).toBeInTheDocument();
    // 상태 낱말·색은 마지막 실행 상태 카드와 같은 함수(getStatusLabel)에서 나온다 — RUNNING 은 「실행중」
    expect(screen.getByText('실행중')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '실행 상세' })).toHaveAttribute(
      'href',
      '/ai-insights/jobs/3/executions/7',
    );
  });

  it('실패하면 사유와 함께 role=status 안내가 한 번 뜬다', () => {
    const { rerenderLine } = renderLine(viewFixture({ status: 'RUNNING' }));
    // 진행 중에는 안내 없음 — 시작 토스트와 안내가 겹쳐 낭독되면 안 되기 때문
    expect(screen.getByRole('status')).toHaveTextContent('');

    rerenderLine(
      viewFixture({ status: 'FAILED', errorMessage: 'AI API 키가 설정되지 않았습니다' }),
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      '실행 #7 실패 — AI API 키가 설정되지 않았습니다',
    );

    // 5초 폴링이 같은 실패를 다시 불러와도 안내 영역은 하나뿐이고 문구가 바뀌지 않는다 —
    // 스크린리더가 같은 안내를 되풀이해 읽지 않기 때문이다(끝남 안내는 한 번만)
    rerenderLine(viewFixture({ status: 'FAILED', errorMessage: 'AI API 키가 설정되지 않았습니다' }));
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent(
      '실행 #7 실패 — AI API 키가 설정되지 않았습니다',
    );
  });

  it('처음부터 끝나 있는 실행은 안내하지 않는다', () => {
    renderLine(viewFixture({ status: 'COMPLETED' }));

    // 첫 관찰은 전이가 아니다 — 이미 끝난 실행을 열 때의 이중 낭독을 막는다
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('건너뜀은 카드와 같은 뱃지와 사유 톤이다', () => {
    // 서버가 실제로 남기는 건너뜀 사유(ProactiveJobAsyncRunner.REASON_TENANT_SUSPENDED) — classifyError
    // 앵커(「실행하지 않았습니다」)에 걸려 getExecutionDisplayStatus 가 SKIPPED 로 바꿔 준다.
    // 진행 중에서 끝남으로 전이를 만들어 안내까지 본다(처음부터 끝난 실행은 안내 없음 — 위 시험).
    const { rerenderLine } = renderLine(viewFixture({ status: 'RUNNING' }));
    rerenderLine(
      viewFixture({ status: 'FAILED', errorMessage: '워크스페이스가 정지되어 실행하지 않았습니다' }),
    );

    // 서버는 건너뜀도 FAILED 로 남긴다 — 카드와 같은 getExecutionDisplayStatus 판정으로 회색 「건너뜀」 뱃지
    expect(screen.getByText('건너뜀')).toBeInTheDocument();
    // 사유 톤도 카드와 같다: 건너뜀은 중립 회색(text-muted-foreground), 실패만 빨강
    expect(screen.getByText('워크스페이스가 정지되어 실행하지 않았습니다')).toHaveClass(
      'text-muted-foreground',
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      '실행 #7 건너뜀 — 워크스페이스가 정지되어 실행하지 않았습니다',
    );
  });

  it('발송 실패는 완료 배지와 주황 사유로 보여 준다', () => {
    // 서버가 실제로 남기는 발송 실패 사유(ProactiveJobAsyncRunner.buildDeliveryFailureMessage) —
    // 리포트는 만들었으므로 서버는 COMPLETED 로 남기고 errorMessage 에만 사유를 적는다(WD-1508).
    // 진행 중에서 끝남으로 전이를 만들어 안내까지 본다(위 「건너뜀」 시험과 같은 방식 — 처음부터 끝난 실행은 안내 없음).
    const { rerenderLine } = renderLine(viewFixture({ status: 'RUNNING' }));
    rerenderLine(
      viewFixture({
        status: 'COMPLETED',
        errorMessage: '리포트 발송 실패 — 보낼 채널 1개(EMAIL) 모두 실패: SMTP 연결 거부',
        // 서버는 발송 채널 전부 실패에만 이 사유를 남긴다 — deliveredChannels 도 카드와 같이 비어 있어야 한다
        deliveredChannels: [],
      }),
    );

    // 발송 실패도 실행 자체는 완료다 — 상태 배지가 FAILED(「실패」)로 읽히면 안 된다
    expect(screen.getByText('완료')).toBeInTheDocument();
    expect(screen.getByText('보내지 못함')).toBeInTheDocument();
    // 사유 톤도 카드와 같다: 발송 실패만 주황(text-caution), 실패의 빨강(text-destructive)이 아니다
    expect(screen.getByTestId('job-execution-reason')).toHaveClass('text-caution');
    expect(screen.getByRole('status')).toHaveTextContent(
      '실행 #7 완료 — 리포트 발송 실패 — 보낼 채널 1개(EMAIL) 모두 실패: SMTP 연결 거부',
    );
  });

  it('채널 하나라도 전달됐으면 발송 실패로 보지 않는다 — 카드와 같은 판정 (WD-1550)', () => {
    // 카드(JobOverviewTab)는 isDeliveryFailed(job.lastExecution) 로 채널까지 견주어 판정한다.
    // 줄이 채널을 빼고 사유만으로 판정하면 같은 실행이 한 화면에서 「발송 실패」(줄)와 「완료」(카드)로 갈린다.
    const { rerenderLine } = renderLine(viewFixture({ status: 'RUNNING' }));
    rerenderLine(
      viewFixture({
        status: 'COMPLETED',
        errorMessage: '보낼 채널 1개(EMAIL) 실패: SMTP 연결 거부',
        deliveredChannels: ['CHAT'],
      }),
    );

    // 일부 성공이라 「보내지 못함」 뱃지가 붙지 않는다
    expect(screen.queryByText('보내지 못함')).not.toBeInTheDocument();
    expect(screen.getByTestId('job-execution-reason')).not.toHaveClass('text-caution');
  });

  it('번호를 모르는 실행은 「새 실행」과 실행중만 보이고 번호·링크가 없다', () => {
    renderLine(viewFixture({ id: null }));

    expect(screen.getByText('새 실행')).toBeInTheDocument();
    expect(screen.getByText('실행중')).toBeInTheDocument();
    expect(screen.queryByText(/#/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('번호 없던 실행이 끝난 채로 번호를 받으면 끝남을 안내한다', () => {
    const { rerenderLine } = renderLine(viewFixture({ id: null }));
    expect(screen.getByRole('status')).toHaveTextContent('');

    rerenderLine(viewFixture({ id: 8, status: 'COMPLETED' }));

    expect(screen.getByRole('status')).toHaveTextContent('실행 #8 완료');
  });

  it('실행이 없으면 아무것도 그리지 않는다', () => {
    const { container } = renderLine(undefined);

    // 아직 시작한 실행이 없을 때(신규 작업·실행 요청 실패) 줄 자체가 생기지 않는다
    expect(container.firstChild).toBeNull();
  });
});

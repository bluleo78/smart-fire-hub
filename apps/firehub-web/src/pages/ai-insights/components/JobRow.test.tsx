import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { ProactiveJob } from '@/api/proactive';
import { Table, TableBody } from '@/components/ui/table';
import { TooltipProvider } from '@/components/ui/tooltip';

import { JobRow } from './JobRow';

// 행이 다시 그려졌는지는 행 안쪽 자식(작업명 링크)의 렌더 횟수로 잰다 — 행이 다시 그려지면 자식 함수도 다시 불린다.
// (Profiler 는 부모가 새 element 로 다시 그리면 memo 와 무관하게 onRender 가 불려 memo 검증에 쓸 수 없다)
const linkRender = vi.hoisted(() => vi.fn());
vi.mock('@/components/TruncatedLink', () => ({
  TruncatedLink: ({ value }: { value: string }) => {
    linkRender();
    return <a href="#x">{value}</a>;
  },
}));

// 부모가 다시 그려도 같은 참조를 넘긴다 — useMinuteNow 가 같은 분 안에서 같은 Date 를 주는 것과 같다(WD-1401)
const FIXED_NOW = new Date(1_000);

const job = {
  id: 1,
  name: '일일 리포트',
  enabled: true,
  triggerType: 'SCHEDULE',
  cronExpression: '0 9 * * *',
  timezone: 'Asia/Seoul',
  nextExecuteAt: '2026-12-12T00:00:00',
  lastExecutedAt: null,
  lastExecution: null,
  config: { channels: ['CHAT'] },
} as unknown as ProactiveJob;

const handlers = { onToggle: vi.fn(), onClone: vi.fn(), onExecute: vi.fn() };

/** 행과 무관한 부모 상태만 바꿔 다시 그리게 하는 래퍼 — 렌더마다 새 JobRow element 를 만든다 */
function Parent({ requestedEnabled, row = job }: { requestedEnabled?: boolean; row?: ProactiveJob }) {
  const [count, setCount] = useState(0);
  return (
    <MemoryRouter>
      <button onClick={() => setCount((c) => c + 1)}>부모 {count}</button>
      <TooltipProvider>
        <Table>
          <TableBody>
            <JobRow
              job={row}
              now={FIXED_NOW}
              canWrite
              requestedEnabled={requestedEnabled}
              cloneDisabled={false}
              executePending={false}
              executeDisabled={false}
              {...handlers}
            />
          </TableBody>
        </Table>
      </TooltipProvider>
    </MemoryRouter>
  );
}

describe('JobRow (WD-1401)', () => {
  // Table 래퍼가 가로 스크롤 판정에 ResizeObserver 를 쓰는데 jsdom 에는 없다
  beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });

  it('같은 props 로 부모가 다시 그려도 행은 다시 그리지 않는다', () => {
    linkRender.mockClear();
    render(<Parent />);
    expect(screen.getByText('일일 리포트')).toBeInTheDocument();
    expect(linkRender).toHaveBeenCalledTimes(1);

    act(() => screen.getByRole('button', { name: '부모 0' }).click());
    expect(screen.getByRole('button', { name: '부모 1' })).toBeInTheDocument();
    expect(linkRender).toHaveBeenCalledTimes(1);
  });

  it('행 props 가 바뀌면 그 행은 다시 그린다', () => {
    linkRender.mockClear();
    const { rerender } = render(<Parent />);
    rerender(<Parent requestedEnabled={false} />);
    expect(linkRender).toHaveBeenCalledTimes(2);
  });

  // WD-1485 — 채널이 없는 작업은 서버가 채팅으로 보내므로 목록 「전달 채널」 칸에도 채팅으로 보인다
  describe('전달 채널 칸 (WD-1485)', () => {
    const withConfig = (config: unknown) => ({ ...job, config }) as unknown as ProactiveJob;

    it.each([
      ['빈 config', {}],
      ['channels null', { channels: null }],
      ['channels 빈 배열', { channels: [] }],
    ])('%s 이면 기본값인 「채팅」을 보인다', (_name, config) => {
      render(<Parent row={withConfig(config)} />);
      expect(screen.getByTestId('channel-summary')).toHaveTextContent(/^채팅$/);
    });

    it.each([
      ['문자열', { channels: 'CHAT' }],
      ['맵', { channels: {} }],
    ])('channels 가 %s 이면 「-」', (_name, config) => {
      render(<Parent row={withConfig(config)} />);
      expect(screen.queryByText('채팅')).not.toBeInTheDocument();
      expect(screen.getByTestId('channel-summary')).toHaveTextContent(/^-$/);
    });

    // WD-1486: 서버 읽기 규칙(type trim·대문자, 읽을 항목 없는 목록은 전달 안 됨)과 같게 보인다
    it.each([
      ['소문자 문자열', { channels: ['webhook'] }, /^웹훅\(전달 안 됨\)$/],
      ['공백·소문자 type 객체', { channels: [{ type: ' email ' }] }, /^이메일$/],
    ])('channels 가 %s 이면 정규화한 라벨을 보인다', (_name, config, label) => {
      render(<Parent row={withConfig(config)} />);
      expect(screen.getByTestId('channel-summary')).toHaveTextContent(label);
    });

    it.each([
      ['빈 객체 항목', { channels: [{}] }],
      ['type null 항목', { channels: [{ type: null }] }],
      ['숫자 항목', { channels: [42] }],
    ])('읽을 항목이 없는 목록(%s)은 「-」이고 기본값 채팅으로 채우지 않는다', (_name, config) => {
      render(<Parent row={withConfig(config)} />);
      expect(screen.getByTestId('channel-summary')).toHaveTextContent(/^-$/);
    });

    // WD-1489: 모르는 type 은 서버가 어디에도 안 보내므로 숨기고, 목록 아닌 수신자 필드는 수에 세지 않는다
    it.each([
      ['모르는 type 문자열', { channels: ['SMS'] }],
      ['모르는 type 객체', { channels: [{ type: 'SMS' }] }],
    ])('%s 뿐이면 「-」', (_name, config) => {
      render(<Parent row={withConfig(config)} />);
      expect(screen.getByTestId('channel-summary')).toHaveTextContent(/^-$/);
    });

    it('문자열 recipientUserIds 는 수신자 수에 세지 않아 라벨만 「채팅」이다', () => {
      render(<Parent row={withConfig({ channels: [{ type: 'CHAT', recipientUserIds: '12' }] })} />);
      expect(screen.getByTestId('channel-summary')).toHaveTextContent(/^채팅$/);
    });

    it('기존 문자열·객체 형식 표시는 그대로다', () => {
      render(<Parent row={withConfig({ channels: [{ type: 'CHAT', recipientUserIds: [1, 2], recipientEmails: [] }] })} />);
      expect(screen.getByText('채팅 2')).toBeInTheDocument();
    });
  });

  // WD-1492: 서버가 보내지 않는 채널은 라벨 뒤에 「(전달 안 됨)」을 붙인다
  describe('전달 안 되는 채널 (WD-1492)', () => {
    const withConfig = (config: unknown) => ({ ...job, config }) as unknown as ProactiveJob;
    it.each([
      ['Slack 문자열', { channels: ['SLACK'] }, /^Slack\(전달 안 됨\)$/],
      ['카카오 문자열', { channels: ['KAKAO'] }, /^카카오 알림톡\(전달 안 됨\)$/],
      ['카카오 객체', { channels: [{ type: 'KAKAO' }] }, /^카카오 알림톡\(전달 안 됨\)$/],
      ['웹훅 객체', { channels: [{ type: 'WEBHOOK' }] }, /^웹훅\(전달 안 됨\)$/],
      [
        '채팅 + Slack',
        { channels: [{ type: 'CHAT', recipientUserIds: [2, 3] }, { type: 'SLACK' }] },
        /^채팅 2 \/ Slack\(전달 안 됨\)$/,
      ],
    ])('%s', (_name, config, text) => {
      render(<Parent row={withConfig(config)} />);
      expect(screen.getByTestId('channel-summary')).toHaveTextContent(text);
    });
  });

  // WD-1470 — 폴러는 trigger_type ANOMALY/BOTH 만 폴링한다. SCHEDULE 에 옛 enabled=true 가 남아도 「미동작」 안내는 거짓이다.
  describe('이상 탐지 미동작 안내 (WD-1470)', () => {
    const withAnomaly = (triggerType: string): ProactiveJob =>
      ({
        ...job,
        triggerType,
        config: { channels: ['CHAT'], anomaly: { enabled: true, metrics: [] } },
      }) as unknown as ProactiveJob;

    it('SCHEDULE 작업은 enabled=true·메트릭 0개여도 안내를 보이지 않는다', () => {
      render(<Parent row={withAnomaly('SCHEDULE')} />);
      expect(screen.getByText('일일 리포트')).toBeInTheDocument();
      expect(screen.queryByTestId('anomaly-idle')).not.toBeInTheDocument();
    });

    it('ANOMALY 작업은 enabled=true·메트릭 0개면 안내를 보인다', () => {
      render(<Parent row={withAnomaly('ANOMALY')} />);
      expect(screen.getByTestId('anomaly-idle')).toBeInTheDocument();
    });

    // WD-1475 리뷰 후속 — enabled 키가 없는 기존 설정은 폴러가 트리거 유형만으로 폴링하므로 켜짐으로 보고, 명시적 false 만 꺼짐이다.
    it('enabled 키가 없는 ANOMALY 작업도 메트릭 0개면 안내를 보인다', () => {
      const row = { ...withAnomaly('ANOMALY'), config: { channels: ['CHAT'], anomaly: { metrics: [] } } } as unknown as ProactiveJob;
      render(<Parent row={row} />);
      expect(screen.getByTestId('anomaly-idle')).toBeInTheDocument();
    });

    it('enabled=false 인 ANOMALY 작업은 메트릭 0개여도 안내를 보이지 않는다', () => {
      const row = { ...withAnomaly('ANOMALY'), config: { channels: ['CHAT'], anomaly: { enabled: false, metrics: [] } } } as unknown as ProactiveJob;
      render(<Parent row={row} />);
      expect(screen.queryByTestId('anomaly-idle')).not.toBeInTheDocument();
    });
  });
});

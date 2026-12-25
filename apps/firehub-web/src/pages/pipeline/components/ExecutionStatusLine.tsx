/* eslint-disable react-refresh/only-export-components -- 개요 줄(컴포넌트)과 실행 상세 요약이 함께 쓰는 useTerminalAnnounce 훅을 한 파일에 둔다(WD-1549) — 끝남 규칙이 갈라지지 않게 */
import { X } from 'lucide-react';
import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { getStatusBadgeVariant, getStatusLabel } from '@/lib/formatters';
import type { ExecutionDetailResponse } from '@/types/pipeline';

/** 끝남으로 보는 상태 — 진행 중(PENDING·RUNNING)에는 안내를 만들지 않는다(중복 낭독 방지) */
type TerminalStatus = 'COMPLETED' | 'FAILED' | 'CANCELLED';

type AnnounceState = {
  /** 마지막으로 본 실행 id — null 은 아직 본 실행이 없다 */
  id: number | null;
  /** 마지막으로 본 실행 상태 — 전이(상태가 바뀌었는지)를 가려내는 기준(일반형이라 문자열로 둔다) */
  status: string | null;
  /** 끝남을 처음 관찰할 때 한 번 채운 안내 문구 — 이미 있으면 다시 만들지 않는다 */
  announce: string;
};

function isTerminalStatus(status: ExecutionDetailResponse['status']): status is TerminalStatus {
  return status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED';
}

/**
 * 끝남 안내 문구(WD-1549) — `실행 #<id> 완료` · `실행 #<id> 실패 — <첫 실패 스텝>` · `실행 #<id> 취소됨`.
 *
 * 실패에 스텝 이름을 붙이는 이유: 개요에서 "무엇이 망했는지"를 한 줄로 짚어 주지 않으면 사용자가
 * 실행 이력 탭을 열어 오류를 찾아야 한다. 스텝 실행 기록이 하나도 없는 실행(실행 전 실패)은 이름을
 * 붙일 수 없으므로 실패 사실만 말한다.
 */
function terminalMessage(execution: Pick<ExecutionDetailResponse, 'id' | 'status' | 'stepExecutions'>): string {
  const head = `실행 #${execution.id}`;
  if (execution.status === 'COMPLETED') return `${head} 완료`;
  if (execution.status === 'CANCELLED') return `${head} 취소됨`;
  const failedStep = execution.stepExecutions.find((s) => s.status === 'FAILED');
  return failedStep ? `${head} 실패 — ${failedStep.stepName}` : `${head} 실패`;
}

/**
 * 실행 상태가 끝남으로 **바뀌는 순간 한 번만** 안내 문구를 돌려주는 일반형 훅(WD-1550).
 *
 * 왜 일반형인가: 끝남 판정(`isTerminal`)과 안내 문구(`messageOf`)를 인자로 받으므로 파이프라인
 * 실행(이 아래 `useTerminalAnnounce`)뿐 아니라 스마트 작업 실행 같은 다른 도메인에서도 전이 로직을
 * 그대로 재사용한다 — 끝남 안내를 「한 번만」 하는 규칙이 화면마다 갈라지지 않게 하기 위해서다.
 *
 * 전이 규칙(WD-1549 그대로):
 * - 번호를 모르던 실행(id null, 상태 있음)에 번호가 생기면 같은 실행으로 이어 본다 — 끝난 상태로 왔으면
 *   안내한다(WD-2009, 「지금 실행」 직후 첫 재조회에 이미 끝나 있을 수 있다).
 * - 새 실행 id 면 이전 안내를 지운다(99 완료 안내가 100 실행에 남지 않게). 첫 관찰은 전이가
 *   아니므로 끝난 채로 들어와도 안내하지 않는다 — 이미 끝난 실행을 열 때의 이중 낭독을 막는다.
 * - 상태가 바뀌었을 때만 기준값을 갱신하고, 끝남이면서 아직 안내가 없을 때만 문구를 채운다.
 *   3초·5초 폴링이 같은 끝남 상태를 계속 불러와도 문구가 다시 만들어지지 않는다 —
 *   스크린리더가 완료 안내를 되풀이해 읽지 않기 위해서다.
 *
 * effect 가 아니라 렌더 중 setState 로 조정한다(React 공식 "prop 변경에 맞춰 state 조정" 패턴,
 * `useLastPageInfo` 와 같은 꼴) — effect 안에서 setState 를 부르면 `react-hooks/set-state-in-effect` 가
 * 막는 cascading render 가 생긴다. 이전 값(id·status)을 같은 상태에 들고 있다가 달라졌을 때만,
 * 같은 렌더 사이클 안에서 갱신한다.
 *
 * @param execution 실행(없으면 아직 시작한 실행이 없다) — id 가 바뀌면 이전 안내를 지운다
 * @param isTerminal 어떤 상태를 끝남으로 볼지 — 진행 중(PENDING·RUNNING 등)에는 안내를 만들지 않는다
 * @param messageOf 끝남을 처음 관찰할 때 한 번 부를 문구 함수
 * @returns 끝남이 될 때까지 빈 문자열, 끝남을 처음 관찰하면 안내 문구 한 줄
 */
export function useTerminalAnnounceWith<T extends { id: number | null; status: string }>(
  execution: T | undefined,
  isTerminal: (status: T['status']) => boolean,
  messageOf: (execution: T) => string,
): string {
  const [state, setState] = useState<AnnounceState>({ id: null, status: null, announce: '' });

  let current = state;
  // 번호 없던 실행이 번호를 받은 것은 새 실행이 아니라 같은 실행의 전이다(WD-2009)
  const wasUnnumbered = state.id === null && state.status !== null;
  if (execution === undefined || (execution.id !== state.id && !wasUnnumbered)) {
    // 새 실행 id — 이전 런의 끝남 안내를 지운다(99 완료 안내가 100 실행에 남지 않게).
    // 첫 관찰은 전이가 아니므로 끝난 채로 들어와도 안내하지 않는다 — 이미 끝난 실행을 열 때의 이중 낭독을 막는다.
    current = { id: execution?.id ?? null, status: execution?.status ?? null, announce: '' };
  } else if (execution.status !== state.status || execution.id !== state.id) {
    // 상태가 바뀌었다 — 기준값은 항상 갱신하고, 끝남이면서 아직 안내가 없을 때만 문구를 채운다.
    current = { ...state, id: execution.id, status: execution.status };
    if (isTerminal(execution.status) && state.announce === '') {
      current = { ...current, announce: messageOf(execution) };
    }
  }
  // 값이 실제로 바뀌었을 때만 setState — execution 이 없을 때는 새 객체를 만들어도 값이 같다.
  // 참조 비교로 따지면 렌더마다 같은 값의 새 객체를 세팅해 무한 리렌더가 된다.
  if (current.id !== state.id || current.status !== state.status || current.announce !== state.announce) {
    setState(current);
  }

  return current.announce;
}

/**
 * 파이프라인 실행 끝남 안내(WD-1549) — `useTerminalAnnounceWith` 에 파이프라인의 끝남 판정과
 * 기본 문구를 끼워 넣은 래퍼(WD-1550). 전이(한 번만 안내하기) 규칙은 일반형 훅 쪽에 있고,
 * 이 함수는 시그니처·문구를 WD-1549 호출처 2곳(ExecutionStatusLine·ExecutionStepPanel)에 그대로 둔다.
 *
 * @param execution 실행 상세(없으면 아직 시작한 실행이 없다) — id 가 바뀌면 이전 안내를 지운다
 * @returns 끝남이 될 때까지 빈 문자열, 끝남을 처음 관찰하면 안내 문구 한 줄
 */
export function useTerminalAnnounce(
  execution: Pick<ExecutionDetailResponse, 'id' | 'status' | 'stepExecutions'> | undefined,
): string {
  return useTerminalAnnounceWith(execution, isTerminalStatus, terminalMessage);
}

interface ExecutionStatusLineProps {
  /** 지금 라이브로 보고 있는 실행 — 없으면(실행 전·요청 실패) 줄 자체를 그리지 않는다 */
  execution: ExecutionDetailResponse | undefined;
  /** 닫기 버튼 — 줄을 닫으면 페이지가 liveExecId 를 비워 다시 뜨지 않게 한다 */
  onDismiss: () => void;
}

/**
 * 파이프라인 개요 헤더 아래 실행 상태 줄(WD-1549).
 *
 * 왜 개요에 이 줄이 있는가: 「실행」을 눌러도 시작 토스트뿐이라 실행 중·완료·실패를 화면과
 * 보조기술 모두로 알 수 없었다(WCAG 2.2 AA 4.1.3). 시작한 자리에서 진행과 끝남을 함께 보여,
 * 실행 이력 탭을 열지 않아도 진행 상황을 알 수 있게 한다.
 *
 * 안내(끝남 문구)는 같은 줄 안에 보이는 텍스트로 둔다 — sr-only 로 따로 두면 보이는 줄과
 * 안내가 어긋나(줄은 완료인데 안내는 비어 있음) 스크린리더 사용자만 다른 화면을 보게 된다.
 */
export function ExecutionStatusLine({ execution, onDismiss }: ExecutionStatusLineProps) {
  // 훅은 조건 밖에서 부른다 — hooks 규칙(실행이 없을 때는 빈 안내를 돌려준다)
  const announce = useTerminalAnnounce(execution);
  if (!execution) return null;

  // 단계 n/m 의 끝난 수 — PENDING·RUNNING 은 아직 진행 중이라 세지 않는다(전체는 기록 수 그대로)
  const doneSteps = execution.stepExecutions.filter((s) => s.status !== 'PENDING' && s.status !== 'RUNNING').length;

  return (
    <div className="mx-4 mb-2 flex flex-wrap items-center gap-2 text-sm">
      <span className="font-medium">실행 #{execution.id}</span>
      <Badge variant={getStatusBadgeVariant(execution.status)}>{getStatusLabel(execution.status)}</Badge>
      <span className="text-muted-foreground">
        단계 {doneSteps}/{execution.stepExecutions.length}
      </span>
      {/* 390 폭에서 줄바꿈돼도 링크·닫기 버튼이 잘리지 않게(전역 제약) */}
      <RouterLink
        to={`/pipelines/${execution.pipelineId}/executions/${execution.id}`}
        className="text-primary underline-offset-4 hover:underline shrink-0"
      >
        실행 상세
      </RouterLink>
      <span role="status" className="text-muted-foreground">
        {announce}
      </span>
      <Button variant="ghost" size="icon-sm" aria-label="실행 상태 닫기" onClick={onDismiss} className="shrink-0">
        <X className="h-4 w-4" aria-hidden="true" />
      </Button>
    </div>
  );
}

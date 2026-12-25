import { X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';

import { DurationText } from '@/components/pipeline/DurationText';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { RestrictedNotice } from '@/components/ui/restricted-notice';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { formatDate, getStatusBadgeVariant, getStatusLabel } from '@/lib/formatters';
import type { ExecutionDetailResponse, PipelineStepResponse, StepExecutionResponse } from '@/types/pipeline';

import { deletedStepExecutions, findStepDefinition, findStepExecution } from '../utils/step-execution';
import { RestrictedLabel } from './DatasetCombobox';
// 개요 상태 줄과 같은 파일의 끝남 안내 훅 — 규칙(전이 때 한 번만)이 두 화면에서 갈라지지 않게 한 곳에서 쓴다(WD-1549)
import { useTerminalAnnounce } from './ExecutionStatusLine';

interface ExecutionStepPanelProps {
  execution: ExecutionDetailResponse;
  /**
   * DAG 에서 선택한 스텝(없으면 요약 화면). name 은 헤더 표시용, id 는 실행 기록을 찾는 서버 스텝 id 다(WD-108) —
   * 저장 전 새 스텝은 id 가 없다.
   */
  selectedStep?: { id?: number; name: string };
  onClose: () => void;
  /**
   * 현재 파이프라인 정의의 스텝(WD-209) — 취소된 실행 요약의 「취소 전에 완료된 스텝」 출력 데이터셋 이름과,
   * 완료된 스텝 상세의 「데이터셋」 줄(WD-1957)을 찾는 데 쓴다.
   * 스텝 실행 기록에는 출력 데이터셋이 남지 않아(스냅샷 없음) 기록의 stepId 로 정의를 찾아 붙인다. 없으면 스텝 이름만 보인다.
   */
  pipelineSteps?: PipelineStepResponse[];
  /**
   * 이 실행 뒤에 파이프라인이 수정됐는지(WD-1957) — 실행 기록에는 출력 데이터셋이 남지 않아 「데이터셋」 줄은 지금 정의의 것이라,
   * 옛 실행이 쓴 데이터셋과 다를 수 있음을 알리는 데 쓴다.
   */
  definitionChanged?: boolean;
}

/**
 * 실행 기록 오류 표시 — 원문이 가려졌으면(WD-27, 서버 errorMasked) 제한 상태 블록, 아니면 빨간 원문 블록.
 *
 * 왜 나누는가: 빨간 고정폭 <pre> 는 "기계가 뱉은 오류 원문"의 시각 언어라, 권한 안내를 거기에 넣으면 또 하나의 시스템 오류처럼 읽혀
 * 재실행·문의로 이어진다(디자인 검토). 실패 신호는 상태 배지와 안내 문장이 이미 담당하므로, 가림 문구는 다른 제한 상태(task-3 "열람 권한
 * 없음")와 같은 muted + Lock 으로 보여 준다 — 오류색·role=alert·재시도 없음.
 */
function ExecutionErrorBody({ errorMessage, errorMasked }: { errorMessage: string; errorMasked?: boolean }) {
  if (errorMasked) {
    return <RestrictedNotice message={errorMessage} />;
  }
  // 개발자 디버깅용 기술적 원문 — 최대 높이 제한 + 스크롤
  return (
    <pre className="bg-destructive/10 text-destructive p-3 rounded text-xs overflow-auto max-h-[200px] whitespace-pre-wrap break-words">
      {errorMessage}
    </pre>
  );
}

/**
 * 건너뜀(SKIPPED) 스텝 안내(WD-111) — 오류가 아니라 실행하지 않은 이유이므로 오류 문구·빨간 원문 블록을 쓰지 않고 중립 문장 하나로 보여 준다.
 *
 * 저장된 문구는 쓰지 않는다: 옛 실행 기록에는 영어 "Dependency failed or skipped" 가 남아 있고(마이그레이션으로 바꾸지 않음), 원문이 가려진
 * 조회자(WD-27)에게는 가림 문구가 온다. 어느 쪽이든 SKIPPED 의 뜻은 하나라 상태만으로 같은 안내를 낸다.
 *
 * 첫 문장은 서버 `PipelineSqlErrorMessages.SKIPPED_MESSAGE`(firehub-api)와 같다 — 문구를 바꾸면 함께 고칠 것.
 */
function SkippedStepNotice() {
  return (
    <>
      <Separator />
      <div className="space-y-2" data-testid="skipped-step-notice">
        <p className="text-muted-foreground text-xs font-medium">건너뛴 이유</p>
        <p className="text-xs text-muted-foreground">
          선행 스텝이 실패하거나 건너뛰어져 이 스텝은 실행하지 않았습니다. 선행 스텝의 오류를 해결한 뒤 다시 실행하세요.
        </p>
      </div>
    </>
  );
}

/**
 * 실행 취소로 건너뛴 스텝에 서버가 남기는 문구(WD-153) — 서버 문구와 같아야 한다(firehub-api 와 함께 고칠 것).
 * 이 문구가 저장된 SKIPPED 는 "선행 스텝 실패" 가 아니라 취소 때문이므로 고정 안내 대신 이 사유를 보여 준다.
 */
const CANCEL_SKIPPED_MESSAGE = '실행이 취소되어 이 스텝은 실행하지 않았습니다.';

/**
 * 취소로 실행하지 않은 SKIPPED 스텝인지(WD-153).
 * 저장 문구가 취소 문구로 시작하면 취소다. 원문이 가려진 조회자(WD-27)는 문구를 볼 수 없으므로, 실행이 CANCELLED 이고
 * 가려진 경우도 취소로 본다 — 그러지 않으면 "선행 스텝이 실패…" 라는 사실과 다른 안내가 나온다.
 */
function isCancelSkipped(step: StepExecutionResponse, executionStatus?: ExecutionDetailResponse['status']) {
  if (step.status !== 'SKIPPED') return false;
  if (step.errorMessage?.startsWith(CANCEL_SKIPPED_MESSAGE)) return true;
  return executionStatus === 'CANCELLED' && !!step.errorMasked;
}

/** 취소로 건너뛴 스텝 안내(WD-153) — 건너뜀 안내(WD-111)와 같은 중립 문장 형식으로 취소 사유를 보여 준다. */
function CancelSkippedStepNotice() {
  return (
    <>
      <Separator />
      <div className="space-y-2" data-testid="skipped-step-notice">
        <p className="text-muted-foreground text-xs font-medium">건너뛴 이유</p>
        <p className="text-xs text-muted-foreground">{CANCEL_SKIPPED_MESSAGE}</p>
      </div>
    </>
  );
}

/**
 * 취소가 닿았을 때 진행 중이던(CANCELLED) 스텝 안내(WD-153).
 *
 * 실패가 아니라 사용자가 멈춘 것이므로 빨간 「오류 상세」 블록·"스텝 설정을 확인하세요" 를 쓰지 않는다. 서버 문구에는
 * 취소 전까지 적재된 행 수나 REPLACE 원본 유지 여부가 담기므로 그대로 보여 준다. 원문이 가려졌으면(WD-27) 제한 상태 블록.
 */
function CancelledStepNotice({ step }: { step: StepExecutionResponse }) {
  return (
    <>
      <Separator />
      <div className="space-y-2" data-testid="cancelled-step-notice">
        <p className="text-muted-foreground text-xs font-medium">취소 내용</p>
        {step.errorMasked && step.errorMessage ? (
          <RestrictedNotice message={step.errorMessage} />
        ) : (
          <p className="text-xs text-muted-foreground">
            {step.errorMessage || '사용자가 실행을 취소해 이 스텝은 도중에 멈췄습니다.'}
          </p>
        )}
      </div>
    </>
  );
}

/**
 * 완료된 스텝의 결과 「데이터셋」 줄(WD-1957) — 실행 화면에서 바로 데이터셋 상세로 간다.
 * 이름이 null 이면 조회자가 볼 수 없는 데이터셋이라 이름도 id 도 화면·링크에 드러내지 않는다(WD-1306).
 * 실행 뒤 정의가 바뀌었으면 링크 아래에 지금 설정의 데이터셋이라고 알린다 — 권한이 없으면 보여 주는 데이터셋이 없으므로 안내하지 않는다.
 */
function StepOutputDataset({
  definition,
  definitionChanged,
}: {
  definition: PipelineStepResponse;
  definitionChanged?: boolean;
}) {
  return (
    <div className="flex items-start gap-2" data-testid="step-output-dataset">
      <span className="text-muted-foreground w-16 shrink-0">데이터셋</span>
      {/* 긴 데이터셋 이름은 패널 폭 안에서 여러 줄로 접는다 */}
      <div className="min-w-0 break-words">
        {definition.outputDatasetName != null ? (
          <>
            <Link to={`/data/datasets/${definition.outputDatasetId}`} className="underline underline-offset-2 hover:text-primary">
              {definition.outputDatasetName}
            </Link>
            {definitionChanged && (
              <p className="text-xs text-muted-foreground break-keep">
                실행 뒤 파이프라인이 수정되어, 지금 설정의 출력 데이터셋을 보여 줍니다.
              </p>
            )}
          </>
        ) : (
          <span className="flex items-center gap-1 text-muted-foreground">
            <RestrictedLabel />
          </span>
        )}
      </div>
    </div>
  );
}

function StepDetails({
  step,
  executionStatus,
  definition,
  definitionChanged,
}: {
  step: StepExecutionResponse;
  /** 이 스텝이 속한 실행의 상태 — 가려진 SKIPPED 가 취소 때문인지 판별하는 데 쓴다(WD-153). */
  executionStatus?: ExecutionDetailResponse['status'];
  /** 현재 정의에서 찾은 이 스텝(WD-1957) — 실행 뒤 삭제된 스텝이면 없다. */
  definition?: PipelineStepResponse;
  /** 실행 뒤 파이프라인이 수정됐는지(WD-1957) — 「데이터셋」 줄의 안내에 쓴다. */
  definitionChanged?: boolean;
}) {
  return (
    <div className="flex-1 min-h-0">
      <ScrollArea className="h-full">
        <div className="p-4 space-y-3 text-sm">
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground w-16 shrink-0">상태</span>
          <Badge variant={getStatusBadgeVariant(step.status)}>
            {getStatusLabel(step.status)}
          </Badge>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-muted-foreground w-16 shrink-0">시작</span>
          <span>{formatDate(step.startedAt)}</span>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-muted-foreground w-16 shrink-0">소요</span>
          <span>
            <DurationText
              startedAt={step.startedAt}
              completedAt={step.completedAt}
              running={step.status === 'RUNNING'}
            />
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-muted-foreground w-16 shrink-0">출력행</span>
          <span>{step.outputRows != null ? step.outputRows.toLocaleString() : '-'}</span>
        </div>

        {/* 결과가 확정된 완료 스텝이고 출력 데이터셋이 있을 때만(WD-1957) */}
        {step.status === 'COMPLETED' && definition?.outputDatasetId != null && (
          <StepOutputDataset definition={definition} definitionChanged={definitionChanged} />
        )}

        {isCancelSkipped(step, executionStatus) ? (
          <CancelSkippedStepNotice />
        ) : step.status === 'SKIPPED' ? (
          <SkippedStepNotice />
        ) : step.status === 'CANCELLED' ? (
          <CancelledStepNotice step={step} />
        ) : step.errorMessage && (
          <>
            <Separator />
            {/* 에러 섹션: 사용자 친화적 안내 + 기술적 원문을 스크롤 영역에 표시 */}
            <div className="space-y-2">
              <p className="text-muted-foreground text-xs font-medium">오류 상세</p>
              {/* 일반 사용자를 위한 친화적 안내 메시지 — 원문이 가려졌으면(WD-27) 아래에 참고할 오류 정보가 없으므로
                  "아래 오류 정보를 참고…" 안내는 빼고 실패 사실만 알린다(실행 단위 오류와 같은 규칙) */}
              <p className="text-xs text-muted-foreground">
                {step.errorMasked
                  ? '스텝 실행 중 오류가 발생했습니다.'
                  : '스텝 실행 중 오류가 발생했습니다. 아래 오류 정보를 참고하여 스텝 설정을 확인하세요.'}
              </p>
              <ExecutionErrorBody errorMessage={step.errorMessage} errorMasked={step.errorMasked} />
            </div>
          </>
        )}

        {step.log && (
          <>
            <Separator />
            <div className="space-y-1">
              <p className="text-muted-foreground text-xs font-medium">로그</p>
              <pre className="bg-muted p-3 rounded text-xs overflow-auto max-h-[200px] whitespace-pre-wrap break-words">
                {step.log}
              </pre>
            </div>
          </>
        )}
        </div>
      </ScrollArea>
    </div>
  );
}

/**
 * 파이프라인 실행 레벨 오류 메시지 표시 영역.
 *
 * 스텝 실행 레코드가 하나도 생성되기 전에 발생한 최상위 예외(토폴로지 정렬 실패, DB 오류 등)는
 * 스텝별 errorMessage에는 남지 않고 execution.errorMessage에만 남는다(#517). 이 값이 있으면
 * "스텝 실행 전 실패"임을 명확히 보여준다.
 */
function ExecutionErrorMessage({ errorMessage, errorMasked }: { errorMessage: string; errorMasked?: boolean }) {
  return (
    <>
      <Separator />
      <div className="space-y-2">
        <p className="text-muted-foreground text-xs font-medium">오류 상세</p>
        {/* 원문이 가려졌으면(WD-27) 참고할 오류 정보가 없으므로 "아래 오류 정보를 참고하세요" 는 빼고 실패 사실만 알린다 */}
        <p className="text-xs text-muted-foreground">
          {errorMasked
            ? '스텝이 실행되기 전 파이프라인 실행 자체가 실패했습니다.'
            : '스텝이 실행되기 전 파이프라인 실행 자체가 실패했습니다. 아래 오류 정보를 참고하세요.'}
        </p>
        <ExecutionErrorBody errorMessage={errorMessage} errorMasked={errorMasked} />
      </div>
    </>
  );
}

/**
 * 취소 정보를 보여 줄 실행인지(WD-153) — CANCELLED 이거나, 아직 진행 중(PENDING/RUNNING)인데 취소 요청이 기록된 경우.
 * 마지막 점검 지점 뒤에 닿은 취소는 "효과 없이 접수"돼 COMPLETED/FAILED 로 끝나면서도 cancelRequestedAt 이 남는다 —
 * 그때는 실제로 취소되지 않았으므로 취소 필드를 무시하고 원래 결과(실패면 오류 안내)를 그대로 보여 준다.
 */
function isCancelledExecution(execution: ExecutionDetailResponse) {
  if (execution.status === 'CANCELLED') return true;
  return (execution.status === 'PENDING' || execution.status === 'RUNNING') && !!execution.cancelRequestedAt;
}

/**
 * 실행 취소 정보(WD-153) — 「{누가}님이 {언제} 취소」.
 *
 * 왜 errorMessage 가 아니라 cancelRequestedBy/At 으로 보여 주는가: 취소 시 서버가 errorMessage 에 「사용자가 실행을 취소했습니다.」를
 * 남기지만 조회자 권한에 따라 가림 문구로 바뀔 수 있다(WD-27). 누가·언제 취소했는지는 별도 필드로 와서 가림과 무관하다.
 * 아직 RUNNING 이면 "취소 요청됨" — 진행 중인 작업이 끝나는 대로 멈춘다는 것을 알린다. 옛 기록처럼 필드가 없으면 사실만 알린다.
 */
function ExecutionCancelInfo({ execution }: { execution: ExecutionDetailResponse }) {
  const requested = execution.status !== 'CANCELLED';
  const who = execution.cancelRequestedBy ? `${execution.cancelRequestedBy}님이 ` : '';
  const when = execution.cancelRequestedAt ? `${formatDate(execution.cancelRequestedAt)}에 ` : '';
  const hasDetail = who !== '' || when !== '';
  return (
    <>
      <Separator />
      <div className="space-y-2" data-testid="execution-cancel-info">
        <p className="text-muted-foreground text-xs font-medium">{requested ? '취소 요청됨' : '취소 정보'}</p>
        <p className="text-xs text-muted-foreground">
          {requested
            ? `${hasDetail ? `${who}${when}취소를 요청했습니다. ` : '취소가 요청됐습니다. '}진행 중인 작업이 끝나는 대로 멈춥니다.`
            : hasDetail
              ? `${who}${when}취소했습니다.`
              : '실행이 취소되었습니다.'}
        </p>
      </div>
    </>
  );
}

/** 취소 전에 완료돼 결과가 반영된 스텝 한 줄(WD-209) — 이름과, 정의에서 찾은 출력 데이터셋 이름(볼 수 없거나 없으면 null). */
interface AppliedStep {
  id: number;
  stepName: string;
  outputDatasetName: string | null;
}

/**
 * 취소된 실행에서 취소 전에 이미 완료된(COMPLETED) 스텝 목록(WD-209).
 *
 * 왜 필요한가: 협조적 취소(WD-153)는 이미 끝난 스텝을 되돌리지 않는다 — 예를 들어 ① SQL REPLACE 가 끝난 뒤 ② 진행 중에 취소하면 ①의 교체는
 * 데이터셋에 반영돼 있다. 요약이 누가·언제 취소했는지만 보이면 「취소=아무것도 안 바뀜」으로 오해하므로 반영된 스텝을 짚어 준다.
 *
 * 출력이 없는 스텝(예: 출력 미지정 DML)도 데이터를 바꿨을 수 있어 COMPLETED 면 모두 넣는다. 출력 데이터셋 이름은 현재 정의에서 stepId 로 찾는다 —
 * 실행 이후 삭제된 스텝(stepId null)이나 조회자가 볼 수 없는 데이터셋(outputDatasetName null)은 이름 없이 스텝만 보인다(id 는 노출하지 않는다).
 * 순서는 실행 순서(시작 시각)다.
 */
function appliedStepsBeforeCancel(
  stepExecutions: StepExecutionResponse[],
  pipelineSteps: PipelineStepResponse[] | undefined,
): AppliedStep[] {
  return stepExecutions
    .filter((se) => se.status === 'COMPLETED')
    .sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''))
    .map((se) => {
      const def = findStepDefinition(pipelineSteps, se.stepId);
      return { id: se.id, stepName: se.stepName, outputDatasetName: def?.outputDatasetName ?? null };
    });
}

/**
 * 취소 전에 완료돼 결과가 반영된 스텝 안내(WD-209) — 해당 스텝이 없으면 아무것도 그리지 않는다.
 * 실행이 끝난(CANCELLED) 경우에만 부른다: 아직 RUNNING(취소 요청됨)이면 진행 중인 SQL 스텝 등이 더 완료될 수 있어 목록이 확정되지 않았다.
 */
function CancelAppliedStepsNotice({ steps }: { steps: AppliedStep[] }) {
  if (steps.length === 0) return null;
  return (
    <div className="space-y-1" data-testid="cancel-applied-steps">
      <p className="text-xs text-muted-foreground">
        취소 전에 완료된 스텝 {steps.length}개의 결과는 반영되어 있습니다:
      </p>
      <ol className="list-decimal space-y-0.5 pl-4 text-xs">
        {steps.map((st) => (
          <li key={st.id}>
            {st.stepName}
            {st.outputDatasetName && <span className="text-muted-foreground"> → {st.outputDatasetName}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * 헤더에는 선택한 스텝명이 표시되지만 실제로는 해당 스텝의 실행 레코드가 존재하지 않는 경우
 * (예: 스텝 실행 전 파이프라인 전체가 실패)를 위한 빈 상태 컴포넌트(#517).
 * 기존에는 이 경우도 ExecutionSummary가 그대로 렌더링되어 "스텝 상세를 보고 있다"는 착각을 줬다.
 */
function StepNotExecuted({ execution }: { execution: ExecutionDetailResponse }) {
  return (
    <div className="flex-1 min-h-0">
      <ScrollArea className="h-full">
        <div className="p-4 space-y-3 text-sm">
          <p className="text-muted-foreground text-xs">
            이 스텝은 실행되지 않았습니다. 스텝이 실행되기 전 파이프라인 실행이 중단됐거나, 이 실행 이후에 추가된 스텝일 수 있습니다.
          </p>
          {/* 취소된 실행(WD-153)의 errorMessage 는 실패가 아니라 취소 문구이므로 실패 안내 대신 취소 정보를 보여 준다 */}
          {isCancelledExecution(execution) ? (
            <ExecutionCancelInfo execution={execution} />
          ) : execution.errorMessage && (
            <ExecutionErrorMessage errorMessage={execution.errorMessage} errorMasked={execution.errorMasked} />
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

/**
 * 실행 이후 파이프라인 정의에서 삭제된 스텝의 기록 목록(WD-108).
 *
 * DAG 는 현재 정의의 스텝만 그리므로, 이 실행 때 있었지만 지금은 지워진 스텝은 노드가 없다. 그 기록(상태·오류·출력행)이
 * 사라진 것처럼 보이지 않도록 요약 화면에 이름·「삭제된 스텝」 표시·상태와 함께 나열하고, 누르면 상세를 보여 준다.
 */
function DeletedStepList({
  steps,
  onSelect,
}: {
  steps: StepExecutionResponse[];
  onSelect: (stepExecutionId: number) => void;
}) {
  if (steps.length === 0) return null;
  return (
    <>
      <Separator />
      <div className="space-y-2">
        <p className="text-muted-foreground text-xs font-medium">삭제된 스텝</p>
        <p className="text-xs text-muted-foreground">
          이 실행 이후 파이프라인에서 삭제된 스텝입니다. 실행 당시 기록은 그대로 남아 있습니다.
        </p>
        <ul className="space-y-1">
          {steps.map((se) => (
            <li key={se.id}>
              <button
                type="button"
                className="w-full flex items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                onClick={() => onSelect(se.id)}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <span className="truncate">{se.stepName}</span>
                  <Badge variant="outline" className="shrink-0">삭제된 스텝</Badge>
                </span>
                <Badge variant={getStatusBadgeVariant(se.status)} className="shrink-0">
                  {getStatusLabel(se.status)}
                </Badge>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

function ExecutionSummary({
  execution,
  onSelectDeleted,
  pipelineSteps,
}: {
  execution: ExecutionDetailResponse;
  onSelectDeleted: (stepExecutionId: number) => void;
  /** 출력 데이터셋 이름을 찾을 현재 정의 스텝(WD-209) */
  pipelineSteps?: PipelineStepResponse[];
}) {
  const total = execution.stepExecutions.length;
  const completed = execution.stepExecutions.filter(s => s.status === 'COMPLETED').length;
  const failed = execution.stepExecutions.filter(s => s.status === 'FAILED').length;
  const running = execution.stepExecutions.filter(s => s.status === 'RUNNING').length;
  const pending = execution.stepExecutions.filter(s => s.status === 'PENDING').length;
  const skipped = execution.stepExecutions.filter(s => s.status === 'SKIPPED').length;
  const cancelled = execution.stepExecutions.filter(s => s.status === 'CANCELLED').length;
  // 끝남 안내(WD-1549) — 개요 상태 줄과 같은 규칙: 끝남으로 바뀌는 순간 한 번만, 이미 끝난 실행을 열 때는 조용하다
  const announce = useTerminalAnnounce(execution);

  return (
    <div className="flex-1 min-h-0">
      <ScrollArea className="h-full">
        <div className="p-4 space-y-3 text-sm">
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground w-16 shrink-0">상태</span>
            <Badge variant={getStatusBadgeVariant(execution.status)}>
              {getStatusLabel(execution.status)}
            </Badge>
            {/* 보이는 배지 옆에 두어 안내와 상태가 어긋나지 않게 한다(스크린리더는 role=status 로 낭독) */}
            <span role="status">{announce}</span>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-muted-foreground w-16 shrink-0">실행자</span>
            <span>{execution.executedBy}</span>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-muted-foreground w-16 shrink-0">시작</span>
            <span>{formatDate(execution.startedAt)}</span>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-muted-foreground w-16 shrink-0">소요</span>
            <span>
              <DurationText
                startedAt={execution.startedAt}
                completedAt={execution.completedAt}
                running={execution.status === 'RUNNING'}
              />
            </span>
          </div>

          {/* 취소(요청)된 실행(WD-153)은 실패 안내 대신 누가·언제 취소했는지 보여 준다 */}
          {isCancelledExecution(execution) ? (
            <ExecutionCancelInfo execution={execution} />
          ) : execution.errorMessage && (
            <ExecutionErrorMessage errorMessage={execution.errorMessage} errorMasked={execution.errorMasked} />
          )}
          {/* 취소로 끝난 실행이면 취소 전에 이미 반영된 스텝을 알린다(WD-209) — 「취소=아무것도 안 바뀜」 오해 방지 */}
          {execution.status === 'CANCELLED' && (
            <CancelAppliedStepsNotice steps={appliedStepsBeforeCancel(execution.stepExecutions, pipelineSteps)} />
          )}

          <Separator />

          {/* 스텝 현황 점은 배지와 같은 뜻의 상태 색을 쓴다 — 완료=성공, 실패=위험, 실행 중=정보(WD-1948).
              대기·건너뜀·취소됨 같은 중립 상태는 배지처럼 중립 회색을 유지한다. */}
          <div className="space-y-2">
            <p className="text-muted-foreground text-xs font-medium">스텝 현황</p>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-success" />
                <span>완료 {completed}/{total}</span>
              </div>
              {failed > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-destructive" />
                  <span>실패 {failed}</span>
                </div>
              )}
              {running > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-info" />
                  <span>실행 중 {running}</span>
                </div>
              )}
              {pending > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-muted-foreground/40" />
                  <span>대기 {pending}</span>
                </div>
              )}
              {skipped > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-muted-foreground/60" />
                  <span>건너뜀 {skipped}</span>
                </div>
              )}
              {cancelled > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-muted-foreground/60" />
                  <span>취소됨 {cancelled}</span>
                </div>
              )}
            </div>
          </div>

          <DeletedStepList steps={deletedStepExecutions(execution.stepExecutions)} onSelect={onSelectDeleted} />

          <Separator />

          <p className="text-muted-foreground text-xs">
            DAG에서 스텝을 클릭하면 상세 정보를 확인할 수 있습니다.
          </p>
        </div>
      </ScrollArea>
    </div>
  );
}

export function ExecutionStepPanel({
  execution,
  selectedStep,
  onClose,
  pipelineSteps,
  definitionChanged,
}: ExecutionStepPanelProps) {
  // 스텝을 선택하지 않은 경우(null)와, 선택했지만 해당 스텝의 실행 레코드가 아예 없는 경우
  // (undefined — 스텝 실행 전 파이프라인이 실패했거나, 이 실행 이후 새로 추가된 스텝)를 명확히 구분한다(#517).
  // 이전에는 둘 다 "요약 화면"으로 뭉뚱그려져, 헤더는 "스텝: {name}"인데 본문은 전체 요약이
  // 반복 표시되는 모순된 UX였다. 기록은 스텝 id 로 찾는다(WD-108 — 이름이 바뀌어도 같은 스텝, 삭제된 동명 스텝과 섞이지 않음).
  const step = findStepExecution(execution.stepExecutions, selectedStep?.id);
  // 기록에는 출력 데이터셋이 남지 않아 stepId 로 현재 정의를 찾는다(WD-1957) — null(삭제된 스텝)이면 찾지 않는다
  const definition = step && findStepDefinition(pipelineSteps, step.stepId);

  // 요약의 「삭제된 스텝」 목록에서 고른 기록(DAG 노드가 없어 편집기 선택 상태로는 표현할 수 없다). DAG 선택이 우선한다.
  const [deletedSelectionId, setDeletedSelectionId] = useState<number | null>(null);
  const deletedStep =
    selectedStep === undefined && deletedSelectionId !== null
      ? execution.stepExecutions.find((se) => se.id === deletedSelectionId && se.stepId === null)
      : undefined;

  const handleClose = () => {
    setDeletedSelectionId(null);
    onClose();
  };

  return (
    /*
      lg+ 에서는 DAG 오른쪽 400px 사이드패널, 좁은 화면에서는 DAG 아래로 쌓이는 전체 폭 패널(WD-309).
      고정 400px 이면 390px 화면에서 옆의 DAG 가 폭 0 으로 사라졌다. 좁은 화면에서는 높이를 내용만큼 두고 바깥이 스크롤한다.
    */
    <div className="w-full shrink-0 border-t flex flex-col lg:w-[400px] lg:h-full lg:border-l lg:border-t-0 lg:overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2 border-b shrink-0">
        <span className="text-sm font-medium truncate">
          {selectedStep?.name
            ? `스텝: ${selectedStep.name}`
            : deletedStep
              ? `스텝: ${deletedStep.stepName} (삭제된 스텝)`
              : '실행 정보'}
        </span>
        {(selectedStep?.name || deletedStep) && (
          <Button variant="ghost" size="icon-sm" aria-label="스텝 상세 닫기" onClick={handleClose}>
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>

      {selectedStep === undefined ? (
        deletedStep ? (
          <StepDetails step={deletedStep} executionStatus={execution.status} />
        ) : (
          <ExecutionSummary execution={execution} onSelectDeleted={setDeletedSelectionId} pipelineSteps={pipelineSteps} />
        )
      ) : step ? (
        <StepDetails
          step={step}
          executionStatus={execution.status}
          definition={definition}
          definitionChanged={definitionChanged}
        />
      ) : (
        <StepNotExecuted execution={execution} />
      )}
    </div>
  );
}

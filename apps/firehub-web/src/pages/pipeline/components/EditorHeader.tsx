import { ArrowLeft, Ban, Pencil, Play, RotateCcw, Save, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { PendingButton } from '@/components/PendingButton';
import { TruncatedTitle } from '@/components/TruncatedTitle';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { usePipelinePermissions } from '@/hooks/queries/usePipelines';
import { useEditModeFocus } from '@/hooks/useEditModeFocus';
import { useRemovedItemFocus } from '@/hooks/useRemovedItemFocus';
import { ignoreEnterRepeat } from '@/lib/ignoreEnterRepeat';
import { syncOverflowTitle } from '@/lib/overflow-title';
import { cn } from '@/lib/utils';

import type { EditorAction,PipelineEditorState } from '../hooks/usePipelineEditor';
import { isPipelineNameBlank, PIPELINE_NAME_REQUIRED_MESSAGE } from '../hooks/usePipelineValidation';
import type { ExecutionCancelState } from '../utils/execution-cancel';

interface EditorHeaderProps {
  state: PipelineEditorState;
  dispatch: React.Dispatch<EditorAction>;
  readOnly: boolean;
  isEditing: boolean;
  /** 지금 보는 실행 id — 있으면 실행 상세 모드다. 다른 실행으로 옮기면 재실행 확인 창 상태를 버리는 키로도 쓴다(WD-1980) */
  executionId?: number;
  /** 실행 상세 모드에서 현재 실행이 종료(FAILED/COMPLETED/CANCELLED)되었는지 — true일 때 재실행 버튼 노출 */
  canRerun?: boolean;
  /** 저장하고 성공 여부를 돌려준다(false 면 「저장 후 실행」이 실행하지 않는다) */
  onSave: () => Promise<boolean | void> | void;
  /** 저장 버튼 ref — 저장 시작 때 활성 요소가 body 면 실패 뒤 포커스 복원 대상으로 쓴다(WD-953) */
  saveButtonRef?: React.Ref<HTMLButtonElement>;
  onCancelEdit: () => void;
  onEdit: () => void;
  onExecute: () => void;
  /** 실행 상세에서 「재실행」 버튼 핸들러 (이슈 #84) — 지금 저장된 파이프라인 설정으로 새로 실행한다(WD-418) */
  onRerun?: () => void;
  /** 이 실행 뒤에 파이프라인이 수정됐는지(WD-418) — 참이면 재실행 전에 「그때 설정을 재현하지 않는다」고 확인받는다 */
  rerunDefinitionChanged?: boolean;
  /** 실행 상세 모드에서 현재 실행의 취소 버튼 상태(WD-153) — 진행 중일 때만 버튼이 보인다. */
  cancelState?: ExecutionCancelState;
  /** 「실행 취소」 클릭 — 확인 창을 연다(실제 취소는 창에서 확정할 때). 누른 버튼은 창이 닫힐 때 초점을 돌려줄 자리다(WD-2020) */
  onCancelExecution?: (button: HTMLButtonElement) => void;
  /** 취소 요청을 보내는 중 — 중복 클릭 방지 */
  isCancelling?: boolean;
  /** 화면 제목 — 실행이 끝나 「실행 취소」 버튼이 사라질 때 초점을 받는다(WD-1980) */
  headingRef?: React.RefObject<HTMLElement | null>;
  isSaving: boolean;
  isExecuting: boolean;
  pipelineId: number | null;
}

/** 재실행 버튼 이름 — 실제 동작(지금 저장된 설정으로 새 실행)을 그대로 말한다(WD-418) */
const RERUN_LABEL = '현재 설정으로 다시 실행';

/**
 * 「재실행」 버튼과 확인 창.
 * WD-1980: 「실행」과 같은 방식 — 버튼은 하나(PendingButton)이고 확인 창은 Trigger 없이 옆에 둔다. 요청 중 disabled 로 잠그면
 * 누른 버튼의 초점이 body 로 떨어지고, 갈래마다 버튼을 따로 두면 조건이 바뀔 때 다시 마운트돼 초점을 잃는다.
 * 열림 상태를 머리글이 아니라 여기에 두는 이유: 머리글은 파이프라인 id 로만 다시 마운트되므로, 머리글에 두면 창을 연 채 다른 화면으로
 * 옮겼을 때 참으로 남아 나중에 연 실행 화면에서 누르지 않은 창이 뜬다. 버튼이 사라지면 창 상태도 함께 버려야 한다.
 * 끝난 실행끼리 바로 옮기면(캐시에 있으면 버튼이 사라지지 않는다) ExecutionActionSlot 의 key(실행 id)가 창을 닫는다.
 */
function RerunControl({
  definitionChanged,
  isExecuting,
  onRerun,
}: {
  definitionChanged: boolean;
  isExecuting: boolean;
  onRerun?: () => void;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  /** 실행 뒤 파이프라인이 바뀌었으면 확인 창을 열고, 아니면 바로 재실행한다(WD-418) */
  function handleClick() {
    if (definitionChanged) {
      setDialogOpen(true);
    } else {
      onRerun?.();
    }
  }

  return (
    <>
      <PendingButton
        ref={buttonRef}
        variant="outline"
        pending={isExecuting}
        // 요청이 끝나도 초점이 버튼에 남아, 누르고 있는 Enter 가 실행을 또 보내지 않게 한다
        onKeyDown={ignoreEnterRepeat}
        // 확인 창이 열리는 경우에만 스크린리더에 알린다
        aria-haspopup={definitionChanged ? 'dialog' : undefined}
        onClick={handleClick}
        aria-label={RERUN_LABEL}
        title={RERUN_LABEL}
      >
        <RotateCcw className="h-4 w-4" />
        <span className="sr-only sm:not-sr-only">재실행</span>
      </PendingButton>
      <AlertDialog open={dialogOpen} onOpenChange={setDialogOpen}>
        {/* 마우스 클릭이 버튼에 초점을 주지 않는 브라우저(macOS Safari)에서도 닫힌 뒤 누른 버튼으로 돌아온다 */}
        <AlertDialogContent restoreFocusRef={buttonRef}>
          <AlertDialogHeader>
            <AlertDialogTitle>이 실행 뒤에 파이프라인이 수정되었습니다</AlertDialogTitle>
            <AlertDialogDescription>
              재실행은 지금 저장된 파이프라인 설정으로 새로 실행합니다. 이 실행 당시의 SQL·설정을 그대로 재현하지
              않으므로 결과가 다를 수 있습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction onClick={onRerun}>현재 설정으로 실행</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/**
 * 실행 상세의 동작 자리 — 진행 중이면 「실행 취소」, 끝났으면 「재실행」 하나만 담는다.
 * WD-1980: 실행이 끝나 초점이 있던 「실행 취소」 버튼이 사라지면 초점을 화면 제목으로 옮긴다. 같은 자리의 「재실행」으로 옮기지 않는
 * 이유: 폴링으로 끝남을 아는 순간 사용자가 누른 Enter 가 취소 대신 새 실행을 보내게 된다(정의가 그대로면 확인 창도 없다).
 * 부모가 실행 id 를 key 로 주어, 다른 실행으로 옮길 때는 초점 기억과 재실행 확인 창을 버린다
 * (새 화면의 초점은 useRouteChangeFocus 가 제목으로 옮긴다).
 */
function ExecutionActionSlot({
  headingRef,
  children,
}: {
  headingRef?: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
}) {
  const removedFocus = useRemovedItemFocus({ selector: '[data-cancel-execution]', fallbackFocusRef: headingRef });
  return (
    // contents — 초점만 지켜보는 상자라 머리글의 배치에는 끼어들지 않는다
    <div className="contents" {...removedFocus}>
      {children}
    </div>
  );
}

/**
 * 「실행」 버튼과 「저장 후 실행」 확인 창 (WD-1980).
 * 버튼은 미저장 여부와 상관없이 하나다 — 갈래마다 따로 두면 저장으로 isDirty 가 바뀔 때 다시 마운트돼 초점을 잃는다.
 * 요청 중에는 disabled 대신 PendingButton(aria-disabled)으로 잠가 누른 버튼에 초점이 남게 하고,
 * 확인 창은 Trigger 없이 옆에 두어 닫힐 때 alert-dialog 의 초점 복원이 이 버튼으로 돌려놓는다.
 * 저장 중(isSaving)에도 잠근다 — 「저장 후 실행」의 저장이 도는 동안은 isExecuting 이 아직 거짓이고 isDirty 가 참이라,
 * 다시 누르면 창이 또 열려 저장 뒤에도 낡은 문구로 남고 거기서 실행이 한 번 더 나갈 수 있었다.
 * 열림 상태를 여기에 두는 이유는 RerunControl 과 같다 — 버튼이 사라지면 창 상태도 함께 버린다.
 */
function ExecuteControl({
  isDirty,
  showNameHint,
  isExecuting,
  isSaving,
  onSave,
  onExecute,
}: Pick<EditorHeaderProps, 'isExecuting' | 'isSaving' | 'onSave' | 'onExecute'> & {
  isDirty: boolean;
  /** 이름이 비어 저장할 수 없는 상태 — 「저장 후 실행」을 끄고 이유를 창에 보인다(WD-1090) */
  showNameHint: boolean;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  /** 저장하지 않은 변경이 있으면 확인 창을 열고, 없으면 바로 실행한다 */
  function handleClick() {
    if (isDirty) {
      setDialogOpen(true);
    } else {
      onExecute();
    }
  }

  async function handleSaveAndExecute() {
    setDialogOpen(false);
    // 저장이 실패하거나 무시되면(false) 실행하지 않는다 — 저장되지 않은 정의로 실행되던 결함 방지
    const saved = await onSave();
    if (saved === false) return;
    onExecute();
  }

  return (
    <>
      <PendingButton
        ref={buttonRef}
        variant="outline"
        pending={isExecuting || isSaving}
        onKeyDown={ignoreEnterRepeat}
        // 미저장일 때만 창이 열린다는 것을 스크린리더에 알린다
        aria-haspopup={isDirty ? 'dialog' : undefined}
        onClick={handleClick}
      >
        <Play className="h-4 w-4" />
        <span className="sr-only sm:not-sr-only">실행</span>
      </PendingButton>
      <AlertDialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <AlertDialogContent restoreFocusRef={buttonRef}>
          <AlertDialogHeader>
            <AlertDialogTitle>저장하지 않은 변경사항</AlertDialogTitle>
            <AlertDialogDescription>
              저장하지 않은 변경사항이 있습니다. 저장 후 실행하시겠습니까?
              {/* WD-1090: 「저장 후 실행」을 끄는 이유를 창 설명 안에 둔다 — 창이 열릴 때 설명과 함께 읽힌다 */}
              {showNameHint && (
                <span className="mt-2 block text-destructive">
                  {PIPELINE_NAME_REQUIRED_MESSAGE}
                </span>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleSaveAndExecute}
              disabled={showNameHint}
            >
              저장 후 실행
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export function EditorHeader({
  state,
  dispatch,
  readOnly,
  isEditing,
  executionId,
  canRerun = false,
  onSave,
  saveButtonRef,
  onCancelEdit,
  onEdit,
  onExecute,
  onRerun,
  rerunDefinitionChanged = false,
  cancelState = 'hidden',
  onCancelExecution,
  isCancelling = false,
  headingRef,
  isSaving,
  isExecuting,
  pipelineId,
}: EditorHeaderProps) {
  const isExecutionMode = !!executionId;
  // 권한이 없으면 실행·재실행·실행 취소·수정 버튼을 숨긴다(WD-219) — 예전엔 조회 전용 사용자에게도 보여 눌러야 403 을 받았다.
  // 데이터셋 상세(WD-139)·API 연결 목록과 같은 숨김 방식. 서버 근거는 usePipelinePermissions 주석 참고.
  const { canExecutePipeline, canWritePipeline } = usePipelinePermissions();
  // 「수정」으로 이름 칸이 편집 가능해지면 그 칸으로, 「취소」·「저장」 뒤에는 「수정」 버튼으로 포커스를 옮긴다(WD-415)
  const { editButtonRef, editRegionRef } = useEditModeFocus(isEditing);
  // 편집 중 이름이 비었으면(공백만도 비어 있음) 이름 칸 아래에 입력 안내를 보인다(WD-812).
  // 저장 버튼·「저장 후 실행」도 이 값으로 끈다 — 저장 검증과 같은 판정(isPipelineNameBlank)이라 안내·버튼·검증이 어긋나지 않는다(WD-1090)
  const showNameHint = !readOnly && isPipelineNameBlank(state.name);
  // 이름 칸 옆(좁은 편집 화면에서는 둘째 줄)의 상태 줄을 그리는지 — 상태 줄과 Spacer 가 함께 쓴다(WD-1966)
  const showStatusLine = showNameHint || state.isDirty;

  return (
    // 모바일(375~430px)에서도 버튼이 화면 안에 들어오게 한다(WD-342) — 바깥 편집기 영역이 overflow-hidden 이라
    // 머리글이 넘치면 「저장」·「수정」이 잘려 누를 수 없었다. 좁은 화면에서는 버튼이 아이콘만 보인다
    // (글자는 sr-only 로 남겨 스크린리더·접근 이름은 그대로).
    // 640px 미만 편집 모드는 두 줄로 접는다(WD-1966) — 한 줄에 다 두면 이름 칸이 94px 까지 눌렸다. 첫 줄은 뒤로 가기·이름 칸,
    // 둘째 줄은 상태 줄과 버튼이다. DOM 순서는 그대로라 Tab 순서가 보이는 순서와 같다. 조회 모드와 640px 이상은 56px 한 줄이다.
    <header
      className={cn(
        'h-14 border-b flex items-center px-2 gap-2 sm:px-4 sm:gap-3',
        !readOnly && 'max-sm:h-auto max-sm:flex-wrap max-sm:py-2',
      )}
    >
      {/* 뒤로 가기 — 목록으로 가는 링크 하나로 렌더링한다(WD-527). 예전엔 <a> 안에 <button> 을 중첩해(대화형 요소 중첩)
          같은 컨트롤에 Tab 이 두 번(링크 → 안쪽 버튼) 멈추고 스크린리더도 두 번 안내했다. asChild 로 버튼 모양만 링크에 입힌다. */}
      <Button asChild variant="ghost" size="icon">
        <Link to="/pipelines" aria-label="파이프라인 목록으로">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </Link>
      </Button>

      {/* Pipeline name */}
      <div
        ref={(el) => {
          editRegionRef.current = el;
        }}
        // 이름 칸과 상태 줄(미저장·이름 안내)을 한 줄에 나란히 둔다(WD-1224 리뷰 후속). 예전엔 상태 줄을 이름 칸 아래에
        // 쌓은 열을 통째로 가운데 정렬해, 상태 줄이 보이는 동안 이름 칸이 같은 줄 버튼보다 약 8px 위에 놓였다.
        // 56px 머리글에서 36px 칸 아래 남는 자리는 9px 라 12px 글자 줄을 칸 밑에 둘 수 없다 — 그래서 옆으로 옮긴다.
        // 640px 미만 편집 모드에서는 이 묶음을 풀어(contents) 이름 칸과 상태 줄이 머리글의 flex 항목으로 줄을 나눠 갖는다(WD-1966).
        // 요소와 ref 는 그대로라 「수정」 뒤 이름 칸 포커스 이동(WD-415)은 바뀌지 않는다.
        className={cn('flex min-w-0 items-center gap-2', !readOnly && 'max-sm:contents')}
      >
        {readOnly ? (
          // 긴 이름은 400px 에서 말줄임되고, 잘렸을 때만 title 로 전체 이름을 보인다(WD-663, WD-517 원칙)
          <TruncatedTitle
            className="font-semibold text-lg sm:min-w-[200px] max-w-[400px]"
            // 보이는 글자가 없는 옛 이름이면 제목 자리가 비므로 대체 이름을 쓴다(WD-2072)
            text={isPipelineNameBlank(state.name) ? '파이프라인 이름' : state.name}
          />
        ) : (
          // 이름 칸 오른쪽에 FormField 와 같은 모양의 작은 필수 표시(*)를 늘 둔다(WD-812 반려 수정).
          // 머리글에 보이는 라벨 줄을 따로 두지 않아(640px 이상은 56px 한 줄) 칸과 한 줄에 둔다.
          // 표시는 장식이라 aria-hidden 으로 감추고, 필수임은 칸의 aria-required 로 스크린리더에 알린다.
          // 640px 미만에서는 뒤로 가기 버튼(36px)+간격(8px)을 뺀 첫 줄 전부를 차지해 나머지를 둘째 줄로 보낸다(WD-1966)
          <div className="flex min-w-0 items-center max-sm:basis-[calc(100%-2.75rem)]">
            <Input
              value={state.name}
              // 저장 중에는 이름도 잠근다 — 저장 요청에 실리지 않은 입력이 응답 뒤 사라지지 않게(WD-953)
              disabled={isSaving}
              onChange={(e) => {
                dispatch({ type: 'SET_META', payload: { name: e.target.value } });
                // 입력으로 글자가 바뀌면 잘림을 다시 재서 title 을 맞춘다 — hover 중에 쳐도 툴팁이 새 이름을 따른다(WD-669)
                syncOverflowTitle(e.currentTarget);
              }}
              // 입력칸은 400px 에서 잘린다 — 잘렸을 때만 title 로 전체 이름을 보인다(WD-669, WD-517 원칙: 잘리지 않은 값엔 title 없음).
              // 늘 관찰하지 않고 hover 때 잰다(WD-663 과 같은 방식).
              onPointerEnter={(e) => syncOverflowTitle(e.currentTarget)}
              // Ctrl+A가 ReactFlow 등 부모로 전파되지 않도록 차단 — 인풋 내 텍스트만 선택되게 제한
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
                  e.stopPropagation();
                }
              }}
              placeholder="파이프라인 이름"
              // 화면에 보이는 라벨이 없어 placeholder 만 이름 역할을 하던 것을 고친다(WD-590) — 입력하면 사라진다.
              aria-label="파이프라인 이름"
              // 안내가 그려질 때만 이름 칸에 잇는다 — 스크린리더가 이름이 비어 있음을 함께 읽는다(WD-812)
              aria-describedby={showNameHint ? 'pipeline-name-hint' : undefined}
              aria-required="true"
              maxLength={100}
              // 같은 줄 저장·실행 버튼(기본 h-9, 36px)과 높이를 맞춘다 — h-8 이면 이름 칸만 낮아 줄이 어긋난다(WD-1224)
              className="font-semibold text-lg border-transparent hover:border-input focus:border-input min-w-0 sm:min-w-[200px] max-w-[400px] h-9 px-2"
            />
            <span aria-hidden="true" data-testid="pipeline-name-required" className="text-destructive ml-0.5 shrink-0">
              *
            </span>
          </div>
        )}
        {showStatusLine && (
          // 상태 표시는 640px 이상에서 이름 칸 오른쪽 같은 줄에 둔다(WD-1224 리뷰 후속 — 이름 칸이 버튼과 같은 세로 위치에 오게).
          // 640px 미만 편집 모드에서는 둘째 줄의 버튼 왼쪽에 놓인다(WD-1966).
          // 이름이 비어도 편집 중이면 「미저장 변경사항」을 잃지 않게 표시를 앞에, 이름 안내를 뒤에 함께 그린다(WD-812).
          // aria-describedby 는 안내 글자만 가리키도록 안내를 자기 span(id)에 둔다.
          // 좁은 화면에서 글자가 여러 줄로 접히면 머리글이 흐트러지므로(WD-812 반려 참고) 줄바꿈을 막고
          // 안내만 말줄임한다(최소 폭은 남긴다). 스크린리더는 aria-describedby 로 안내 전체를 읽는다.
          // 바깥 줄의 최소 폭을 상태에 맞춰 둔다 — 0 까지 줄면 점(●)이 반쯤 잘리고(라이브 375px), 최소 폭을 두지 않으면
          // 안내 글자 전체 폭이 최소가 되어 같은 줄의 다른 항목을 밀어낸다. 점만이면 0.75rem, 안내가 있으면 점 + 안내 3rem.
          // 640px 미만에서는 기준 폭 0 에서 남는 폭만큼 늘어난다(flex-1) — 긴 안내가 버튼을 셋째 줄로 밀지 않는다(WD-1966).
          <span
            className={cn(
              'text-xs text-muted-foreground flex items-center gap-1 overflow-hidden whitespace-nowrap',
              showNameHint ? 'min-w-16' : 'min-w-3',
              !readOnly && 'max-sm:flex-1',
            )}
          >
            {state.isDirty && (
              // 좁은 화면(sm 미만)에서는 점(●)만 보이고 「미저장 변경사항」은 sr-only 로 남긴다 — 버튼과 같은 줄이라
              // 글자를 두면 함께 놓이는 이름 안내가 말줄임된다(WD-1966).
              // 점은 편집기 탭의 「저장 안 됨」 관례이고 title 로 전체 뜻을 보이며, 스크린리더는 전체 문구를 그대로 읽는다.
              <span className="shrink-0" title="미저장 변경사항">
                <span className="text-muted-foreground" aria-hidden="true" data-testid="pipeline-dirty-dot">
                  ●
                </span>
                <span className="max-sm:sr-only">{' '}미저장 변경사항</span>
              </span>
            )}
            {state.isDirty && showNameHint && (
              <span aria-hidden="true" className="shrink-0 max-sm:hidden">
                ·
              </span>
            )}
            {showNameHint && (
              // 좁은 화면에서는 말줄임되므로 최소 폭(3rem)을 두어 0폭으로 사라지지 않게 하고, title 로 전체 문구를 보인다
              <span id="pipeline-name-hint" title={PIPELINE_NAME_REQUIRED_MESSAGE} className="min-w-12 truncate">
                {PIPELINE_NAME_REQUIRED_MESSAGE}
              </span>
            )}
          </span>
        )}
      </div>

      {/* Spacer — 좁은 편집 화면에서 상태 줄이 보이는 동안은 숨긴다. 남는 폭을 상태 줄과 나누면 안내가 잘린다(WD-1966) */}
      <div className={cn('flex-1', !readOnly && showStatusLine && 'max-sm:hidden')} />

      {pipelineId !== null && isExecutionMode && canExecutePipeline && (
        <ExecutionActionSlot key={executionId} headingRef={headingRef}>
          {/*
            재실행 버튼 — 종료된 실행(FAILED/COMPLETED/CANCELLED)일 때만 표시.
            클릭 시 같은 파이프라인을 다시 실행하고, 새 실행 ID로 라우팅한다 (이슈 #84).
            WD-418: 실행 이력에는 정의 스냅샷이 없어 서버는 **지금** 저장된 정의로 실행한다 — 예전 이름(「같은 입력으로
            다시 실행」)은 그때 실행을 재현하는 것처럼 읽혀, 이름을 실제 동작대로 바꾸고 실행 뒤 파이프라인이 바뀌었으면
            재현하지 않는다는 것을 먼저 확인받는다.
          */}
          {canRerun && (
            <RerunControl
              definitionChanged={rerunDefinitionChanged}
              isExecuting={isExecuting}
              onRerun={onRerun}
            />
          )}
          {/*
            실행 취소 버튼(WD-153) — 진행 중(PENDING/RUNNING)인 실행에만 표시. 취소 요청이 이미 기록됐으면 실행기가 멈출 때까지
            「취소 요청됨」으로 잠가 같은 요청을 다시 보내지 않게 한다. disabled 로 잠그면 누른 버튼의 초점을 잃는다(WD-1980).
          */}
          {cancelState !== 'hidden' && (
            <PendingButton
              data-cancel-execution
              variant="outline"
              aria-haspopup="dialog"
              pending={cancelState === 'requested' || isCancelling}
              onKeyDown={ignoreEnterRepeat}
              onClick={(e) => onCancelExecution?.(e.currentTarget)}
            >
              <Ban className="h-4 w-4" />
              <span className="sr-only sm:not-sr-only">
                {cancelState === 'requested' ? '취소 요청됨' : isCancelling ? '취소 중…' : '실행 취소'}
              </span>
            </PendingButton>
          )}
        </ExecutionActionSlot>
      )}

      {/* Execute button — 조회/편집 모두에서 표시 (실행 상세에서는 숨김). pipeline:execute 가 없으면 숨김(WD-219) */}
      {pipelineId !== null && !isExecutionMode && canExecutePipeline && (
        <ExecuteControl
          isDirty={state.isDirty}
          showNameHint={showNameHint}
          isExecuting={isExecuting}
          isSaving={isSaving}
          onSave={onSave}
          onExecute={onExecute}
        />
      )}

      {/* 수정 버튼 — 조회 모드에서만 표시 (실행 상세에서는 숨김). pipeline:write 가 없으면 숨김(WD-219) */}
      {!isEditing && !isExecutionMode && pipelineId !== null && canWritePipeline && (
        <Button ref={editButtonRef} variant="outline" onClick={onEdit}>
          <Pencil className="h-4 w-4" />
          <span className="sr-only sm:not-sr-only">수정</span>
        </Button>
      )}

      {/* 저장 + 취소 버튼 — 편집 모드에서만 표시 */}
      {isEditing && (
        <>
          <Button
            variant="outline"
            onClick={onCancelEdit}
            disabled={isSaving}
          >
            <X className="h-4 w-4" />
            <span className="sr-only sm:not-sr-only">취소</span>
          </Button>
          <Button
            ref={saveButtonRef}
            onClick={onSave}
            disabled={!state.isDirty || isSaving || showNameHint}
            aria-describedby={showNameHint ? 'pipeline-name-hint' : undefined}
          >
            <Save className="h-4 w-4" />
            <span className="sr-only sm:not-sr-only">저장</span>
          </Button>
        </>
      )}
    </header>
  );
}

import { Info, RotateCcw, Save } from 'lucide-react';
import { useRef, useState } from 'react';

import { CardSectionHeading } from '@/components/CardSectionHeading';
import { EditConflictDialog } from '@/components/EditConflictDialog';

import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader } from '../../components/ui/card';
import { InlineBanner } from '../../components/ui/inline-banner';
import { Label } from '../../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select';
import { Separator } from '../../components/ui/separator';
import type { UseAiClassifyFormResult } from '../../hooks/useAiClassifyForm';
import type { AgentType } from '../../lib/ai-credential';
import {
  AGENT_TYPE_LABELS,
  AI_SECRET_CONFLICT_NOTE,
  CLAUDE_MODEL_OPTIONS,
  withPreservedValue,
} from '../../lib/ai-credential-screen';
import { focusAfterConflictClose } from '../../lib/conflict-focus';
import type { HostingLocation } from '../../lib/hosting-location';
import { AiCredentialFieldset, AiUnconfiguredNotice, OpencodeModelField } from './AiCredentialFieldset';
import { ClearConfirmDialog } from './ClearConfirmDialog';

/** 호스팅 위치 표시 이름 — 「호스팅 위치」 필드의 라디오 라벨과 같다. */
const HOSTING_LABELS: Record<HostingLocation, string> = { EXTERNAL: '외부 서비스', SELF_HOSTED: '자체 호스팅' };

const CLEAR_LABEL = '분류 전용 설정 해제';
const CLEAR_BODY =
  '분류 전용 인증·키·모델이 삭제되고, AI 분류는 AI 에이전트 설정으로 실행됩니다. 저장된 API 키는 복구할 수 없습니다.';
// 해제가 편집 충돌로 거부됐을 때(WD-2011) — 아직 지우지 않았다는 사실부터 말한다.
const CLEAR_CONFLICT_BODY =
  '화면을 연 뒤 다른 사용자 또는 다른 탭에서 AI 분류 설정을 변경해 해제하지 않았습니다. 「다시 불러오기」는 최신 내용을 불러오고 저장하지 않은 편집을 버립니다. 「그래도 해제」는 먼저 저장된 변경까지 모두 삭제합니다.';

/**
 * "AI 분류" 탭(#707) — AI_CLASSIFY 스텝 전용 인증·키·모델 묶음. **표현 전용**: 상태는
 * `SettingsPage` 가 `useAiClassifyForm()` 으로 소유한다(탭 전환에도 편집이 살아남는다).
 *
 * - 미설정 요약(비편집): 채팅 설정이 있으면 "AI 에이전트 설정을 사용 중입니다." 배너 + 그 유형·모델·
 *   호스팅 값 표, 채팅 설정이 미설정이면 채팅 탭과 같은 "AI 설정이 없습니다…" 경고(값 표 없음) —
 *   어느 쪽이든 "분류 전용 설정하기". 채팅 상태를 모르면(조회 중·실패·권한 없음) 배너 없이 버튼만.
 * - 설정/편집: 자격증명 fieldset(채팅 탭과 같은 컴포넌트, id 접두어 `ai-classify`) + 모델(필수).
 *   설정된 상태에서만 하단 좌측에 "분류 전용 설정 해제"(되돌릴 수 없으므로 확인창), 우측에
 *   "되돌리기"(#724 — 미저장 편집을 저장값으로. 미설정 편집에서는 "취소"가 그 역할이다).
 * - 저장 후 재조회 실패(`cred.staleNotice`): 저장은 됐지만 서버 `configured` 를 아직 못 읽은
 *   상태라 좌측에는 "해제"도 "취소"도 내주지 않는다(아래 주석 참고).
 */
export default function AiClassifySettingsTab({
  state,
  chatAgentType,
  chatConfigured,
  chatModel,
  chatHosting = 'EXTERNAL',
  canDeclareSelfHosted = false,
}: {
  state: UseAiClassifyFormResult;
  chatAgentType: AgentType;
  /**
   * 채팅 자격증명이 저장돼 있는가. `undefined` = 모름(조회 실패·권한 없음·저장 뒤 재조회 실패) — 이때
   * 훅의 `configured` 는 초기값이거나 옛 값이라, 사용 중·미설정 어느 쪽도 단정하지 않게 호출부가 undefined 로 넘긴다.
   * 선택 속성(?)이 아니다 — 빠뜨린 호출처가 컴파일 오류로 드러나게.
   */
  chatConfigured: boolean | undefined;
  chatModel: string;
  /** 채팅 자격증명의 저장된 호스팅 위치 — 분류가 채팅 설정을 이어받으면 분류 데이터도 그 공급자로 간다(S3 §5-5). */
  chatHosting?: HostingLocation;
  /** security:settings 보유 여부 — 자체 호스팅 선언 가능 여부(S3 §5-5). 페이지가 권한을 조회해 내려 준다. */
  canDeclareSelfHosted?: boolean;
}) {
  const { cred } = state;
  const [clearOpen, setClearOpen] = useState(false);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const clearButtonRef = useRef<HTMLButtonElement>(null);
  const startButtonRef = useRef<HTMLButtonElement>(null);

  /**
   * 충돌 창이 닫힌 뒤의 포커스 — 거부된 일의 버튼, 누를 수 없으면 유형 칸, 요약 상태(남이 해제)면 「분류 전용 설정하기」다.
   */
  const focusAfterConflict = (event: Event) =>
    focusAfterConflictClose(
      event,
      (cred.conflictAction === 'clear' ? clearButtonRef : saveButtonRef).current,
      document.getElementById('ai-classify-agent-type') ?? startButtonRef.current,
    );

  // `cred.isLoading` 은 조회가 시작되기 전에도 true 다 — 그래서 `activated` 를 먼저 본다(탭이
  // 열리기 전에는 조회 자체를 하지 않는다).
  if (!state.activated || cred.isLoading) {
    return <div className="py-8 text-center text-muted-foreground text-sm">불러오는 중...</div>;
  }

  // 하단 좌측 버튼 — 설정됨이면 "해제", 미설정 편집이면 "취소".
  const renderFooterLeft = () => {
    if (cred.configured) {
      return (
        <Button
          ref={clearButtonRef}
          type="button"
          variant="ghost"
          onClick={() => setClearOpen(true)}
          disabled={state.isClearing || state.isSaving}
        >
          {CLEAR_LABEL}
        </Button>
      );
    }
    // 저장은 됐는데 재조회가 실패한 상태(위 경고 배너). "취소"는 폼을 접어 실제로 쓰이는 분류 전용
    // 설정을 "미설정"으로 보이게 하고, "해제"는 서버 상태를 몰라 내주지 않는다. 좌측은 자리만
    // 채운다(justify-between 에 자식이 하나면 "저장"이 왼쪽으로 붙는다).
    if (cred.staleNotice) return <span aria-hidden />;
    return (
      <Button type="button" variant="ghost" onClick={state.cancelEditing} disabled={state.isSaving}>
        취소
      </Button>
    );
  };

  return (
    <Card className="card-hover">
      <CardHeader>
        <CardSectionHeading>분류 모델 설정</CardSectionHeading>
      </CardHeader>
      <CardContent className="space-y-6">
        {cred.staleNotice && <InlineBanner variant="warning">{cred.staleNotice}</InlineBanner>}
        {cred.secretNotice && <InlineBanner variant="warning">{cred.secretNotice}</InlineBanner>}

        {/* 조회 실패·권한 없음은 fieldset 이 스스로 그린다 — 요약은 서버가 조회를 마친 상태에서만
            그린다(모르는 상태를 "채팅 설정 사용 중"이라고 단정하지 않기 위해). 요약도 채팅 설정이
            실제로 있을 때만 그 문구를 쓰고, 미설정이면 채팅 탭과 같은 미설정 경고로 갈라진다. */}
        {!state.editing && !cred.loadFailed && !cred.isLocked ? (
          <div className="space-y-4">
            {chatConfigured === true && (
              <>
                <InlineBanner variant="info" icon={<Info />}>
                  AI 에이전트 설정을 사용 중입니다.
                </InlineBanner>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">에이전트 유형</dt>
                  <dd>{AGENT_TYPE_LABELS[chatAgentType]}</dd>
                  <dt className="text-muted-foreground">모델</dt>
                  <dd>{chatModel}</dd>
                  <dt className="text-muted-foreground">호스팅 위치</dt>
                  <dd>{HOSTING_LABELS[chatHosting]}</dd>
                </dl>
              </>
            )}
            {chatConfigured === false && (
              // 미설정인데 "사용 중입니다"를 단정하면 같은 카드 안 "설정되지 않음"·AI 에이전트 탭과
              // 모순된다 — 채팅 탭(AiCredentialFieldset)과 같은 문구로 미설정을 알린다(값 표는 숨긴다).
              <AiUnconfiguredNotice />
            )}
            {/* chatConfigured 가 undefined(모름)면 배너 없이 아래 버튼만 둔다 */}
            <Button ref={startButtonRef} type="button" variant="outline" onClick={state.startEditing}>
              분류 전용 설정하기
            </Button>
          </div>
        ) : (
          <>
            <AiCredentialFieldset
              cred={cred}
              idPrefix="ai-classify"
              agentTypeDescription="AI 분류에 사용할 에이전트 유형"
              unconfiguredNotice={null}
              canDeclareSelfHosted={canDeclareSelfHosted}
            />
            {!cred.loadFailed && !cred.isLocked && (
              <>
                <Separator />
                <div className="space-y-2">
                  <Label htmlFor="ai-classify-model">분류 모델</Label>
                  {cred.agentType === 'opencode' ? (
                    <OpencodeModelField
                      id="ai-classify-model"
                      cred={cred}
                      modelValue={state.model}
                      onModelChange={state.setModel}
                    />
                  ) : (
                    // 빈 값도 그대로 넘겨 항상 제어 모드로 둔다(#730) — `undefined` 를 넘기면 Radix
                    // Select 가 비제어 모드가 되어, 그때 고른 모델이 내부 상태에 남았다가 폼의 모델이
                    // 다시 비워질 때마다 옛 이름으로 나타난다. 빈 문자열이면 Radix 가 placeholder 를 그린다.
                    <Select value={state.model} onValueChange={state.setModel}>
                      <SelectTrigger id="ai-classify-model" className="w-full max-w-md">
                        <SelectValue placeholder="모델을 선택하세요" />
                      </SelectTrigger>
                      <SelectContent>
                        {/* 저장된 모델이 후보 목록에 없으면 맨 앞에 끼워 보존한다(설계서 §201) —
                            목록 밖 값이 저장돼 있을 때 칸이 빈 것처럼 보이지 않게 한다. */}
                        {withPreservedValue(CLAUDE_MODEL_OPTIONS, state.model).map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>
                            {opt.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                  {state.modelError && <p className="text-sm text-destructive">{state.modelError}</p>}
                  <p className="text-sm text-muted-foreground">AI 분류 스텝이 사용할 모델 (필수)</p>
                </div>

                <div className="flex items-center justify-between gap-3">
                  {renderFooterLeft()}
                  <div className="flex items-center gap-3">
                    {/* 되돌리기(#724) — 이메일 탭과 같은 배치·모양. 설정된 상태에서만 낸다: 미설정
                        편집은 좌측 "취소"가 입력을 버리고, 재조회 실패 상태(cred.configured 가
                        아직 false)는 되돌릴 기준값을 모른다. 설정된 뒤의 재조회 실패는 버튼을
                        잠근다(훅의 revert 도 그때는 아무것도 하지 않는다). */}
                    {cred.configured && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={state.revert}
                        disabled={
                          !state.hasUnsavedInput || state.isSaving || state.isClearing || cred.staleNotice !== null
                        }
                      >
                        <RotateCcw className="h-4 w-4" />
                        되돌리기
                      </Button>
                    )}
                    <Button
                      ref={saveButtonRef}
                      type="button"
                      onClick={() => void state.save()}
                      disabled={state.isSaving || state.isClearing || !state.hasUnsavedInput}
                    >
                      <Save className="h-4 w-4" />
                      {state.isSaving ? '저장 중...' : '저장'}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </CardContent>

      {/* 해제 확인 — 저장된 키가 복구 불가로 지워지므로 파괴적 확인 버튼을 쓴다. */}
      <ClearConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        title={CLEAR_LABEL}
        description={CLEAR_BODY}
        onConfirm={() => void state.clear()}
      />

      {/* 저장·해제 편집 충돌 안내(WD-2011) — 해제가 거부됐으면 덮어쓰기 자리가 「그래도 해제」다. 요약·폼 분기 밖에 둔다. */}
      <EditConflictDialog
        open={cred.conflictOpen}
        onOpenChange={cred.setConflictOpen}
        resourceLabel="AI 분류 설정"
        note={AI_SECRET_CONFLICT_NOTE}
        pending={state.isSaving || state.isClearing}
        {...(cred.conflictAction === 'clear' && {
          overwriteLabel: '그래도 해제',
          description: CLEAR_CONFLICT_BODY,
        })}
        onReload={state.handleConflictReload}
        onOverwrite={state.handleConflictOverwrite}
        onCloseAutoFocus={focusAfterConflict}
      />
    </Card>
  );
}

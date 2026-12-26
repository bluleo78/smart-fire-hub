import { type FormEvent, useId, useRef, useState } from 'react';
import { toast } from 'sonner';

import type { SlackLinkState } from '../../../api/channels';
import { Button } from '../../../components/ui/button';
import { linkedAriaProps } from '../../../components/ui/form-field-aria';
import { Input } from '../../../components/ui/input';
import {
  useConfirmSlackLinkCodeMutation,
  useRequestSlackLinkCodeMutation,
} from '../../../hooks/queries/useChannelSettings';
import { extractApiError, isSlackWorkspaceUnavailable } from '../../../lib/api-error';

/**
 * Slack 회원 ID 형식 — U 또는 W(Enterprise Grid) + 8~12자 영숫자. 서버(SlackLinkService.MEMBER_ID)와 같아야 한다.
 * 앞뒤 공백·소문자는 검증 전에 정리한다.
 */
const SLACK_USER_ID_PATTERN = /^[UW][A-Z0-9]{8,12}$/;
/** 확인 코드 자릿수 */
const CODE_LENGTH = 6;
/** 회원 ID 를 어디서 찾는지 — ID 단계 두 상태(처음 연동·다시 확인)가 함께 쓴다 */
const ID_HELP = '회원 ID 위치: Slack 프로필 → 더보기 → 회원 ID 복사';
const SEND_FAILED = '코드를 보내지 못했습니다. 잠시 후 다시 시도해 주세요.';
const CONFIRM_FAILED = '코드를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.';

/** 지금 보이는 단계. focus 는 사용자가 단계를 옮긴 경우만 true — 화면을 처음 열 때는 초점을 뺏지 않는다. */
type Step = { name: 'id'; focus: boolean } | { name: 'code'; slackUserId: string; focus: boolean };

interface SlackLinkPanelProps {
  workspaceId: number;
  link: SlackLinkState | null;
  /** 워크스페이스 설치 문제가 남아 있는가 — 재연결로 풀리면 그 까닭의 오류 문구도 감춘다. */
  workspaceUnavailable: boolean;
  /** 워크스페이스 설치 문제로 거절되면 true, 요청이 다시 성공하면 false — 카드가 관리자에게 「재연결」을 보일지 정한다. */
  onWorkspaceUnavailableChange: (unavailable: boolean) => void;
}

/**
 * Slack 계정 연동 칸(WD-2017) — 회원 ID 입력 → 그 계정의 DM 으로 온 6자리 코드 입력의 두 단계.
 * ID 만 알면 남의 계정을 연결할 수 있던 것을 막으려고, 코드를 확인해야 연결된다.
 */
export function SlackLinkPanel({
  workspaceId,
  link,
  workspaceUnavailable,
  onWorkspaceUnavailableChange,
}: SlackLinkPanelProps) {
  const requestCode = useRequestSlackLinkCodeMutation();
  const confirmCode = useConfirmSlackLinkCodeMutation();
  const errorId = useId();
  const idRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<Step | null>(null);
  // 본인 확인이 필요한 예전 연결은 적어 둔 ID 를 채워 둔다.
  const [idInput, setIdInput] = useState(link?.slackUserId ?? '');
  const [code, setCode] = useState('');
  const [failure, setFailure] = useState<{ message: string; workspace: boolean } | null>(null);
  // 워크스페이스 문제로 난 오류는 그 문제가 풀리면(관리자 재연결) 더는 맞지 않다. 적어 둔 ID·단계는 그대로 둔다.
  const error = failure && (!failure.workspace || workspaceUnavailable) ? failure.message : null;

  // 서버에 보낸 코드가 있으면 코드 단계로 붙잡는다(새로고침). 붙잡아 두어야 5번 틀림·만료로 서버의 pendingCode 가
  // 사라진 뒤 설정을 다시 읽어도 코드 단계에 남아 「코드 다시 받기」를 쓸 수 있다. 사용자가 고른 단계는 덮지 않는다.
  if (step === null && link?.pendingCode) {
    setStep({ name: 'code', slackUserId: link.pendingCode.slackUserId, focus: false });
  }
  const current: Step = step ?? { name: 'id', focus: false };
  const pending = requestCode.isPending || confirmCode.isPending;

  /**
   * 요청·확인 실패 — 문구를 입력 아래에 보이고 보이는 입력 칸으로 초점을 돌린다.
   * 누른 버튼은 요청 중 disabled 가 되어 초점을 잃기 때문이다. 워크스페이스 설치 문제면 카드에 알린다.
   */
  const fail = (e: unknown, fallback: string) => {
    const workspace = isSlackWorkspaceUnavailable(e);
    setFailure({ message: extractApiError(e, fallback), workspace });
    (codeRef.current ?? idRef.current)?.focus();
    if (workspace) onWorkspaceUnavailableChange(true);
  };

  /** 코드를 보내고 코드 단계로 간다. resend 는 코드 단계의 「코드 다시 받기」. */
  const sendCode = (slackUserId: string, resend: boolean) => {
    setFailure(null);
    requestCode.mutate(
      { workspaceId, slackUserId },
      {
        onSuccess: (sent) => {
          onWorkspaceUnavailableChange(false);
          setCode('');
          setStep({ name: 'code', slackUserId: sent.slackUserId, focus: true });
          if (resend) {
            toast.success('코드를 다시 보냈습니다.');
            codeRef.current?.focus();
          }
        },
        onError: (e) => fail(e, SEND_FAILED),
      },
    );
  };

  const handleIdSubmit = (event: FormEvent) => {
    event.preventDefault();
    const normalized = idInput.trim().toUpperCase();
    if (!SLACK_USER_ID_PATTERN.test(normalized)) {
      setFailure({ message: '올바른 Slack 회원 ID 형식이 아닙니다. (예: U0123456789)', workspace: false });
      return;
    }
    sendCode(normalized, false);
  };

  const handleCodeSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (current.name !== 'code' || code.length !== CODE_LENGTH || pending) return;
    setFailure(null);
    confirmCode.mutate(
      { workspaceId, slackUserId: current.slackUserId, code },
      {
        onSuccess: () => {
          onWorkspaceUnavailableChange(false);
          toast.success('Slack 연동이 완료되었습니다.');
        },
        onError: (e) => fail(e, CONFIRM_FAILED),
      },
    );
  };

  /** 「ID 바꾸기」 — 보냈던 ID 를 채워 ID 단계로 돌아간다. */
  const changeId = (slackUserId: string) => {
    setIdInput(slackUserId);
    setCode('');
    setFailure(null);
    setStep({ name: 'id', focus: true });
  };

  /** 오류가 있을 때 입력 칸을 오류 문구와 잇는다. */
  const errorProps = linkedAriaProps({ error: error ? errorId : undefined });

  return (
    <div className="rounded-md border border-border bg-muted p-3 space-y-2">
      <div className="space-y-1">
        <p className="text-xs font-medium">
          {link?.needsVerification ? 'Slack 본인 확인 필요' : 'Slack 회원 ID 연동'}
        </p>
        <p className="text-xs text-muted-foreground leading-relaxed break-words">
          {current.name === 'code'
            ? `${current.slackUserId} 의 Slack DM 으로 보낸 6자리 코드 · 10분 동안 유효`
            : link?.needsVerification
              ? `본인 확인 전까지 Slack 알림과 AI 대화 중지 · ${ID_HELP}`
              : ID_HELP}
        </p>
      </div>

      {/* 단계마다 form·입력의 key 를 달리해 새로 마운트한다 — autoFocus 가 옮겨 간 단계에서 동작한다.
          요청 중 입력은 disabled 가 아니라 readOnly — disabled 면 초점이 빠진다. */}
      {current.name === 'id' ? (
        <form key="id" onSubmit={handleIdSubmit} className="flex items-center gap-2 flex-wrap" noValidate>
          <Input
            ref={idRef}
            aria-label="Slack 회원 ID"
            placeholder="U0123456789"
            value={idInput}
            onChange={(e) => {
              setIdInput(e.target.value);
              setFailure(null);
            }}
            className="h-8 text-xs max-w-[180px]"
            readOnly={requestCode.isPending}
            autoFocus={current.focus}
            {...errorProps}
          />
          <Button type="submit" size="sm" disabled={pending || idInput.trim().length === 0}>
            {requestCode.isPending ? '보내는 중...' : '확인 코드 받기'}
          </Button>
        </form>
      ) : (
        <form key="code" onSubmit={handleCodeSubmit} className="flex items-center gap-2 flex-wrap" noValidate>
          <Input
            ref={codeRef}
            aria-label="확인 코드"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => {
              // 숫자만 남긴다 — 붙여넣은 「482 913」도 받는다. maxLength 는 공백 포함 길이로 잘라서 쓰지 않는다.
              setCode(e.target.value.replace(/\D/g, '').slice(0, CODE_LENGTH));
              setFailure(null);
            }}
            className="h-8 text-xs max-w-[120px]"
            readOnly={pending}
            autoFocus={current.focus}
            {...errorProps}
          />
          <Button type="submit" size="sm" disabled={pending || code.length !== CODE_LENGTH}>
            {confirmCode.isPending ? '확인 중...' : '확인'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => sendCode(current.slackUserId, true)}
          >
            {requestCode.isPending ? '보내는 중...' : '코드 다시 받기'}
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => changeId(current.slackUserId)}>
            ID 바꾸기
          </Button>
        </form>
      )}

      {error && (
        <p id={errorId} role="alert" className="text-xs font-medium text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

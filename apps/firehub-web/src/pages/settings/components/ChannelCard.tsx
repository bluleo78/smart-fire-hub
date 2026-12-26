import { AlertTriangle, Bell, Loader2, Mail, Send } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { ChannelSetting, ChannelType } from '../../../api/channels';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../../../components/ui/alert-dialog';
import { Button } from '../../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../../components/ui/card';
import { InlineBanner } from '../../../components/ui/inline-banner';
import { Input } from '../../../components/ui/input';
import { Switch } from '../../../components/ui/switch';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../../../components/ui/tooltip';
import {
  useCanAdminNotifications,
  useDisconnectChannelMutation,
  useLinkSlackUserMutation,
  useTestChannelMutation,
  useUpdateChannelPreferenceMutation,
} from '../../../hooks/queries/useChannelSettings';
import { extractApiError } from '../../../lib/api-error';
import { CHANNEL_DESCRIPTIONS } from './channelDescriptions';
import { ChannelStatusBadge } from './ChannelStatusBadge';
import { OAuthConnectButton } from './OAuthConnectButton';

/**
 * Slack 브랜드 아이콘 커스텀 SVG 컴포넌트
 * - lucide-react의 브랜드 아이콘이 deprecated되어 인라인 SVG로 구현
 * - Lucide가 제공하던 Slack 경로 그대로 사용
 */
function SlackSvgIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect width="3" height="8" x="13" y="2" rx="1.5" />
      <path d="M19 8.5V10h1.5A1.5 1.5 0 1 0 19 8.5" />
      <rect width="3" height="8" x="8" y="14" rx="1.5" />
      <path d="M5 15.5V14H3.5A1.5 1.5 0 1 0 5 15.5" />
      <rect width="8" height="3" x="14" y="13" rx="1.5" />
      <path d="M15.5 19H14v1.5a1.5 1.5 0 1 0 1.5-1.5" />
      <rect width="8" height="3" x="2" y="8" rx="1.5" />
      <path d="M8.5 5H10V3.5A1.5 1.5 0 1 0 8.5 5" />
    </svg>
  );
}

/**
 * 카카오 알림톡 브랜드 아이콘 커스텀 SVG 컴포넌트
 * - Lucide에 카카오 전용 아이콘이 없어 인라인 SVG로 구현
 * - 카카오톡 특유의 말풍선(speech bubble) 형태를 Lucide stroke 스타일로 표현
 */
function KakaoIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {/* 카카오톡 말풍선 — 하단 꼬리가 있는 둥근 말풍선 */}
      <path d="M12 3C6.477 3 2 6.925 2 11.75c0 3.006 1.738 5.647 4.364 7.24L5.5 21.5l3.636-1.818C10.04 19.888 11 20 12 20c5.523 0 10-3.925 10-8.75S17.523 3 12 3z" />
      {/* 카카오 두 점 — 카카오 스마일 눈을 연상시키는 구분 점 */}
      <circle cx="9" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="15" cy="12" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** 채널별 아이콘 매핑 */
const CHANNEL_ICONS: Record<ChannelType, React.ElementType> = {
  CHAT: Bell,
  EMAIL: Mail,
  KAKAO: KakaoIcon,  // 카카오 브랜드 커스텀 아이콘 (Lucide에 전용 아이콘 없음)
  SLACK: SlackSvgIcon,
};

/**
 * 채널별 아이콘 컨테이너 배경색 — 브랜드 식별 강화
 * - KAKAO: 카카오 브랜드 색상(노란색 #FEE500)으로 시각적 구분
 * - 나머지: 기본 muted 배경 사용
 */
const CHANNEL_ICON_BG: Record<ChannelType, string> = {
  CHAT: 'bg-muted',
  EMAIL: 'bg-muted',
  KAKAO: 'bg-[#FEE500]',
  SLACK: 'bg-muted',
};

/** 채널별 표시 이름 */
const CHANNEL_LABELS: Record<ChannelType, string> = {
  CHAT: '앱 알림',
  EMAIL: '이메일',
  KAKAO: '카카오 알림톡',
  SLACK: 'Slack',
};

interface ChannelCardProps {
  setting: ChannelSetting;
}

/**
 * 채널 설정 카드 컴포넌트
 * - 채널 아이콘, 이름, 연결 상태 배지 표시
 * - 활성화/비활성화 토글 (CHAT은 항상 활성화 - 비활성화 불가)
 * - KAKAO/SLACK: 연동하기 / 재연결 / 연결 해제 버튼
 * - EMAIL: 계정 이메일 표시
 */
export function ChannelCard({ setting }: ChannelCardProps) {
  const {
    channel,
    enabled,
    connected,
    needsReauth,
    displayAddress,
    oauthStartUrl,
    workspaceId,
  } = setting;

  /**
   * 배지에 넘길 재인증 여부. Slack 서버 응답은 스스로 연결 해제한 것도 needsReauth 로 주므로 미연결 Slack 은 「미연결」로 둔다.
   * 카카오는 토큰이 만료됐을 때만 needsReauth 라 그대로 「재인증 필요」를 보인다(WD-2024).
   */
  const badgeNeedsReauth = needsReauth && (channel !== 'SLACK' || connected);

  const Icon = CHANNEL_ICONS[channel];
  const label = CHANNEL_LABELS[channel];
  const description = CHANNEL_DESCRIPTIONS[channel];
  /** 채널 아이콘 컨테이너 배경색 (브랜드별 상이) */
  const iconBg = CHANNEL_ICON_BG[channel];
  /** 카카오 채널은 노란 배경 위에 어두운 아이콘 색상 적용 */
  const iconColor = channel === 'KAKAO' ? 'text-[#3C1E1E]' : 'text-muted-foreground';

  const updatePreference = useUpdateChannelPreferenceMutation();
  const disconnect = useDisconnectChannelMutation();
  const testSend = useTestChannelMutation();
  const linkSlackUser = useLinkSlackUserMutation();
  const { canAdmin: canAdminNotifications, isLoading: permissionsLoading } =
    useCanAdminNotifications();

  /**
   * Slack 연동/재연결 버튼은 워크스페이스에 Slack 봇을 설치하는 OAuth 라 서버가 notification:admin 으로만 허락한다(WD-433).
   * 권한이 없는 사람에게 버튼을 보여 주면 눌러도 403 토스트만 뜨므로, 버튼 대신 관리자에게 요청하라는 안내를 보인다.
   * 권한을 읽는 동안 Slack 은 둘 다 그리지 않는다(버튼·안내가 번갈아 깜빡이지 않게). 카카오는 사용자 개인 연동이라 권한과 무관하게 그대로다.
   */
  const oauthNeedsAdmin = channel === 'SLACK';
  const canStartOAuth = !oauthNeedsAdmin || canAdminNotifications;
  const slackWorkspaceInstalled = channel === 'SLACK' && workspaceId != null;
  /**
   * 연동한 Slack 워크스페이스가 끊겼는지(WD-2035). 서버는 끊김을 connected+needsReauth 로 준다 — 스스로 해제한 것(connected=false)과
   * 구분된다. 안내 문장이 역할별이라 권한을 읽는 동안에는 띠를 그리지 않는다(문장이 깜빡이며 바뀌지 않게).
   */
  const showSlackRevokedNotice = channel === 'SLACK' && connected && needsReauth && !permissionsLoading;
  /**
   * Slack 회원 ID 연동 UI(#234)를 보일지: 워크스페이스가 설치돼 있고 내가 미연결일 때(역할·권한 로딩과 무관). 미연결일 때 서버의
   * workspaceId 는 늘 활성 워크스페이스라, 재인증 필요(연결 해제·만료 이력)여도 여기로 다시 붙는다. 관리자도 마찬가지다 — 재연결 OAuth 는
   * 워크스페이스만 다시 설치하고 해제된 내 연결은 되살리지 않아, 회원 ID 연동이 없으면 재연결을 되풀이해도 그대로다(WD-2035).
   */
  const showSlackLinkUser = slackWorkspaceInstalled && !connected;
  /**
   * 연동/재연결 자리를 그릴지: 미연결·재인증 필요이고 시작 URL 이 있을 때. SLACK 워크스페이스가 이미 설치돼 있고 재인증이 아니면
   * (OAuth 가 끝난 상태) 그리지 않는다. 회원 ID 연동을 보일 때 관리자에게는 「재연결」을 함께 보이고, 관리자가 아니면 회원 ID 로 스스로
   * 붙을 수 있으니 관리자 요청 문장을 보이지 않는다(WD-433). 권한을 읽는 동안의 Slack 도 그리지 않는다.
   */
  const showOAuthAction =
    (!connected || needsReauth) &&
    oauthStartUrl != null &&
    !(slackWorkspaceInstalled && !needsReauth) &&
    !(showSlackLinkUser && !canStartOAuth) &&
    !(oauthNeedsAdmin && permissionsLoading);

  // Slack 사용자 ID 입력값 — SLACK 카드에서만 사용. 패턴 검증은 제출 시 수행한다.
  const [slackUserIdInput, setSlackUserIdInput] = useState('');

  /**
   * Slack 사용자 ID 패턴 검증.
   * - 형식: ^U[A-Z0-9]{8,12}$ (Slack user ID는 대문자 U + 8~12자 영숫자, 예: U0123456789)
   * - 사용자 입력은 자동으로 trim/uppercase 변환된 값으로 검증한다.
   */
  const SLACK_USER_ID_PATTERN = /^U[A-Z0-9]{8,12}$/;

  const handleLinkSlackUser = () => {
    if (workspaceId == null) {
      toast.error('Slack 워크스페이스 정보를 찾을 수 없습니다. 관리자에게 문의하세요.');
      return;
    }
    const normalized = slackUserIdInput.trim().toUpperCase();
    if (!SLACK_USER_ID_PATTERN.test(normalized)) {
      toast.error('올바른 Slack 회원 ID 형식이 아닙니다. (예: U0123456789)');
      return;
    }
    linkSlackUser.mutate(
      { workspaceId, slackUserId: normalized },
      {
        onSuccess: () => {
          toast.success('Slack 연동이 완료되었습니다. 확인 DM이 발송되었는지 Slack에서 확인해주세요.');
          setSlackUserIdInput('');
        },
        onError: (error) => {
          toast.error(extractApiError(error, 'Slack 연동에 실패했습니다.'));
        },
      },
    );
  };

  const isChatChannel = channel === 'CHAT';
  const isOAuthChannel = channel === 'KAKAO' || channel === 'SLACK';

  /**
   * 테스트 발송 핸들러 — /admin/settings 이메일 탭(SmtpSettingsTab)과 동일한 처리 패턴.
   * 200 OK라도 백엔드 success=false면 실패 토스트로 분기 (네트워크 오류와 사용자 사유 분리).
   */
  const handleTestSend = () => {
    testSend.mutate(channel, {
      onSuccess: (res) => {
        const data = res.data;
        if (data?.success === false) {
          toast.error(`테스트 발송 실패: ${data.message ?? '알 수 없는 오류'}`);
        } else {
          toast.success(`${label} 테스트 발송 성공`);
        }
      },
      // 서버 거절 까닭(정지·제거된 소속의 403 등)이 있으면 그대로 보이고, 없으면 고정 문구(WD-2031)
      onError: (error) => toast.error(extractApiError(error, '테스트 발송에 실패했습니다.')),
    });
  };

  // 요청 중 여부와 화면에 보일 켜짐 값 — 요청 중에는 요청한 값을 바로 보이고, 아니면 서버 값을 쓴다.
  const pending = updatePreference.isPending;
  const shownEnabled = pending ? (updatePreference.variables?.enabled ?? enabled) : enabled;

  const handleToggle = (checked: boolean) => {
    // 요청 중 토글 무시 — 중복 요청 방지. 요청 중을 disabled 로 두면 고대비에서 GrayText 로 깜빡여
    // 상태가 바뀐 것처럼 읽히므로 disabled 대신 aria-busy 로 표시한다 (진짜 비활성과 구분, WD-1150).
    if (pending) return;
    updatePreference.mutate(
      { channel, enabled: checked },
      {
        onSuccess: () => {
          // 활성화/비활성화 여부에 따라 적절한 성공 메시지를 표시한다
          toast.success(checked ? `${label} 채널이 활성화되었습니다.` : `${label} 채널이 비활성화되었습니다.`);
        },
        onError: (error) => {
          toast.error(extractApiError(error, '채널 설정 변경에 실패했습니다.'));
        },
      },
    );
  };

  const handleDisconnect = () => {
    disconnect.mutate(channel, {
      onSuccess: () => {
        toast.success(`${label} 연결이 해제되었습니다.`);
      },
      // 거절(계정 비활성 403 등)은 서버의 까닭을 그대로 보여 준다(WD-2031).
      onError: (error) => toast.error(extractApiError(error, '연결 해제에 실패했습니다.')),
    });
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          {/* 아이콘 + 이름 + 상태 배지 */}
          <div className="flex items-center gap-3 min-w-0">
            <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${iconBg}`}>
              <Icon className={`h-5 w-5 ${iconColor}`} />
            </div>
            <div className="min-w-0">
              <CardTitle className="text-sm font-semibold">{label}</CardTitle>
              <div className="mt-0.5">
                <ChannelStatusBadge connected={connected} needsReauth={badgeNeedsReauth} />
              </div>
            </div>
          </div>

          {/* 활성화 토글 */}
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="flex items-center gap-1.5">
                  {/* 요청 중 스피너 자리 (WD-1169) — 스위치가 움직이지 않게 폭을 늘 확보하고 pending 일 때만 그린다(currentColor 라 고대비에서도 보임) */}
                  <span className="inline-flex h-4 w-4 items-center justify-center">
                    {pending && (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin text-muted-foreground"
                        aria-hidden="true"
                        data-testid={`channel-switch-pending-${channel}`}
                      />
                    )}
                  </span>
                  <Switch
                    // 요청 중에는 요청한 값을 바로 보인다(WD-511 선례) — 실패하면 pending 이 풀려 서버 값으로 돌아온다.
                    checked={connected && shownEnabled}
                    onCheckedChange={handleToggle}
                    disabled={isChatChannel || !connected}
                    aria-busy={pending || undefined}
                    // disabled 는 고대비 GrayText 를 부르므로 쓰지 않고, 토글이 무시됨을 보조기기에 알리려 aria-disabled 를 함께 둔다.
                    aria-disabled={pending || undefined}
                    // 요청 중임을 커서와 옆의 스피너로 알린다(불투명도·GrayText 는 쓰지 않아 고대비 색은 그대로, WD-1169).
                    className="aria-busy:cursor-progress"
                    aria-label={`${label} 채널 활성화`}
                  />
                </div>
              </TooltipTrigger>
              {isChatChannel && (
                <TooltipContent>
                  앱 알림은 안전망 채널로 항상 활성화됩니다.
                </TooltipContent>
              )}
              {/* EMAIL 채널 미연결 시: SMTP 미설정 안내 툴팁 표시 */}
              {!isChatChannel && !isOAuthChannel && !connected && (
                <TooltipContent>
                  이메일 채널을 사용하려면 관리자가 SMTP 설정을 먼저 완료해야 합니다.
                </TooltipContent>
              )}
            </Tooltip>
          </TooltipProvider>
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        <CardDescription>{description}</CardDescription>

        {/* displayAddress 표시 (이메일, 카카오 수신 번호, Slack 채널 등) */}
        {displayAddress && (
          <p className="text-xs text-muted-foreground truncate">
            {displayAddress}
          </p>
        )}

        {/* 카카오 연결 만료 안내 (WD-2024) — 배지만으로는 알림이 끊겼다는 것과 할 일을 알 수 없다 */}
        {channel === 'KAKAO' && needsReauth && (
          <InlineBanner variant="caution" icon={<AlertTriangle />}>
            카카오 연결이 만료되었습니다. 재연결해야 알림을 다시 받을 수 있습니다.
          </InlineBanner>
        )}

        {/* Slack 워크스페이스 끊김 안내 (WD-2035) — 재연결은 관리자만 할 수 있어 역할별로 할 일을 다르게 알린다 */}
        {showSlackRevokedNotice && (
          <InlineBanner variant="caution" icon={<AlertTriangle />}>
            {canAdminNotifications
              ? 'Slack 워크스페이스 연결이 끊겼습니다. 재연결하면 연동한 모든 사용자가 알림을 다시 받습니다.'
              : 'Slack 워크스페이스 연결이 끊겼습니다. 관리자가 재연결하면 알림을 다시 받습니다.'}
          </InlineBanner>
        )}

        {/* 액션 버튼 영역 (테스트 발송 + 연동/해제) */}
        {!isChatChannel && (
          <div className="flex items-center gap-2 flex-wrap">
            {/*
              테스트 발송 버튼 — EMAIL/KAKAO/SLACK 공통 (이슈 #85)
              /admin/settings 이메일 탭과 동일한 패턴 — 채널 연결 상태를 사용자가 사전에 검증할 수 있도록 한다.
              미연결, 재인증 필요, 또는 사용자가 채널을 비활성화한 상태에서는 disabled (#538 — 비활성 채널로도
              실제 발송이 되던 문제 수정: enabled 조건 추가).
            */}
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  {/* disabled 버튼은 pointer-events가 막혀 Tooltip이 안 뜨므로 span으로 감싼다 */}
                  <span className="inline-block">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={handleTestSend}
                      disabled={!connected || !enabled || needsReauth || testSend.isPending}
                    >
                      <Send className="h-3.5 w-3.5" />
                      {testSend.isPending ? '발송 중...' : '테스트 발송'}
                    </Button>
                  </span>
                </TooltipTrigger>
                {connected && !enabled && (
                  <TooltipContent>채널을 먼저 활성화하세요.</TooltipContent>
                )}
              </Tooltip>
            </TooltipProvider>
          </div>
        )}

        {/* OAuth 채널 액션 버튼 */}
        {isOAuthChannel && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              {/* 미연결 or 재인증 필요: 연동/재연결 버튼 — 권한이 없으면 관리자 안내(showOAuthAction 주석 참조) */}
              {showOAuthAction &&
                (canStartOAuth ? (
                  <OAuthConnectButton
                    channel={channel}
                    oauthStartUrl={oauthStartUrl}
                    reauth={needsReauth}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Slack 워크스페이스 {needsReauth ? '재연결' : '연동'}은 관리자만 할 수 있습니다. 관리자에게
                    요청하세요.
                  </p>
                ))}

              {/*
                연결 해제 버튼 — 연결됨(재인증 필요 포함), 또는 만료된 카카오(connected=false). 재인증이 필요한 연결도
                다시 연결하지 않을 사람이 경고를 없앨 길이 이것뿐이다(WD-2024·WD-2035, 서버 해제는 ACTIVE 가 아니어도 된다).
              */}
              {(connected || (channel === 'KAKAO' && needsReauth)) && (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button size="sm" variant="outline">
                      연결 해제
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>{label} 연결 해제</AlertDialogTitle>
                      <AlertDialogDescription>
                        {label} 채널 연결을 해제하시겠습니까? 알림 수신이 중단됩니다.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>취소</AlertDialogCancel>
                      <AlertDialogAction variant="destructive" onClick={handleDisconnect}>
                        연결 해제
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              )}
            </div>

            {/*
              Slack 사용자 ID 매핑 UI (#234) — 워크스페이스는 설치되었으나 user_channel_binding이 없는 상태.
              - 표시 조건: showSlackLinkUser 주석 참조(연결 해제 뒤에도 역할과 무관하게 여기로 다시 붙는다, WD-433·WD-2035)
              - 입력 → POST /api/v1/oauth/slack/link-user → 백엔드가 DM ping 시도 + binding 생성
              - 성공 시 채널 목록 invalidate → "연결됨" 상태로 전환
            */}
            {showSlackLinkUser && (
              <div className="rounded-md border border-border bg-muted p-3 space-y-2">
                <div className="space-y-1">
                  <p className="text-xs font-medium">Slack 회원 ID 연동</p>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Slack 워크스페이스 설치는 완료되었습니다. 이제 본인의 Slack 회원 ID를 입력하여 DM
                    수신 채널을 활성화하세요. (Slack 앱 → 프로필 → 더보기 → "회원 ID 복사")
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <Input
                    aria-label="Slack 회원 ID"
                    placeholder="U0123456789"
                    value={slackUserIdInput}
                    onChange={(e) => setSlackUserIdInput(e.target.value)}
                    className="h-8 text-xs max-w-[180px]"
                    disabled={linkSlackUser.isPending}
                  />
                  <Button
                    size="sm"
                    onClick={handleLinkSlackUser}
                    disabled={linkSlackUser.isPending || slackUserIdInput.trim().length === 0}
                  >
                    {linkSlackUser.isPending ? '연동 중...' : '연동 확인 DM 받기'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { type ChannelSetting, type ChannelType, getChannelSettings, getOAuthUrl } from '../../../api/channels';
import { extractApiError } from '../../../lib/api-error';
import { shouldRetryQuery } from '../../../lib/query-retry';
import { isOAuthCompleted } from './oauthCompletion';

/** 콜백 페이지가 결과를 알리는 BroadcastChannel 이름 — 서버 OAuthCallbackPage.BROADCAST_CHANNEL 과 같은 값 (WD-405) */
export const OAUTH_RESULT_CHANNEL = 'firehub-oauth';

/** 결과를 기다리는 시간 — 창을 연 때부터 (WD-2033). 2FA·최초 로그인이 있어도 넉넉한 길이다 */
const WAIT_LIMIT_MS = 600_000;
/** 창이 닫힌 것을 본 뒤 서버를 읽기까지의 여유 — 콜백이 알림을 보내자마자 닫는 경우 알림이 먼저 오게 한다 */
const CLOSE_GRACE_MS = 2_000;
/** 창 닫힘 폴링 간격 */
const CLOSE_POLL_MS = 200;
/** 서버 읽기가 실패했을 때 다시 읽기까지의 대기 — TanStack Query 의 첫 재시도 대기와 같다 */
const READ_RETRY_DELAY_MS = 1_000;

/** 콜백 페이지가 보내는 결과 — connected(연결됨)·cancelled(동의 취소)·failed(제공자 오류) */
interface OAuthResultMessage {
  channel: ChannelType;
  result: 'connected' | 'cancelled' | 'failed';
}

/**
 * OAuth 동의 창을 열고 결과를 기다리는 훅 (WD-405·WD-2033).
 * - 팝업은 Bearer 헤더를 전달할 수 없으므로, 먼저 /auth-url API를 호출하여 실제 OAuth URL을 받는다.
 * - 앱은 동의 창을 닫지 않는다. 콜백 페이지가 BroadcastChannel 로 알린 결과(연결·취소·실패)를 10분 동안 듣는다.
 * - 결과 없이 창이 닫히거나 10분이 지나면 서버 상태를 새로 읽어 안내한다. 「취소」는 콜백이 그렇게 알렸을 때만 말한다.
 * - 버튼은 연결되면 사라지므로, 기다림이 남도록 카드(ChannelCard)가 이 훅을 쥔다.
 *
 * @param setting 이 카드의 채널 설정 — 누른 때의 값이 완료 판정의 「앞」 상태가 된다
 * @param onConnected 연동이 완료된 것을 확인했을 때(결과 알림·서버 확인 모두) 부른다
 */
export function useOAuthConnect(setting: ChannelSetting, onConnected?: () => void) {
  const { channel, oauthStartUrl } = setting;
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  // 지금 기다림을 끝내는 함수, 그리고 「이 클릭이 아직 유효한가」를 가르는 번호(다시 누름·화면 떠남이 올린다)
  const stopRef = useRef<(() => void) | null>(null);
  const attemptRef = useRef(0);

  useEffect(
    () => () => {
      attemptRef.current += 1;
      stopRef.current?.();
    },
    [],
  );

  /** 카드가 서버 상태를 따라가게 한다 */
  const refreshSettings = () => queryClient.invalidateQueries({ queryKey: ['channel-settings'] });

  /**
   * 이 채널의 설정을 서버에서 새로 읽는다. 캐시 조회(fetchQuery)를 쓰지 않는다 — 읽는 중에 다른 카드나 저장이 그 조회를 취소하면
   * TanStack Query 가 옛 값으로 끝내, 연결됐는데도 「아직」으로 안내할 수 있다. 읽고 나면 캐시도 무효화해 카드를 맞춘다.
   * 캐시 조회가 해 주던 재시도도 직접 한다 — 전역 쿼리와 같은 규칙으로 한 번 더 읽어, 연결됐는데 잠깐의 실패로 「확인하지 못했습니다」를 띄우지 않는다.
   * @param isCancelled 결과를 이미 받았거나 화면을 떠났는가 — 그러면 다시 읽지 않는다
   */
  const readFresh = async (isCancelled: () => boolean) => {
    try {
      for (let failureCount = 0; ; failureCount++) {
        try {
          const { data } = await getChannelSettings();
          return data.find((s) => s.channel === channel);
        } catch (error) {
          if (isCancelled() || !shouldRetryQuery(failureCount, error)) throw error;
          await new Promise((resolve) => setTimeout(resolve, READ_RETRY_DELAY_MS));
          if (isCancelled()) throw error;
        }
      }
    } finally {
      void refreshSettings();
    }
  };

  /** 열린 동의 창 하나의 결과를 기다린다 */
  const waitForResult = (popup: Window, before: ChannelSetting) => {
    let finished = false; // 더 알릴 것이 없다
    let noticed = false; // 닫힘 안내(또는 확인 실패 안내)를 이미 했다
    let expired = false; // 10분이 지났다
    let closeSeen = false;
    let graceId: ReturnType<typeof setTimeout> | undefined;
    // 콜백 페이지(같은 출처)가 보내는 결과를 듣는다 — 팝업은 opener 가 없어 postMessage 로는 알릴 수 없다
    // 결과는 10분까지 듣는다 — popup.closed 에 묶지 않는다. 제공자 페이지가 Cross-Origin-Opener-Policy 를 보내면
    // 사용자가 아직 동의 화면에 있어도 핸들이 「닫힘」으로 보일 수 있어, 닫힘에 맞춰 끊으면 결과를 놓친다.
    const resultChannel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(OAUTH_RESULT_CHANNEL);

    /** 기다림을 끝낸다 — 폴링·두 타이머·결과 채널을 정리한다 */
    const finish = () => {
      finished = true;
      clearInterval(pollId);
      clearTimeout(expiryId);
      clearTimeout(graceId);
      resultChannel?.close();
      if (stopRef.current === finish) stopRef.current = null;
    };

    /**
     * 결과 알림 없이 끝난 듯할 때 서버를 새로 읽어 안내를 정한다. 읽는 동안 결과가 오면 finished 라 말하지 않는다.
     * 미완료·확인 실패를 알린 뒤에도 10분 전이면 늦은 결과를 계속 듣는다.
     * @param pendingMessage 아직 완료되지 않았을 때의 안내
     */
    const checkServer = async (pendingMessage: string) => {
      let completed = false;
      let message = pendingMessage;
      try {
        completed = isOAuthCompleted(before, await readFresh(() => finished));
      } catch {
        message = `${channel} 연동 상태를 확인하지 못했습니다. 새로고침 후 확인해 주세요.`;
      }
      if (finished) return;
      if (completed) {
        finish();
        onConnected?.();
        toast.success(`${channel} 연동이 완료되었습니다.`);
        return;
      }
      toast.info(message);
      noticed = true;
      if (expired) finish();
    };

    // 닫힘을 처음 보면 폴링을 멈추고, 여유를 둔 뒤 서버 상태를 확인한다
    const pollId = setInterval(() => {
      if (!popup.closed) return;
      clearInterval(pollId);
      closeSeen = true;
      graceId = setTimeout(
        () => void checkServer(`${channel} 연동이 아직 완료되지 않았습니다.`),
        CLOSE_GRACE_MS,
      );
    }, CLOSE_POLL_MS);

    const expiryId = setTimeout(() => {
      expired = true;
      clearInterval(pollId);
      // 창이 열린 채면 서버를 확인해 알린다. 닫힘 안내를 이미 했으면 카드만 맞추고 조용히 끝내고(그사이 알림 없이 연결됐을 수 있다),
      // 닫힘 확인이 진행 중이면 그 확인이 끝나며 끝낸다(안내가 두 번 나가지 않게).
      if (!closeSeen) {
        void checkServer(`${channel} 연동 시간이 지났습니다. 다시 시도해 주세요.`);
      } else if (noticed) {
        finish();
        void refreshSettings();
      }
    }, WAIT_LIMIT_MS);

    if (resultChannel) {
      resultChannel.onmessage = (event: MessageEvent<OAuthResultMessage>) => {
        // 다른 채널 카드의 팝업 결과는 그 카드가 처리한다
        if (event.data?.channel !== channel) return;
        finish();
        void refreshSettings();
        if (event.data.result === 'connected') {
          onConnected?.();
          toast.success(`${channel} 연동이 완료되었습니다.`);
        } else if (event.data.result === 'cancelled') {
          toast.info(`${channel} 연동이 취소되었습니다.`);
        } else {
          toast.error(`${channel} 연동을 완료하지 못했습니다. 다시 시도해 주세요.`);
        }
      };
    }
    stopRef.current = finish;
  };

  const openPopup = (url: string, before: ChannelSetting) => {
    // noopener 를 주면 window.open 이 (팝업이 열려도) 늘 null 을 돌려줘 「차단됨」으로 잘못 안내하고 닫힘도 볼 수 없었다(WD-405).
    // 빈 창을 먼저 열어 핸들을 얻고 opener 를 끊은 뒤 제공자 주소로 보낸다 — 제공자 페이지가 이 창에 닿지 못하는 효과는 같다.
    const popup = window.open('about:blank', `oauth_${channel}`, 'width=640,height=720');

    if (!popup) {
      toast.warning('팝업이 차단되었습니다. 브라우저 설정에서 팝업을 허용해 주세요.');
      return;
    }
    popup.opener = null;
    popup.location.href = url;
    // 새 창이 열린 뒤에야 앞선 기다림을 버린다 — 주소를 못 받거나 창이 막히면 아직 열려 있을 앞 창의 결과를 계속 들어야 한다
    stopRef.current?.();
    waitForResult(popup, before);
  };

  const connect = async () => {
    if (oauthStartUrl == null) return;
    const attempt = ++attemptRef.current;
    const before = setting;
    setIsPending(true);
    try {
      const { data } = await getOAuthUrl(oauthStartUrl);
      // 응답을 기다리는 사이 화면을 떠났으면 창도 안내도 없다
      if (attempt !== attemptRef.current) return;
      openPopup(data.url, before);
    } catch (error) {
      if (attempt !== attemptRef.current) return;
      // 400: OAuth 자격증명 미설정 (서버에서 명시적 에러 메시지 반환)
      // 그 외: 네트워크 오류 등 예기치 않은 오류
      toast.error(extractApiError(error, `${channel} 연동 URL을 불러오지 못했습니다.`));
    } finally {
      setIsPending(false);
    }
  };

  return { connect, isPending };
}

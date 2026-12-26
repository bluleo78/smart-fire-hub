import { Button } from '../../../components/ui/button';

interface OAuthConnectButtonProps {
  /** 재연결 여부 — true이면 "재연결" 레이블 */
  reauth?: boolean;
  /** 인증 URL 을 읽는 중 — 다시 누르지 못하게 한다 */
  isPending: boolean;
  onConnect: () => void;
}

/**
 * OAuth 팝업 연동 버튼 — 모양만 그린다.
 * 동의 창을 열고 결과를 기다리는 일은 useOAuthConnect 가 맡고, 버튼이 사라져도 기다림이 남도록 카드가 그 훅을 쥔다(WD-2033).
 */
export function OAuthConnectButton({ reauth = false, isPending, onConnect }: OAuthConnectButtonProps) {
  return (
    <Button size="sm" variant={reauth ? 'outline' : 'default'} onClick={onConnect} disabled={isPending}>
      {reauth ? '재연결' : '연동하기'}
    </Button>
  );
}

import { PageTitleOverride } from '@/components/PageTitleSync';
import { InlineBanner } from '@/components/ui/inline-banner';
import { FORBIDDEN_TITLE } from '@/lib/page-title';

/**
 * 403 응답의 공통 표현. 토스트가 아니라 **본문 교체**다 — 재시도할 것이 없는 상황에서
 * 사라지는 토스트를 띄우면 사용자는 화면이 왜 비었는지 알 방법이 없다(설계서 §2).
 *
 * 본문이 권한 안내로 바뀌면 탭 제목도 「접근 권한 없음」으로 맞춘다(WD-1553, WCAG 2.4.2) —
 * URL 은 그대로라 경로 제목이 화면과 어긋나기 때문이다. 이 배너는 늘 본문 전체를 바꾸는 자리에만
 * 쓰이므로(라우트 게이트·페이지 403 분기) 덮어쓰기를 여기 한 곳에 두어 새 403 분기가 빠뜨리지 않게 한다.
 */
export function PermissionDeniedBanner() {
  return (
    <>
      <PageTitleOverride label={FORBIDDEN_TITLE} />
      <InlineBanner variant="warning">이 작업을 수행할 권한이 없습니다.</InlineBanner>
    </>
  );
}

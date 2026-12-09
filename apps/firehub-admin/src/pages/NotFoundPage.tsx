import { ArrowLeft, List } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';

/**
 * 404 페이지 — 존재하지 않는 라우트 진입 시 표시(WD-1336).
 * AdminShell 안에서 렌더되어 상단 바가 함께 보이므로 다른 메뉴로도 바로 갈 수 있다.
 * 없는 주소를 조용히 목록으로 보내면 운영자가 주소 오타·옛 링크를 알아채지 못해 404 를 보인다.
 */
export default function NotFoundPage() {
  const navigate = useNavigate();

  /**
   * 이전 페이지로 — 앱 안에서 이동해 온 기록(React Router 가 history.state.idx 에 둔다)이 있을 때만 뒤로 간다.
   * 새 탭·북마크·붙여넣기로 바로 연 경우(idx 0)는 navigate(-1) 이 아무 일도 안 하거나 콘솔 밖으로 나가
   * 버리므로, 그때는 기본 시작점인 테넌트 목록으로 보낸다.
   * 주의: history.state.idx 는 React Router 내부 값이라 라우터 업그레이드 때 이 의존을 다시 확인한다.
   */
  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate('/tenants');
  };

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center min-h-[60vh]">
      {/* 큰 404 는 장식 — 화면낭독기가 제목으로 읽는 것은 아래 h1 의 의미 있는 문구다. */}
      <p aria-hidden="true" className="text-8xl font-bold text-muted-foreground">
        404
      </p>
      <h1 className="text-xl font-semibold">페이지를 찾을 수 없습니다</h1>
      <p className="text-sm text-muted-foreground">
        요청하신 페이지가 존재하지 않거나 이동되었습니다.
      </p>
      <div className="flex gap-2 mt-2">
        {/* 이전 페이지로 — 잘못 들어온 경우 직전 화면으로 복귀 */}
        <Button variant="outline" onClick={goBack}>
          <ArrowLeft className="h-4 w-4" />
          이전 페이지로
        </Button>
        {/* 테넌트 목록으로 — 콘솔의 기본 시작점(루트가 가는 곳) */}
        <Button onClick={() => navigate('/tenants')}>
          <List className="h-4 w-4" />
          테넌트 목록으로
        </Button>
      </div>
    </div>
  );
}

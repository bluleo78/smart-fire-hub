import { FileText, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { SearchInput } from '@/components/ui/search-input';
import { DelayedStatus } from '@/components/ui/table-empty';
import { useCanWriteProactive,useProactiveTemplates } from '@/hooks/queries/useProactiveMessages';
import { offlineListMessage, useOfflinePaused } from '@/hooks/useOnlineStatus';
import { isForbiddenError } from '@/lib/api-error';
import { formatDateTimeMinute } from '@/lib/formatters';

import { ProactiveReadForbiddenNotice } from '../components/ProactiveReadForbiddenNotice';
import { ProactiveWriteNotice } from '../components/ProactiveWriteNotice';

/**
 * 리포트 양식(템플릿) 목록 탭 — 기본 템플릿과 커스텀 템플릿을 나눠 보여준다.
 * 생성은 서버가 proactive:write 로 막으므로 권한이 없으면 생성 진입점을 숨기고 안내 한 줄만 둔다(WD-133).
 */
export default function ReportTemplatesTab() {
  const { data, isLoading, isError, error, isPaused } = useProactiveTemplates();
  const templates = data ?? [];
  // 데이터 없이 paused(오프라인·재시도 멈춤)면 빈 목록·만들기 버튼으로 오인되지 않게 연결 대기로 그린다(WD-1196, 리포트 목록 WD-971 과 같은 규칙)
  const { waiting, offline } = useOfflinePaused({ data, isPaused });
  const navigate = useNavigate();
  // 노출 결정용 — 최종 판정은 서버. 권한을 불러오는 중에는 버튼도 안내도 보이지 않는다.
  const { canWrite, isLoading: isPermissionsLoading } = useCanWriteProactive();
  // 커스텀 템플릿 이름 검색어. 템플릿이 늘어날수록(#547) 스크롤만으로는
  // 원하는 항목을 찾기 어려워 클라이언트 사이드 필터를 둔다.
  const [customSearch, setCustomSearch] = useState('');

  const builtins = templates.filter((t) => t.builtin);
  const customs = templates.filter((t) => !t.builtin);
  // 커스텀 0건 여부 — 머리글 CTA 숨김과 빈 상태 카드 분기가 같은 조건을 쓰도록 한 곳에서 정한다(WD-1251)
  const isCustomEmpty = customs.length === 0;
  // 이름 기준 대소문자 무시 부분 일치 필터링. 검색어가 없으면 전체 표시.
  // (목록 규모가 작아 useMemo 없이 매 렌더 재계산해도 비용이 미미함 — React Compiler와의
  //  수동 메모이제이션 충돌을 피하기 위해 단순 계산으로 유지)
  const searchKeyword = customSearch.trim().toLowerCase();
  const filteredCustoms = searchKeyword
    ? customs.filter((t) => t.name.toLowerCase().includes(searchKeyword))
    : customs;

  if (isLoading || waiting) {
    return <div className="py-8 text-center text-muted-foreground text-sm">불러오는 중...</div>;
  }

  // 오프라인이라 받은 양식이 없을 때 「기본 템플릿 0개 + 커스텀 템플릿 없음 + 만들기 버튼」을 그리면 정말 비어 있는 것으로 오인된다(WD-1196).
  // 연결 대기 안내만 보이고, 연결되면 TanStack Query 가 자동 재조회해 채운다.
  if (offline) {
    return (
      <div
        className="rounded-lg border border-dashed flex flex-col items-center justify-center py-16 gap-3 text-center"
        data-testid="templates-offline"
      >
        <FileText className="h-10 w-10 text-muted-foreground" />
        <DelayedStatus>{offlineListMessage('리포트 양식')}</DelayedStatus>
      </div>
    );
  }

  // 조회 실패를 「기본 템플릿 0개 + 커스텀 템플릿 없음」으로 그리지 않는다 (WD-137).
  // 403 이면 권한 안내만 보인다 — 쓰기 안내·추가 버튼까지 함께 두면 무엇이 막혔는지 헷갈린다.
  if (isError && isForbiddenError(error)) {
    return <ProactiveReadForbiddenNotice subject="리포트 양식" testId="templates-forbidden" />;
  }
  // 그 밖의 실패는 불러오기 실패 안내 — 작업 목록(ProactiveJobListPage)의 오류 상태와 같은 모양이다.
  if (isError) {
    return (
      <div
        className="rounded-lg border border-dashed flex flex-col items-center justify-center py-16 gap-3 text-center"
        data-testid="templates-error"
      >
        <FileText className="h-10 w-10 text-muted-foreground" />
        <div>
          <p className="text-sm font-medium">리포트 양식을 불러오지 못했습니다</p>
          <p className="text-xs text-muted-foreground mt-1">잠시 후 다시 시도해 주세요.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Built-in templates */}
      <div className="space-y-4">
        <div>
          {/* WD-892: 페이지 h1 바로 아래 위계가 h3 로 건너뛰지 않도록 h2 로 둔다(같은 화면군 JobOverviewTab 과 동일 크기) */}
          <h2 className="text-xl leading-7 font-semibold">기본 템플릿</h2>
          <p className="text-sm text-muted-foreground mt-1">시스템에서 제공하는 기본 리포트 템플릿입니다.</p>
        </div>
        {/* 동일 행의 카드 높이를 균일하게 맞추기 위해 items-stretch(기본값) 유지 */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* WD-755: 기본 템플릿은 점선 외곽선으로 표시하고 면은 card 그대로 — bg-muted 로 깔면 안의 「기본」 secondary 배지가
              라이트에서 muted 와 같은 값이라 사라진다. hover 는 단색 — design-tokens §1-7 */}
          {builtins.map((t) => (
            <Card
              key={t.id}
              className="border-dashed cursor-pointer hover:bg-muted transition-colors flex flex-col"
              onClick={() => navigate(`/ai-insights/templates/${t.id}`)}
            >
              <CardHeader className="pb-2 flex-shrink-0">
                <div className="flex items-start justify-between gap-2">
                  {/* 키보드 접근성(WD-335): 카드 클릭은 마우스로만 열리므로 이름을 양식 링크로 둔다 — Tab 으로 닿고 Enter 로 열린다.
                    클릭은 카드 onClick 과 겹쳐 두 번 이동하지 않게 번지지 않게 막는다.
                    히트 영역(WD-891): inline-flex min-h-8 items-center py-1.5 로 세로를 32px 이상으로 유지한다.
                    min-w-8 은 이름이 짧아도(예: "테스트") 가로가 32px 미만으로 줄지 않게 최소 너비를 못 박는다. */}
                  <CardTitle className="text-sm font-medium">
                    <Link
                      to={`/ai-insights/templates/${t.id}`}
                      className="inline-flex min-h-8 min-w-8 items-center py-1.5 rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {t.name}
                    </Link>
                  </CardTitle>
                  <Badge variant="secondary" className="shrink-0 text-xs">기본</Badge>
                </div>
                {t.description && (
                  <CardDescription className="text-xs line-clamp-2">{t.description}</CardDescription>
                )}
              </CardHeader>
              {/* flex-1로 설정하여 카드 높이가 늘어날 때 콘텐츠 영역이 확장되도록 함 */}
              <CardContent className="flex-1">
                <p className="text-xs text-muted-foreground">섹션 {t.sectionCount}개</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      {/* Custom templates */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xl leading-7 font-semibold">커스텀 템플릿</h2>
            <p className="text-sm text-muted-foreground mt-1">직접 만든 리포트 템플릿입니다.</p>
          </div>
          {/* 빈 상태에서는 카드 안 CTA 하나만 둔다 — ProactiveJobListPage 와 같은 규칙(WD-1251) */}
          {canWrite && !isCustomEmpty && (
            <Button size="sm" onClick={() => navigate('/ai-insights/templates/new')}>
              <Plus className="h-4 w-4" />
              새 템플릿
            </Button>
          )}
        </div>

        {/* 조회만 가능한 사용자에게 추가 버튼이 없는 이유를 알린다 */}
        {!isPermissionsLoading && !canWrite && (
          <ProactiveWriteNotice subject="리포트 양식" testId="templates-readonly-notice" />
        )}

        {isCustomEmpty ? (
          <div
            className="rounded-lg border border-dashed flex flex-col items-center justify-center py-12 gap-3 text-center"
            data-testid="templates-empty"
          >
            <FileText className="h-10 w-10 text-muted-foreground" />
            <div>
              <p className="text-sm font-medium">커스텀 템플릿 없음</p>
              <p className="text-xs text-muted-foreground mt-1">
                나만의 리포트 구조를 만들어 스마트 작업에 사용하세요.
              </p>
            </div>
            {canWrite && (
              <Button size="sm" variant="outline" onClick={() => navigate('/ai-insights/templates/new')}>
                <Plus className="h-4 w-4" />
                새 템플릿
              </Button>
            )}
          </div>
        ) : (
          <>
            <SearchInput
              placeholder="템플릿 이름으로 검색..."
              value={customSearch}
              onChange={setCustomSearch}
            />
            {filteredCustoms.length === 0 ? (
              <div className="rounded-lg border border-dashed flex flex-col items-center justify-center py-12 gap-2 text-center">
                <FileText className="h-8 w-8 text-muted-foreground" />
                <p className="text-sm font-medium">검색 결과 없음</p>
                <p className="text-xs text-muted-foreground">
                  &apos;{customSearch}&apos;와(과) 일치하는 커스텀 템플릿이 없습니다.
                </p>
              </div>
            ) : (
              /* 동일 행의 카드 높이를 균일하게 맞추기 위해 items-stretch(기본값) 유지 */
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {filteredCustoms.map((t) => (
                  <Card
                    key={t.id}
                    className="card-hover cursor-pointer flex flex-col"
                    onClick={() => navigate(`/ai-insights/templates/${t.id}`)}
                  >
                    <CardHeader className="pb-2 flex-shrink-0">
                      <div className="flex items-start justify-between gap-2">
                        <CardTitle className="text-sm font-medium">
                          {/* 히트 영역 32×32(WD-891): 링크 세로를 최소 32px 로 유지하고,
                            이름이 짧아도 가로가 32px 미만이 되지 않도록 min-w-8 로 최소 너비를 함께 둔다 */}
                          <Link
                            to={`/ai-insights/templates/${t.id}`}
                            className="inline-flex min-h-8 min-w-8 items-center py-1.5 rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {t.name}
                          </Link>
                        </CardTitle>
                      </div>
                      {t.description && (
                        <CardDescription className="text-xs line-clamp-2">{t.description}</CardDescription>
                      )}
                    </CardHeader>
                    {/* flex-1로 설정하여 카드 높이가 늘어날 때 콘텐츠 영역이 확장되도록 함 */}
                    <CardContent className="flex-1">
                      <p className="text-xs text-muted-foreground">섹션 {t.sectionCount}개</p>
                      {/* 같은 이름의 양식을 서로 구분하도록 수정 일시(분 단위)를 보인다(WD-824) — 같은 날 고친 양식도 구분되게 한다 */}
                      {t.updatedAt && (
                        <p className="text-xs text-muted-foreground mt-0.5">수정 {formatDateTimeMinute(t.updatedAt)}</p>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

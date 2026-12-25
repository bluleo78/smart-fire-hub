import { FileText, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { PendingButton } from '@/components/PendingButton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { SearchInput } from '@/components/ui/search-input';
import { DelayedStatus } from '@/components/ui/table-empty';
import { LIST_SYNC_INTERVAL_MS } from '@/hooks/queries/listSync';
import { useCanWriteProactive,useProactiveTemplates } from '@/hooks/queries/useProactiveMessages';
import { offlineListMessage, useOfflinePaused } from '@/hooks/useOnlineStatus';
import { extractApiError, isForbiddenError, isRetryableLoadError } from '@/lib/api-error';
import { isFocusDropped } from '@/lib/focus-lost';
import { rowClickProps } from '@/lib/row-click';

import { CustomTemplateCard } from '../components/CustomTemplateCard';
import { ProactiveReadForbiddenNotice } from '../components/ProactiveReadForbiddenNotice';
import { ProactiveWriteNotice } from '../components/ProactiveWriteNotice';

/**
 * 리포트 양식(템플릿) 목록 탭 — 기본 리포트 양식과 커스텀 리포트 양식을 나눠 보여준다.
 * 생성은 서버가 proactive:write 로 막으므로 권한이 없으면 생성 진입점을 숨기고 안내 한 줄만 둔다(WD-133).
 */
export default function ReportTemplatesTab() {
  // 머무는 동안 60초마다 다시 조회해 다른 세션의 양식 생성·삭제를 반영한다 — 옵션이 없으면 마운트 때 한 번만 받아 옛 목록이 남는다(WD-1609)
  const { data, isLoading, isFetching, isError, error, isPaused, errorUpdatedAt, refetch } = useProactiveTemplates({ refetchInterval: LIST_SYNC_INTERVAL_MS });
  // data 가 없을 때 매 렌더 새 빈 배열이 되면 아래 useMemo 의존성이 계속 바뀌므로 data 기준으로 고정한다(WD-1402)
  const templates = useMemo(() => data ?? [], [data]);
  // 데이터 없이 paused(오프라인·재시도 멈춤)면 빈 목록·만들기 버튼으로 오인되지 않게 연결 대기로 그린다(WD-1196, 리포트 목록 WD-971 과 같은 규칙)
  const { waiting, offline } = useOfflinePaused({ data, isPaused });
  const navigate = useNavigate();
  // 노출 결정용 — 최종 판정은 서버. 권한을 불러오는 중에는 버튼도 안내도 보이지 않는다.
  const { canWrite, isLoading: isPermissionsLoading } = useCanWriteProactive();
  // 커스텀 리포트 양식 이름 검색어. 템플릿이 늘어날수록(#547) 스크롤만으로는
  // 원하는 항목을 찾기 어려워 클라이언트 사이드 필터를 둔다.
  const [customSearch, setCustomSearch] = useState('');

  // 「다시 시도」 초점 복구(WD-1250): 재조회가 성공해 실패 상자(와 눌렀던 버튼)가 사라지면 초점이 body 로 떨어진다(WCAG 2.4.3).
  // 눌렀을 때만 표시를 세우고, 성공해 오류가 풀리면 본문 첫 섹션 제목으로 옮긴다 — 사용자가 그 사이 다른 곳에 둔 초점은 빼앗지 않는다.
  // 데이터 없는 쿼리는 refetch 시 status 가 pending(error=null)으로 되돌아가 isLoading 이 true 가 된다. 그대로 두면 로딩 문구가
  // 실패 상자를 갈아치워 버튼이 언마운트되므로, 마지막으로 본 오류(lastError)를 들고 재조회 중에도 실패 상자를 유지한다.
  // 누르지 않은 재조회(다시 연결·invalidateQueries)도 같은 규칙으로 상자를 지킨다(WD-1250 리뷰).
  // 버튼은 PendingButton(aria-disabled)이라 재조회 중·재실패 때도 마운트된 채 초점을 지키고, 그 경우는 따로 옮기지 않는다.
  // 훅이라 early return 보다 앞에서 부른다.
  const retryPressedRef = useRef(false);
  // ref 객체를 403 안내에 그대로 넘긴다 — 자식 마운트 effect 가 부모 effect(아래, 재조회 끝에 false 로 풂)보다 먼저 돌아
  // 눌린 재시도의 결과만 true 로 읽는다. 렌더 중에는 읽지 않는다.
  // 마지막으로 본 오류 — 렌더 중 파생(React 권장 패턴)으로 갱신하고 데이터가 오면 비운다
  const [lastError, setLastError] = useState<unknown>(null);
  // 받아 둔 목록이 있으면 기록하지 않는다 — 아래 비우기와 번갈아 setState 해 무한 렌더가 된다(WD-1250)
  if (isError && !data && error !== lastError) setLastError(error);
  if (data && lastError) setLastError(null);
  const firstHeadingRef = useRef<HTMLHeadingElement>(null);
  // 실패 상자 — 눌린 재시도가 4xx·사용자 전환 오류로 끝나면 「다시 시도」 버튼이 언마운트되므로 초점을 상자로 옮긴다(WD-1250)
  const errorBoxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // paused(오프라인으로 재조회가 멈춤)는 아직 끝난 것이 아니다 — 데이터 없는 쿼리는 isError 가 풀리고 isFetching 도 거짓이라
    // 여기서 표시를 풀면 다시 연결돼 성공·403 이 됐을 때 초점 복구를 놓친다
    if (!retryPressedRef.current || isFetching || isPaused) return;
    // 재조회가 끝났다 — 표시는 한 번만 쓴다(이후 무관한 변화가 초점을 끌어가지 않게)
    retryPressedRef.current = false;
    if (!isFocusDropped()) return;
    // 성공이면 첫 섹션 제목으로, 오류로 끝나 버튼이 사라졌다면 실패 상자로(403 은 안내 컴포넌트가 스스로 가져간다 — ref 가 비어 있어 무시)
    if (!isError) firstHeadingRef.current?.focus({ preventScroll: true });
    else errorBoxRef.current?.focus({ preventScroll: true });
  }, [isFetching, isPaused, isError]);

  const builtins = templates.filter((t) => t.builtin);
  // 커스텀 목록 — templates 가 바뀔 때만 다시 거른다. 검색어 입력마다 새 배열이 만들어지면 아래 필터·카드 memo 가 무력해진다(WD-1402)
  const customs = useMemo(() => templates.filter((t) => !t.builtin), [templates]);
  // 커스텀 0건 여부 — 머리글 CTA 숨김과 빈 상태 카드 분기가 같은 조건을 쓰도록 한 곳에서 정한다(WD-1251)
  const isCustomEmpty = customs.length === 0;
  // WD-1443 리뷰 후속: 기본 리포트 양식은 있으나 재조회 실패로 커스텀 자리가 오류 상자인 상태 — 쓰기 권한자의 「새 리포트 양식」 진입을 막지 않는다
  const isCustomLoadFailed = isCustomEmpty && isError;
  // 이름 기준 대소문자 무시 부분 일치 필터링. 검색어가 없으면 전체 표시.
  // 목록은 서버가 200건씩 모두 읽어 와 최대 2만 건까지 올 수 있고(WD-1321), 글자마다 수백 건을 다시 거르고 그리면 저사양에서 멈추므로(WD-1402)
  // customs·검색어가 바뀔 때만 계산한다. 훅이라 아래 early return 보다 앞에 둔다.
  const searchKeyword = customSearch.trim().toLowerCase();
  const filteredCustoms = useMemo(
    () => (searchKeyword ? customs.filter((t) => t.name.toLowerCase().includes(searchKeyword)) : customs),
    [customs, searchKeyword],
  );
  // 카드 클릭 이동 — 참조를 고정해 CustomTemplateCard(memo)가 부모 재렌더로 다시 그려지지 않게 한다(WD-1402)
  const openTemplate = useCallback((id: number) => navigate(`/ai-insights/templates/${id}`), [navigate]);

  // 보여 줄 행이 없을 때(받아 둔 목록이 없거나 빈 배열일 때)만 전체 실패 상자를 쓴다 — 배경 재조회만 실패하면 받은 목록을 유지한다(WD-146 규칙).
  // 재조회 중(쿼리가 pending 으로 돌아가 isError 가 풀려도)에는 마지막 오류로 실패 상자를 유지한다.
  // WD-1250 리뷰: 오프라인으로 재조회가 멈춘(paused) 동안은 isFetching 이 거짓이라 isPaused 도 재조회 중으로 본다 — 아니면 상자가 연결 대기 안내로 바뀐다
  // 데이터가 없고 마지막 오류가 남아 있으면(재조회 중·paused·취소/리셋으로 pending 에 멈춘 경우 포함) 빈 목록이 아니라 실패 상자를 보인다
  // WD-1443: 「행 없음」은 data 가 없을 때뿐 아니라 받아 둔 목록이 빈 배열일 때도 포함한다 — 캐시된 [] 위 재조회가 실패하면 빈 상태만 보여 실패를 거짓 안내했다.
  // 데이터가 있으면 재조회 중에도 status 가 error 로 유지되므로 isError 로 충분하다(lastError 보조는 data 없는 경우 전용).
  const noRows = !data || data.length === 0;
  const showError = noRows && (isError || (!data && lastError !== null));
  const shownError = isError ? error : lastError;

  // WD-1250 리뷰: 실패 상자(403 안내 포함)가 보이는 중에는 오프라인으로 paused(waiting)여도 로딩 문구로 바꾸지 않는다 — 눌렀던 「다시 시도」가
  // 언마운트되면 초점이 body 로 떨어지고 낭독도 끊긴다. 받아 둔 목록이 없고 보여 줄 실패도 없을 때만 로딩 문구를 쓴다.
  // 데이터도 오류도 없는데 로딩·대기 상태도 아닌 경우(취소·리셋)에도 빈 목록 대신 로딩 문구를 쓴다.
  // 단 오프라인(offline)이면 아래 연결 대기 안내(WD-1196)가 맡는다 — 여기서 먼저 로딩 문구로 가로채지 않는다
  if (!showError && !offline && (isLoading || waiting || !data)) {
    return <div className="py-8 text-center text-muted-foreground text-sm">불러오는 중...</div>;
  }

  // 오프라인이라 받은 양식이 없을 때 「기본 리포트 양식 0개 + 커스텀 리포트 양식 없음 + 만들기 버튼」을 그리면 정말 비어 있는 것으로 오인된다(WD-1196).
  // 연결 대기 안내만 보이고, 연결되면 TanStack Query 가 자동 재조회해 채운다.
  // WD-1250 리뷰: 실패 상자가 있으면(오프라인 재시도 포함) 연결 대기 안내보다 실패 상자를 우선한다
  if (offline && !showError) {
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

  // 조회 실패를 「기본 리포트 양식 0개 + 커스텀 리포트 양식 없음」으로 그리지 않는다 (WD-137).
  // 403 이면 권한 안내만 보인다 — 쓰기 안내·추가 버튼까지 함께 두면 무엇이 막혔는지 헷갈린다.
  // WD-1250 리뷰: 403 은 재조회 중(쿼리가 pending 으로 돌아가 isError 가 풀림)에도 마지막 오류(shownError)로 판정해 안내를 유지한다 —
  // isError 만 보면 재조회 동안 일반 실패 상자로 바뀌었다가 되돌아온다.
  if (showError && isForbiddenError(shownError)) {
    return <ProactiveReadForbiddenNotice subject="리포트 양식" testId="templates-forbidden" focusOnMountIfDroppedRef={retryPressedRef} />;
  }
  // 그 밖의 실패는 불러오기 실패 안내 — 카드 격자라 작업 목록의 표 안 실패 행(TableErrorRow) 대신 점선 상자에 같은 내용(서버 사유·다시 시도)을 둔다.
  if (showError) {
    return (
      <div
        ref={errorBoxRef}
        tabIndex={-1}
        className="rounded-lg border border-dashed flex flex-col items-center justify-center py-16 gap-3 text-center focus-visible:outline-none"
        data-testid="templates-error"
      >
        <FileText className="h-10 w-10 text-muted-foreground" />
        <div>
          <p className="text-sm font-medium">리포트 양식을 불러오지 못했습니다</p>
          {/* WD-1250: 서버가 돌려준 사유(없으면 일반 문구)를 role=alert 로 알린다 — TableErrorRow 와 같은 DelayedStatus */}
          <DelayedStatus role="alert" announceKey={String(errorUpdatedAt)} className="text-xs text-muted-foreground mt-1">
            {extractApiError(shownError, '잠시 후 다시 시도해 주세요.')}
          </DelayedStatus>
        </div>
        {/* 재조회 중에도 실패 상자·문구를 「다시 시도」로 그대로 둔다 — 버튼이 언마운트되거나 문구가 바뀌면 초점·낭독이 끊긴다. 잠금은 aria-disabled 라 초점이 남는다(WD-1250) */}
        {/* 4xx(다시 해도 같은 결과)와 사용자 전환 오류에는 「다시 시도」를 그리지 않는다(isRetryableLoadError) */}
        {isRetryableLoadError(shownError) && (
          <PendingButton
            // 오프라인으로 멈춘(paused) 재조회도 진행 중으로 잠근다 — 눌러도 아무 반응 없는 버튼으로 보이지 않게
            pending={isFetching || isPaused}
            variant="outline"
            size="sm"
            onClick={() => {
              retryPressedRef.current = true;
              refetch();
            }}
          >
            다시 시도
          </PendingButton>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Built-in templates */}
      <div className="space-y-4">
        <div>
          {/* WD-892: 페이지 h1 바로 아래 위계가 h3 로 건너뛰지 않도록 h2 로 둔다(같은 화면군 JobOverviewTab 과 동일 크기) */}
          <h2 ref={firstHeadingRef} tabIndex={-1} className="text-xl leading-7 font-semibold focus-visible:outline-none">기본 리포트 양식</h2>
          <p className="text-sm text-muted-foreground mt-1">시스템에서 제공하는 기본 리포트 양식입니다.</p>
        </div>
        {/* 동일 행의 카드 높이를 균일하게 맞추기 위해 items-stretch(기본값) 유지 */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* WD-755: 기본 리포트 양식은 점선 외곽선으로 표시하고 면은 card 그대로 — bg-muted 로 깔면 안의 「기본」 secondary 배지가
              라이트에서 muted 와 같은 값이라 사라진다. hover 는 단색 — design-tokens §1-7 */}
          {builtins.map((t) => (
            <Card
              key={t.id}
              className="border-dashed cursor-pointer hover:bg-muted transition-colors flex flex-col"
              // 행 클릭은 글자 선택·Shift 는 무시, Ctrl/Cmd/가운데는 새 탭 — 판정은 row-click.ts(WD-1290·WD-1291)
              {...rowClickProps(`/ai-insights/templates/${t.id}`, navigate)}
            >
              <CardHeader className="pb-2 flex-shrink-0">
                <div className="flex items-start justify-between gap-2">
                  {/* 키보드 접근성(WD-335): 카드 클릭은 마우스로만 열리므로 이름을 양식 링크로 둔다 — Tab 으로 닿고 Enter 로 열린다.
                    클릭은 카드 onClick 과 겹쳐 두 번 이동하지 않게 번지지 않게 막는다.
                    히트 영역(WD-891): inline-flex min-h-8 items-center py-1.5 로 세로를 32px 이상으로 유지한다.
                    min-w-8 은 이름이 짧아도(예: "테스트") 가로가 32px 미만으로 줄지 않게 최소 너비를 못 박는다. */}
                  {/* 띄어쓰기 없는 긴 이름이 「기본」 배지를 밀어내며 카드 밖으로 넘치지 않게 한다 — CustomTemplateCard 와 같다(WD-1991) */}
                  <CardTitle className="min-w-0 text-sm font-medium">
                    <Link
                      to={`/ai-insights/templates/${t.id}`}
                      className="inline-flex min-h-8 min-w-8 items-center py-1.5 wrap-anywhere rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
            <h2 className="text-xl leading-7 font-semibold">커스텀 리포트 양식</h2>
            <p className="text-sm text-muted-foreground mt-1">직접 만든 리포트 양식입니다.</p>
          </div>
          {/* 빈 상태에서는 카드 안 CTA 하나만 둔다 — ProactiveJobListPage 와 같은 규칙(WD-1251) */}
          {canWrite && (!isCustomEmpty || isCustomLoadFailed) && (
            <Button size="sm" onClick={() => navigate('/ai-insights/templates/new')}>
              <Plus className="h-4 w-4" />
              새 리포트 양식
            </Button>
          )}
        </div>

        {/* 조회만 가능한 사용자에게 추가 버튼이 없는 이유를 알린다 */}
        {!isPermissionsLoading && !canWrite && (
          <ProactiveWriteNotice subject="리포트 양식" testId="templates-readonly-notice" />
        )}

        {isCustomLoadFailed && isForbiddenError(error) ? (
          // WD-1443 리뷰 후속: 403 은 다시 해도 같으므로 전체 화면 분기와 같게 권한 안내로 알린다(눌렀던 버튼이 사라지면 안내가 초점을 가져간다)
          <ProactiveReadForbiddenNotice subject="리포트 양식" testId="templates-custom-forbidden" focusOnMountIfDroppedRef={retryPressedRef} />
        ) : isCustomLoadFailed ? (
          // WD-1443: 기본 리포트 양식은 보이는데(받아 둔 목록이 있어 위 전체 실패 상자는 아니다) 재조회가 실패했고 커스텀은 0건으로 받아 둔 상태 —
          // 「커스텀 리포트 양식 없음」만 두면 실패를 거짓 안내하므로 이 자리에 서버 사유와 「다시 시도」를 둔다. 기본 리포트 양식 목록은 그대로 유지한다.
          // 눌렀을 때의 초점 복구는 위 retryPressedRef effect 가 맡는다(성공하면 첫 섹션 제목으로).
          // 리뷰 후속: 다시 시도 뒤 4xx 로 버튼이 사라지면 초점이 body 로 떨어지므로 상자가 받는다(위 effect 가 errorBoxRef 로 옮긴다 — 전체 실패 상자와는 동시에 그려지지 않는다)
          <div
            ref={errorBoxRef}
            tabIndex={-1}
            className="rounded-lg border border-dashed flex flex-col items-center justify-center py-12 gap-3 text-center focus-visible:outline-none"
            data-testid="templates-custom-error"
          >
            <FileText className="h-10 w-10 text-muted-foreground" />
            <div>
              <p className="text-sm font-medium">커스텀 리포트 양식을 새로 불러오지 못했습니다</p>
              <DelayedStatus role="alert" announceKey={String(errorUpdatedAt)} className="text-xs text-muted-foreground mt-1">
                {extractApiError(error, '잠시 후 다시 시도해 주세요.')}
              </DelayedStatus>
            </div>
            {isRetryableLoadError(error) && (
              <PendingButton
                pending={isFetching || isPaused}
                variant="outline"
                size="sm"
                onClick={() => {
                  retryPressedRef.current = true;
                  refetch();
                }}
              >
                다시 시도
              </PendingButton>
            )}
          </div>
        ) : isCustomEmpty ? (
          <div
            className="rounded-lg border border-dashed flex flex-col items-center justify-center py-12 gap-3 text-center"
            data-testid="templates-empty"
          >
            <FileText className="h-10 w-10 text-muted-foreground" />
            <div>
              <p className="text-sm font-medium">커스텀 리포트 양식 없음</p>
              <p className="text-xs text-muted-foreground mt-1">
                나만의 리포트 구조를 만들어 스마트 작업에 사용하세요.
              </p>
            </div>
            {canWrite && (
              <Button size="sm" variant="outline" onClick={() => navigate('/ai-insights/templates/new')}>
                <Plus className="h-4 w-4" />
                새 리포트 양식
              </Button>
            )}
          </div>
        ) : (
          <>
            <SearchInput
              placeholder="리포트 양식 이름으로 검색..."
              value={customSearch}
              onChange={setCustomSearch}
              // 입력이 멈춘 뒤 한 번만 필터·재렌더한다(WD-1402)
              debounceMs={300}
            />
            {filteredCustoms.length === 0 ? (
              <div className="rounded-lg border border-dashed flex flex-col items-center justify-center py-12 gap-2 text-center">
                <FileText className="h-8 w-8 text-muted-foreground" />
                <p className="text-sm font-medium">검색 결과 없음</p>
                <p className="text-xs text-muted-foreground">
                  &apos;{customSearch}&apos;와(과) 일치하는 커스텀 리포트 양식이 없습니다.
                </p>
              </div>
            ) : (
              /* 동일 행의 카드 높이를 균일하게 맞추기 위해 items-stretch(기본값) 유지 */
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {filteredCustoms.map((t) => (
                  <CustomTemplateCard key={t.id} template={t} onOpen={openTemplate} />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

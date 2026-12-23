import { useQueryClient } from '@tanstack/react-query';
import { Zap } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import type { ProactiveJob } from '@/api/proactive';
import { PageHeading } from '@/components/PageHeading';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { hasRunInFlight, proactiveJobListKeys, useCanAdminProactive } from '@/hooks/queries/useProactiveMessages';
import { useTabReselect } from '@/hooks/useTabReselect';

import { WorkspaceJobsTable } from './components/WorkspaceJobsTable';
import ProactiveJobListPage from './ProactiveJobListPage';

/** 「워크스페이스 전체」 보기의 주소 값 — 새로고침·링크 공유 시에도 같은 보기로 열리게 URL 에 둔다. */
const WORKSPACE_VIEW = 'workspace';

/** 주소의 보기 값을 푼다 — 렌더 값과 지금 브라우저 주소를 같은 규칙으로 견주려고 한 곳에 둔다 (WD-1768). */
const viewOf = (params: URLSearchParams) => (params.get('view') === WORKSPACE_VIEW ? WORKSPACE_VIEW : 'mine');

export default function AiInsightJobsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  // 관리자(proactive:admin)에게만 「워크스페이스 전체」 보기를 둔다 (WD-192).
  // 작성자가 정지·제거되거나 권한을 잃어 아무도 정리할 수 없던 작업을 관리자가 끄거나 지울 수 있게 한다.
  const { canAdmin } = useCanAdminProactive();
  const view = canAdmin ? viewOf(searchParams) : 'mine';

  // 한 번 연 탭의 값 집합 (WD-1401).
  // 탭을 오갈 때마다 목록 표(수십~수백 행)를 처음부터 다시 그리면 전환이 느리다. 한 번 연 탭은 마운트를 유지하고
  // 숨기기만 한다. 아직 안 연 탭은 지금처럼 마운트하지 않아 주소로 바로 들어온 탭의 목록만 요청한다.
  const [visited, setVisited] = useState<Set<string>>(() => new Set());
  // 렌더 중 파생: view 가 바뀌어 아직 집합에 없으면 추가한다(effect 없이 같은 렌더에서 반영).
  // 권한을 모르는 첫 렌더(canAdmin=false)에는 탭 UI 가 없고 view 가 'mine' 으로 눌려 있어, 그때 기록하면
  // ?view=workspace 로 들어온 관리자에게 안 연 내 작업 패널이 forceMount 로 남는다 — 관리자 확인 뒤에만 기록한다.
  if (canAdmin && !visited.has(view)) {
    setVisited(new Set(visited).add(view));
  }
  // 두 탭이 같은 규칙을 쓰도록 한 곳에서 만든다 — 숨김 클래스는 늘, forceMount 는 방문한 탭에만(WD-1401)
  const keepMountedProps = (tab: string) => ({
    className: 'data-[state=inactive]:hidden',
    ...(visited.has(tab) ? { forceMount: true as const } : {}),
  });

  // 숨겨 둔 탭으로 돌아오면 재마운트 재조회가 없다 — 그 탭 목록이 (a) 실패로 비어 있거나 (b) staleTime 이 지났으면 그때 다시 부른다(WD-1401).
  // 예전에는 탭 전환 재마운트가 이 재조회를 해 줬다(a: 오프라인이면 연결 대기 안내 WD-971, b: 오래된 목록 갱신).
  // (c) 「내 작업」 목록에 실행 중 작업이 있으면 신선해도 다시 부른다 — 숨긴 동안 5초 폴링이 꺼져 있어, 그사이 끝난 실행이
  // 복귀 뒤 최대 5초 더 「실행 중」으로 보이지 않게 한다(WD-1401 리뷰 후속).
  // 그 밖의 신선한 데이터는 다시 부르지 않는다(탭 전환 성능 이득 유지). 이미 요청 중(fetchStatus !== 'idle')이면 겹쳐 부르지 않는다 —
  // 처음 마운트 때는 자식 쿼리가 먼저 요청을 시작해 여기서 중복 요청이 나가지 않는다.
  const queryClient = useQueryClient();
  useEffect(() => {
    const key = view === WORKSPACE_VIEW ? proactiveJobListKeys.workspace : proactiveJobListKeys.mine;
    const state = queryClient.getQueryState(key);
    if (!state || state.fetchStatus !== 'idle') return;
    const failedEmpty = state.status === 'error' && state.data === undefined;
    const stale = queryClient.getQueryCache().find({ queryKey: key, exact: true })?.isStale() ?? false;
    const runningMine = view !== WORKSPACE_VIEW && hasRunInFlight(state.data as ProactiveJob[] | undefined);
    if (failedEmpty || stale || runningMine) {
      void queryClient.refetchQueries({ queryKey: key, exact: true, type: 'active' });
    }
  }, [view, queryClient]);

  const handleViewChange = (next: string) => {
    setSearchParams(next === WORKSPACE_VIEW ? { view: WORKSPACE_VIEW } : {});
  };
  // 전환이 끝나기 전에 원래 탭을 다시 눌러도 마지막 누름이 이기게 한다(WD-1823)
  const { selectTab, onListKeyDown, tabReselectProps } = useTabReselect(handleViewChange, viewOf);

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Zap className="h-6 w-6" />
        <div>
          <PageHeading>스마트 작업</PageHeading>
          <p className="text-sm text-muted-foreground mt-0.5">AI가 자동으로 실행하는 분석/요약 작업을 관리합니다</p>
        </div>
      </div>
      {canAdmin ? (
        <Tabs value={view} onValueChange={selectTab}>
          <TabsList onKeyDown={onListKeyDown}>
            <TabsTrigger value="mine" {...tabReselectProps('mine')}>내 작업</TabsTrigger>
            <TabsTrigger value={WORKSPACE_VIEW} {...tabReselectProps(WORKSPACE_VIEW)}>워크스페이스 전체</TabsTrigger>
          </TabsList>
          {/*
            방문한 탭에만 forceMount 를 준다(true 리터럴 타입이라 조건부로 펼쳐 넘긴다). Radix 는 forceMount 면
            비활성 패널에도 hidden 을 붙이지 않고 내용을 그대로 그리므로, 비활성일 때 숨기는 클래스를 직접 준다 (WD-1401).
            display:none 이라 화면·접근성 트리·Tab 순서에서 모두 빠진다.
          */}
          <TabsContent
            value="mine"
            {...keepMountedProps('mine')}
          >
            <ProactiveJobListPage active={view === 'mine'} />
          </TabsContent>
          <TabsContent
            value={WORKSPACE_VIEW}
            {...keepMountedProps(WORKSPACE_VIEW)}
          >
            <WorkspaceJobsTable active={view === WORKSPACE_VIEW} />
          </TabsContent>
        </Tabs>
      ) : (
        <ProactiveJobListPage />
      )}
    </div>
  );
}

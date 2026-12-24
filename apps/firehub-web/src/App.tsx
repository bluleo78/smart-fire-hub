import { ThemeProvider } from 'next-themes';
import { lazy,Suspense } from 'react';
import { BrowserRouter, Navigate, Route,Routes } from 'react-router-dom';

import { AdminOrPermissionRoute } from './components/AdminOrPermissionRoute';
import { AppLayout } from './components/layout/AppLayout';
import { NavigationHistoryTracker } from './components/NavigationHistoryTracker';
import { PageErrorBoundary } from './components/PageErrorBoundary';
import { PageTitleSync } from './components/PageTitleSync';
import { ProtectedRoute } from './components/ProtectedRoute';
import { Skeleton } from './components/ui/skeleton';
import { Toaster } from './components/ui/sonner';
import { AuthProvider } from './hooks/AuthContext';
import { BrandingProvider } from './hooks/useBranding';
import { ThemeColorProvider } from './hooks/useThemeColor';

// Lazy-loaded pages
const LoginPage = lazy(() => import('./pages/LoginPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const SignupPage = lazy(() => import('./pages/SignupPage'));
const ChangePasswordPage = lazy(() => import('./pages/ChangePasswordPage'));
const HomePage = lazy(() => import('./pages/HomePage'));
const ProfilePage = lazy(() => import('./pages/ProfilePage'));
const UserListPage = lazy(() => import('./pages/admin/UserListPage'));
const UserDetailPage = lazy(() => import('./pages/admin/UserDetailPage'));
const RoleListPage = lazy(() => import('./pages/admin/RoleListPage'));
const RoleDetailPage = lazy(() => import('./pages/admin/RoleDetailPage'));
const AuditLogListPage = lazy(() => import('./pages/admin/AuditLogListPage'));
const SettingsPage = lazy(() => import('./pages/admin/SettingsPage'));
const ApiConnectionListPage = lazy(() => import('./pages/admin/ApiConnectionListPage'));
const ApiConnectionDetailPage = lazy(() => import('./pages/admin/ApiConnectionDetailPage'));
const CategoryListPage = lazy(() => import('./pages/data/CategoryListPage'));
const DatasetListPage = lazy(() => import('./pages/data/DatasetListPage'));
const DatasetCreatePage = lazy(() => import('./pages/data/DatasetCreatePage'));
const DatasetDetailPage = lazy(() => import('./pages/data/DatasetDetailPage'));
const PipelineListPage = lazy(() => import('./pages/pipeline/PipelineListPage'));
const PipelineEditorPage = lazy(() => import('./pages/pipeline/PipelineEditorPage'));
const QueryListPage = lazy(() => import('./pages/analytics/QueryListPage'));
const QueryEditorPage = lazy(() => import('./pages/analytics/QueryEditorPage'));
const ChartListPage = lazy(() => import('./pages/analytics/ChartListPage'));
const ChartBuilderPage = lazy(() => import('./pages/analytics/ChartBuilderPage'));
const DashboardListPage = lazy(() => import('./pages/analytics/DashboardListPage'));
const DashboardEditorPage = lazy(() => import('./pages/analytics/DashboardEditorPage'));
const AiInsightJobsPage = lazy(() => import('./pages/ai-insights/AiInsightJobsPage'));
const ReportsPage = lazy(() => import('./pages/ai-insights/ReportsPage'));
const ProactiveJobDetailPage = lazy(() => import('./pages/ai-insights/ProactiveJobDetailPage'));
const ReportTemplateDetailPage = lazy(() => import('./pages/ai-insights/ReportTemplateDetailPage'));
const ExecutionDetailPage = lazy(() => import('./pages/ai-insights/ExecutionDetailPage'));
const ReportViewerPage = lazy(() => import('./pages/ai-insights/ReportViewerPage'));
const ChannelsPage = lazy(() => import('./pages/settings/ChannelsPage'));
const OntologyPage = lazy(() => import('./pages/admin/OntologyPage'));
const ReviewInboxPage = lazy(() => import('./pages/graphrag/ReviewInboxPage'));

function PageSkeleton() {
  return (
    <div className="space-y-6 p-6">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-96 w-full" />
    </div>
  );
}

function App() {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <BrandingProvider>
      <ThemeColorProvider>
      <BrowserRouter>
      {/* 앱 안 이동 기록(WD-667) — useGoBack 의 「돌아갈 기록」 판정용. 페이지보다 먼저 렌더되도록 인증·라우트 앞에 둔다 */}
      <NavigationHistoryTracker />
      <AuthProvider>
        {/* 경로별 탭 제목(WD-580) — 인증 화면(AppLayout 밖)까지 덮도록 레이아웃이 아닌 라우터 최상단에 한 번만 둔다 */}
        <PageTitleSync />
        <Routes>
          {/* 퍼블릭 라우트: 각 페이지를 ErrorBoundary + Suspense로 감싸 렌더링 오류 격리 */}
          <Route path="/login" element={<PageErrorBoundary><Suspense fallback={<PageSkeleton />}><LoginPage /></Suspense></PageErrorBoundary>} />
          <Route path="/signup" element={<PageErrorBoundary><Suspense fallback={<PageSkeleton />}><SignupPage /></Suspense></PageErrorBoundary>} />
          {/* 첫 로그인 비밀번호 변경 강제(WD-2) — AppLayout·ProtectedRoute 밖. 인증·표식 확인은 페이지가 직접 한다. */}
          <Route path="/change-password" element={<PageErrorBoundary><Suspense fallback={<PageSkeleton />}><ChangePasswordPage /></Suspense></PageErrorBoundary>} />
          <Route element={<ProtectedRoute />}>
            {/* 앱 내부 라우트: AppLayout 전체를 PageErrorBoundary로 감싸 페이지 오류를 흰 화면 대신 폴백 UI로 처리 */}
            <Route element={<PageErrorBoundary><AppLayout /></PageErrorBoundary>}>
              <Route path="/" element={<HomePage />} />
              <Route path="/profile" element={<ProfilePage />} />
              <Route path="/settings/channels" element={<ChannelsPage />} />
              <Route path="/data/categories" element={<CategoryListPage />} />
              <Route path="/data/datasets" element={<DatasetListPage />} />
              {/* 데이터셋 생성 — 서버 POST /datasets 가 dataset:write 를 요구한다. 주소로 직접 들어와 양식을 다 채운 뒤에야 403 을 받지 않게
                  진입부터 같은 권한으로 막고, 없으면 레이아웃 안에서 권한 안내를 보인다(WD-144) */}
              <Route element={<AdminOrPermissionRoute permission="dataset:write" />}>
                <Route path="/data/datasets/new" element={<DatasetCreatePage />} />
              </Route>
              <Route path="/data/datasets/:id" element={<DatasetDetailPage />} />
              {/* 목록 조회 — 서버 GET /pipelines 가 pipeline:read 를 요구한다. 권한 없는 직접 URL 은 빈 표 대신 권한 안내를 보인다(WD-1307). */}
              <Route element={<AdminOrPermissionRoute permission="pipeline:read" />}>
                <Route path="/pipelines" element={<PipelineListPage />} />
              </Route>
              {/* 파이프라인 생성 — 서버 POST /pipelines 가 pipeline:write 를 요구한다. 주소로 직접 들어와 편집기를 다 채운 뒤에야 403 을 받지 않게
                  진입부터 같은 권한으로 막고, 없으면 레이아웃 안에서 권한 안내를 보인다(WD-219, 데이터셋 생성 WD-144 선례) */}
              <Route element={<AdminOrPermissionRoute permission="pipeline:write" />}>
                <Route path="/pipelines/new" element={<PipelineEditorPage />} />
              </Route>
              <Route path="/pipelines/:id" element={<PipelineEditorPage />} />
              <Route path="/pipelines/:id/executions/:execId" element={<PipelineEditorPage />} />
              <Route path="/analytics/queries" element={<QueryListPage />} />
              <Route path="/analytics/queries/new" element={<QueryEditorPage />} />
              <Route path="/analytics/queries/:id" element={<QueryEditorPage />} />
              <Route path="/analytics/charts" element={<ChartListPage />} />
              <Route path="/analytics/charts/new" element={<ChartBuilderPage />} />
              <Route path="/analytics/charts/:id" element={<ChartBuilderPage />} />
              <Route path="/analytics/dashboards" element={<DashboardListPage />} />
              <Route path="/analytics/dashboards/:id" element={<DashboardEditorPage />} />
              <Route path="/ai-insights/jobs" element={<AiInsightJobsPage />} />
              <Route path="/ai-insights/jobs/new" element={<ProactiveJobDetailPage />} />
              <Route path="/ai-insights/jobs/:id" element={<ProactiveJobDetailPage />} />
              <Route path="/ai-insights/reports" element={<ReportsPage />} />
              {/* 구 경로 유지 — 위젯 네비게이션·북마크가 이 경로를 참조한다 */}
              <Route
                path="/ai-insights/templates"
                element={<Navigate to="/ai-insights/reports?tab=templates" replace />}
              />
              <Route path="/ai-insights/templates/new" element={<ReportTemplateDetailPage />} />
              <Route path="/ai-insights/templates/:id" element={<ReportTemplateDetailPage />} />
              <Route path="/ai-insights/jobs/:jobId/executions/:executionId" element={<ExecutionDetailPage />} />
              <Route path="/ai-insights/jobs/:jobId/executions/:executionId/report" element={<ReportViewerPage />} />
              {/* 지식그래프 — admin 게이팅 밖(인증만 필요). view 파라미터로 그래프 탐색(explore)/지식 모델(model) 뷰를 전환. */}
              <Route path="/knowledge-graph" element={<Navigate to="/knowledge-graph/explore" replace />} />
              <Route path="/knowledge-graph/:view" element={<OntologyPage />} />
              <Route path="/knowledge-graph/review" element={<ReviewInboxPage />} />
              {/* 구 URL 하위호환 — 북마크 리다이렉트. */}
              <Route path="/knowledge-graph/synonym-review" element={<Navigate to="/knowledge-graph/review" replace />} />
              {/* 구 URL 하위호환 — 관리 화면 권한 가드 밖에 둬야 권한 없는 사용자의 북마크도 리다이렉트된다. */}
              <Route path="/admin/ontology" element={<Navigate to="/knowledge-graph/explore" replace />} />
              {/* 관리 화면은 역할 이름(ADMIN)이 아니라 화면별 권한 코드로 연다(WD-121) — 서버가 같은 코드로 인가한다.
                  ADMIN 은 모두 통과. 권한이 없으면 홈으로 튕기지 않고 레이아웃 안에서 권한 안내를 보인다. */}
              {/* 설정은 ADMIN 또는 security:settings 보유자(스펙 §5-1). 탭 노출은 페이지가 권한별로 정한다. */}
              <Route element={<AdminOrPermissionRoute permission="security:settings" />}>
                <Route path="/admin/settings" element={<SettingsPage />} />
              </Route>
              {/* 구 URL 하위호환 — 도착지(/admin/settings)가 자기 권한으로 판정하므로 가드 밖에 둔다. */}
              <Route path="/admin/ai-settings" element={<Navigate to="/admin/settings" replace />} />
              {/* GET /users·/users/{id} = user:read */}
              <Route element={<AdminOrPermissionRoute permission="user:read" />}>
                <Route path="/admin/users" element={<UserListPage />} />
                <Route path="/admin/users/:id" element={<UserDetailPage />} />
              </Route>
              {/* GET /roles·/roles/{id} = role:read */}
              <Route element={<AdminOrPermissionRoute permission="role:read" />}>
                <Route path="/admin/roles" element={<RoleListPage />} />
                <Route path="/admin/roles/:id" element={<RoleDetailPage />} />
              </Route>
              {/* GET /admin/audit-logs = audit:read */}
              <Route element={<AdminOrPermissionRoute permission="audit:read" />}>
                <Route path="/admin/audit-logs" element={<AuditLogListPage />} />
              </Route>
              {/* GET /api-connections·/api-connections/{id} = apiconnection:read — 일반 USER 역할도 기본으로 가진다(V26). */}
              <Route element={<AdminOrPermissionRoute permission="apiconnection:read" />}>
                <Route path="/admin/api-connections" element={<ApiConnectionListPage />} />
                <Route path="/admin/api-connections/:id" element={<ApiConnectionDetailPage />} />
              </Route>
              {/* catch-all 라우트 — AppLayout 내부에 두어 사이드바·헤더가 함께 표시되도록 함 (이슈 #81).
                  미인증 사용자는 ProtectedRoute에서 이미 /login으로 리다이렉트되므로 기존 동작 유지. */}
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Route>
        </Routes>
        {/* richColors: 성공/오류/경고 토스트가 서로 다른 배경색을 갖도록 한다 (06-feedback-states §D).
            이게 없으면 ui/sonner.tsx가 고정한 --normal-bg(var(--popover))가 모든 종류에 적용돼
            아이콘만 다르고 배경이 같아, 오류 토스트가 시각적으로 오류로 읽히지 않는다.
            closeButtonAriaLabel: 닫기 버튼을 스크린 리더가 sonner 기본값 「Close toast」로 읽지 않게 한다 (WD-1802).
            containerAriaLabel: 알림 영역 이름을 sonner 기본값 「Notifications」로 읽지 않게 한다 (WD-1884). */}
        <Toaster richColors containerAriaLabel="알림" toastOptions={{ closeButtonAriaLabel: '알림 닫기' }} />
      </AuthProvider>
    </BrowserRouter>
    </ThemeColorProvider>
    </BrandingProvider>
    </ThemeProvider>
  );
}

export default App;

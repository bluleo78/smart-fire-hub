import { Check, Copy, File as FileIcon, Image, ShieldAlert } from 'lucide-react';
import { Suspense, useCallback, useState } from 'react';
import ReactMarkdown, { type ExtraProps } from 'react-markdown';
import bash from 'react-syntax-highlighter/dist/esm/languages/prism/bash';
import javascript from 'react-syntax-highlighter/dist/esm/languages/prism/javascript';
import json from 'react-syntax-highlighter/dist/esm/languages/prism/json';
import python from 'react-syntax-highlighter/dist/esm/languages/prism/python';
import sql from 'react-syntax-highlighter/dist/esm/languages/prism/sql';
import typescript from 'react-syntax-highlighter/dist/esm/languages/prism/typescript';
import SyntaxHighlighter from 'react-syntax-highlighter/dist/esm/prism-light';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import remarkGfm from 'remark-gfm';
import { toast } from 'sonner';

import { parseUtcDate } from '@/lib/formatters';

import { useDataset } from '../../hooks/queries/useDatasets';
import { useGuardedNavigate } from '../../hooks/useGuardedNavigate';
import { parsePolicyBlocked, policyBlockedLabel } from '../../lib/policy-blocked';
import { cn } from '../../lib/utils';
import type { AIAttachment, AIMessage, AIToolCall } from '../../types/ai';
import { useAI } from './AIProvider';
import { goToAnswerAnchor } from './answer-anchor';
import { CanvasPlaceholderCard } from './canvas/CanvasPlaceholderCard';
import { isModifiedClick, useAppLinkClick } from './useAppLinkClick';
import { WidgetErrorBoundary } from './widgets/WidgetErrorBoundary';
import { getWidget } from './widgets/WidgetRegistry';
import { WidgetSkeleton } from './widgets/WidgetSkeleton';

SyntaxHighlighter.registerLanguage('sql', sql);
SyntaxHighlighter.registerLanguage('python', python);
SyntaxHighlighter.registerLanguage('javascript', javascript);
SyntaxHighlighter.registerLanguage('typescript', typescript);
SyntaxHighlighter.registerLanguage('json', json);
SyntaxHighlighter.registerLanguage('bash', bash);

const codeStyle = oneDark as Record<string, React.CSSProperties>;

/**
 * 코드블록 래퍼 컴포넌트
 * - 언어 레이블과 복사 버튼을 오른쪽 상단에 항상 표시한다
 * - 복사 완료 시 2초간 체크 아이콘으로 전환하고 toast 피드백을 제공한다
 */
function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      toast.success('코드가 복사되었습니다.');
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {
      toast.error('복사에 실패했습니다.');
    });
  }, [code]);

  return (
    <div className="relative my-2">
      {/* 언어 레이블 + 복사 버튼 — 항상 표시 */}
      <div className="flex items-center justify-between px-3 py-1 bg-muted/60 rounded-t-md border border-b-0 border-muted">
        <span className="text-xs text-muted-foreground font-mono">{language}</span>
        <button
          onClick={handleCopy}
          className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors px-1.5 py-0.5 rounded hover:bg-muted"
          aria-label="코드 복사"
        >
          {copied ? (
            <><Check size={12} className="text-green-500" /><span className="text-green-500">복사됨</span></>
          ) : (
            <><Copy size={12} /><span>복사</span></>
          )}
        </button>
      </div>
      <SyntaxHighlighter
        style={codeStyle}
        language={language}
        PreTag="div"
        customStyle={{ margin: 0, borderTopLeftRadius: 0, borderTopRightRadius: 0 }}
      >
        {code}
      </SyntaxHighlighter>
    </div>
  );
}

const TOOL_LABELS: Record<string, { label: string; icon: string }> = {
  // MCP firehub tools
  list_categories: { label: '카테고리 목록 조회', icon: '📂' },
  create_category: { label: '카테고리 생성', icon: '📂' },
  update_category: { label: '카테고리 수정', icon: '📂' },
  list_datasets: { label: '데이터셋 목록 조회', icon: '🗃️' },
  get_dataset: { label: '데이터셋 상세 조회', icon: '🔍' },
  query_dataset_data: { label: '데이터 조회', icon: '🔍' },
  search_dataset_rows: { label: '데이터 행 검색', icon: '🔎' },
  get_dataset_columns: { label: '컬럼 정보 조회', icon: '🔍' },
  create_dataset: { label: '데이터셋 생성', icon: '➕' },
  update_dataset: { label: '데이터셋 수정', icon: '✏️' },
  execute_sql_query: { label: 'SQL 쿼리 실행', icon: '💾' },
  add_row: { label: '데이터 추가', icon: '➕' },
  add_rows: { label: '데이터 일괄 추가', icon: '➕' },
  update_row: { label: '데이터 수정', icon: '✏️' },
  delete_rows: { label: '데이터 삭제', icon: '🗑️' },
  truncate_dataset: { label: '전체 데이터 삭제', icon: '🗑️' },
  get_row_count: { label: '행 수 조회', icon: '🔢' },
  replace_dataset_data: { label: '전체 데이터 교체', icon: '🔄' },
  list_pipelines: { label: '파이프라인 목록 조회', icon: '⚙️' },
  get_pipeline: { label: '파이프라인 상세 조회', icon: '⚙️' },
  create_pipeline: { label: '파이프라인 생성', icon: '⚙️' },
  update_pipeline: { label: '파이프라인 수정', icon: '⚙️' },
  delete_pipeline: { label: '파이프라인 삭제', icon: '🗑️' },
  preview_api_call: { label: 'API 호출 미리보기', icon: '🔍' },
  execute_pipeline: { label: '파이프라인 실행', icon: '▶️' },
  get_execution_status: { label: '실행 상태 조회', icon: '📊' },
  list_triggers: { label: '트리거 목록 조회', icon: '⏰' },
  create_trigger: { label: '트리거 생성', icon: '⏰' },
  update_trigger: { label: '트리거 수정', icon: '⏰' },
  delete_trigger: { label: '트리거 삭제', icon: '🗑️' },
  list_api_connections: { label: 'API 연결 목록 조회', icon: '🔌' },
  get_api_connection: { label: 'API 연결 상세 조회', icon: '🔌' },
  create_api_connection: { label: 'API 연결 생성', icon: '🔌' },
  update_api_connection: { label: 'API 연결 수정', icon: '🔌' },
  delete_api_connection: { label: 'API 연결 삭제', icon: '🗑️' },
  list_imports: { label: '임포트 이력 조회', icon: '📥' },
  get_dashboard: { label: '대시보드 통계 조회', icon: '📊' },
  // Analytics tools
  show_chart: { label: '차트 표시', icon: '📊' },
  show_dataset: { label: '데이터셋 표시', icon: '📦' },
  show_table: { label: '테이블 표시', icon: '📋' },
  navigate_to: { label: '페이지 이동', icon: '🔗' },
  show_pipeline: { label: '파이프라인 상태', icon: '⚙️' },
  show_dataset_list: { label: '데이터셋 목록', icon: '📦' },
  show_pipeline_list: { label: '파이프라인 목록', icon: '⚙️' },
  show_dashboard_summary: { label: '대시보드 현황', icon: '📈' },
  show_activity: { label: '최근 활동', icon: '🕐' },
  execute_analytics_query: { label: '분석 쿼리 실행', icon: '📊' },
  get_data_schema: { label: '스키마 조회', icon: '🔍' },
  create_saved_query: { label: '쿼리 저장', icon: '💾' },
  list_saved_queries: { label: '저장 쿼리 목록', icon: '📋' },
  run_saved_query: { label: '저장 쿼리 실행', icon: '▶️' },
  create_chart: { label: '차트 생성', icon: '📊' },
  list_charts: { label: '차트 목록', icon: '📊' },
  get_chart_data: { label: '차트 데이터 조회', icon: '📊' },
  create_dashboard: { label: '대시보드 생성', icon: '📋' },
  add_chart_to_dashboard: { label: '대시보드에 차트 추가', icon: '📋' },
  list_dashboards: { label: '대시보드 목록', icon: '📋' },
  // Claude Code CLI tools
  Bash: { label: '명령어 실행', icon: '💻' },
  Read: { label: '파일 읽기', icon: '📄' },
  Write: { label: '파일 쓰기', icon: '📝' },
  Edit: { label: '파일 수정', icon: '✏️' },
  Glob: { label: '파일 검색', icon: '🔍' },
  Grep: { label: '내용 검색', icon: '🔍' },
  Agent: { label: '에이전트 실행', icon: '🤖' },
  WebSearch: { label: '웹 검색', icon: '🌐' },
  WebFetch: { label: '웹 페이지 조회', icon: '🌐' },
  TodoRead: { label: '작업 목록 조회', icon: '📋' },
  TodoWrite: { label: '작업 목록 수정', icon: '📋' },
};

function getToolDisplay(name: string): { label: string; icon: string } {
  const cleanName = name.replace(/^mcp__firehub__/, '');
  return TOOL_LABELS[cleanName] ?? { label: cleanName, icon: '🔧' };
}

function truncate(str: string, max: number): string {
  const s = str.trim();
  return s.length > max ? s.slice(0, max) + '...' : s;
}

function formatToolDetail(
  input: Record<string, unknown>,
  options?: { datasetName?: string },
): string | null {
  const parts: string[] = [];
  // MCP firehub tools — 데이터셋 ID는 사용자가 순번으로 오해할 수 있으므로(#178/#202)
  // 캐시된 데이터셋 이름이 있으면 이름을, 없으면 fallback으로 '#id' 표시.
  if (input.datasetId) {
    parts.push(options?.datasetName ?? `#${input.datasetId}`);
  }
  if (input.sql) parts.push(truncate(String(input.sql), 60));
  if (input.pipelineId) parts.push(`Pipeline #${input.pipelineId}`);
  if (input.rows && Array.isArray(input.rows)) parts.push(`${input.rows.length}건`);
  if (input.rowIds && Array.isArray(input.rowIds)) parts.push(`${input.rowIds.length}건`);
  // Claude Code CLI tools
  if (input.command) parts.push(truncate(String(input.command), 80));
  if (input.file_path) {
    const filePath = String(input.file_path);
    parts.push(truncate(filePath.split('/').pop() || filePath, 80));
  }
  if (input.pattern) parts.push(truncate(String(input.pattern), 60));
  if (input.description) parts.push(truncate(String(input.description), 80));
  if (input.prompt && !input.description) parts.push(truncate(String(input.prompt), 80));
  if (input.query) parts.push(truncate(String(input.query), 60));
  return parts.length > 0 ? parts.join(' · ') : null;
}

function formatToolResult(result: string): string | null {
  try {
    const parsed = JSON.parse(result);
    if (parsed.affectedRows !== undefined) return `${parsed.affectedRows}건 처리`;
    if (parsed.deletedCount !== undefined) return `${parsed.deletedCount}건 삭제`;
    if (parsed.rowCount !== undefined) return `${parsed.rowCount}건`;
    if (parsed.insertedCount !== undefined) return `${parsed.insertedCount}건 추가`;
    if (parsed.totalRows !== undefined) return `총 ${parsed.totalRows}행`;
    if (parsed.rows && Array.isArray(parsed.rows)) return `${parsed.rows.length}건 조회`;
    return null;
  } catch {
    return null;
  }
}

// isStreaming: 현재 SSE 스트리밍 중인 메시지의 tool call인지 여부.
// 스트리밍 완료 후 result가 없는 tool call은 "✓ 완료"로 표시해야 하므로 구분 필요.
function ToolCallDisplay({ toolCall, isStreaming }: { toolCall: AIToolCall; isStreaming?: boolean }) {
  const { label, icon } = getToolDisplay(toolCall.name);
  // 데이터셋 ID가 입력에 있으면 데이터셋 이름을 조회해 표기 (#202).
  // useDataset은 enabled:!!id 로 ID 없으면 호출하지 않음 → 0 전달로 비활성화.
  const rawDatasetId = toolCall.input.datasetId;
  const datasetId =
    typeof rawDatasetId === 'number'
      ? rawDatasetId
      : typeof rawDatasetId === 'string'
        ? Number.parseInt(rawDatasetId, 10) || 0
        : 0;
  const { data: dataset } = useDataset(datasetId);
  const detail = formatToolDetail(toolCall.input, { datasetName: dataset?.name });
  const hasResult = toolCall.result !== undefined;
  // S3 §5-4: 정책 차단은 실패가 아니라 세 번째 상태 — 경고색·방패 아이콘·사유 한 줄, 재시도 없음.
  // 표식 JSON 이 "완료" 요약으로 읽히지 않도록 차단 여부를 결과 요약보다 먼저 판정한다.
  const blocked = hasResult ? parsePolicyBlocked(toolCall.result) : null;
  const resultSummary = hasResult && toolCall.result && !blocked ? formatToolResult(toolCall.result) : null;
  // isError가 true이면 MCP 도구 호출 실패 — 성공처럼 표시하지 않고 실패 상태로 구분(차단은 제외)
  const isFailed = toolCall.isError === true && !blocked;

  return (
    <div
      data-testid="tool-call"
      // 차단 행만 경고 톤 카드로 칠해 여러 도구 행 사이에서 눈에 띄게 하고, 같은 경고색인 "실행 중..."과도 구분한다
      className={cn(
        'my-1 rounded border px-2 py-1 text-xs',
        blocked ? 'border-warning bg-warning-subtle' : 'border-border bg-background/50',
      )}
    >
      {/* 아이콘 칸과 본문 칸을 나눈다 — 차단 사유 줄이 본문 칸 안에 들어가 패딩 없이 라벨 시작선에 맞는다(이모지 폭 무관) */}
      <div className="flex items-start gap-1.5">
        <span className="shrink-0">{icon}</span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="font-medium">{label}</span>
            {detail && <span className="text-muted-foreground truncate">{detail}</span>}
            {(hasResult || !isStreaming) &&
              (blocked ? (
                <span className="ml-auto flex shrink-0 items-center gap-1 text-warning">
                  <ShieldAlert className="h-3 w-3 shrink-0" aria-hidden="true" />
                  {'차단됨'}
                </span>
              ) : isFailed ? (
                <span className="ml-auto shrink-0 text-destructive">{'✗ 실패'}</span>
              ) : (
                <span className="ml-auto shrink-0 text-success">{resultSummary ?? '✓ 완료'}</span>
              ))}
            {!hasResult && isStreaming && (
              <span className="ml-auto shrink-0 animate-pulse text-warning">{'실행 중...'}</span>
            )}
          </div>
          {/* 차단 사유(등급 이름 + 정책) — LLM 문장이 아니라 구조화된 표식에서 만든다 */}
          {blocked && <p className="mt-0.5 text-muted-foreground">{policyBlockedLabel(blocked)}</p>}
        </div>
      </div>
    </div>
  );
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function AttachmentPreview({ attachment }: { attachment: AIAttachment }) {
  if (attachment.category === 'IMAGE' && attachment.previewUrl) {
    return (
      <img
        src={attachment.previewUrl}
        alt={attachment.name}
        className="max-h-40 max-w-[200px] rounded object-cover"
      />
    );
  }
  return (
    <div className="flex items-center gap-1.5 rounded-md border border-primary-foreground/20 bg-primary-foreground/10 px-2 py-1.5 text-xs">
      {attachment.category === 'IMAGE' ? (
        <Image className="h-4 w-4 shrink-0" />
      ) : (
        <FileIcon className="h-4 w-4 shrink-0" />
      )}
      <div className="flex flex-col min-w-0">
        <span className="truncate max-w-[150px] font-medium">{attachment.name}</span>
        <span className="opacity-70">{formatFileSize(attachment.fileSize)}</span>
      </div>
    </div>
  );
}

const REMARK_PLUGINS = [remarkGfm];

// 각주 구역의 기본 영어 문구를 한국어로 바꾼다. 같은 각주를 여러 번 가리키면 「1-2」처럼 갈라 적는다(WD-1874).
const REMARK_REHYPE_OPTIONS: React.ComponentProps<typeof ReactMarkdown>['remarkRehypeOptions'] = {
  footnoteLabel: '각주',
  footnoteBackLabel: (referenceIndex, rereferenceIndex) =>
    `본문의 각주 ${referenceIndex + 1}${rereferenceIndex > 1 ? `-${rereferenceIndex}` : ''} 자리로 돌아가기`,
};

/**
 * 마크다운 내 앵커(`a`) 커스텀 렌더러 (#470)
 * - 이 앱은 BrowserRouter SPA이므로 기본 `<a href>` 클릭은 풀 페이지 리로드를 유발해
 *   채팅 세션 상태(스트리밍 상태, 미전송 첨부파일 등)를 초기화시킨다.
 * - `#` 링크(각주·제목)는 주소를 바꾸지 않고 그 답변 안의 자리로 간다(WD-1874).
 * - 내부 경로(상대 경로 또는 같은 origin)는 `useNavigate()`로 클라이언트 사이드 전환하고,
 *   외부 URL은 새 탭에서 열리게 분기해 위젯의 `navigate_to` 도구(클라이언트 사이드 이동)와 경험을 통일한다.
 */
function MarkdownLink({
  href,
  children,
  ...props
}: React.ComponentProps<'a'> & ExtraProps) {
  const openInApp = useAppLinkClick();
  // react-markdown 의 node 는 DOM 에 넘기지 않는다
  const rest = { ...props };
  delete rest.node;

  // rest(id·aria·data·className)를 넘겨야 각주 번호로 되돌아갈 자리가 남는다(WD-1874)
  if (!href) {
    return <a {...rest}>{children}</a>;
  }

  // URL 해석보다 먼저 갈라야 한다 — 해석하면 「지금 주소 + #」 이동이 된다
  if (href.startsWith('#')) {
    const goInAnswer = (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (isModifiedClick(e)) return;
      e.preventDefault();
      goToAnswerAnchor(e.currentTarget, href);
    };
    return (
      <a {...rest} href={href} onClick={goInAnswer}>
        {children}
      </a>
    );
  }

  let isInternal = href.startsWith('/') && !href.startsWith('//');
  let internalPath = href;
  if (!isInternal) {
    try {
      const url = new URL(href, window.location.origin);
      if (url.origin === window.location.origin) {
        isInternal = true;
        internalPath = `${url.pathname}${url.search}${url.hash}`;
      }
    } catch {
      isInternal = false;
    }
  }

  if (isInternal) {
    return (
      <a {...rest} href={internalPath} onClick={openInApp(internalPath)}>
        {children}
      </a>
    );
  }

  return (
    <a {...rest} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

const MARKDOWN_COMPONENTS: React.ComponentProps<typeof ReactMarkdown>['components'] = {
  a: MarkdownLink,
  table({ children }) {
    return (
      <div className="overflow-x-auto my-2">
        <table className="text-xs whitespace-nowrap">{children}</table>
      </div>
    );
  },
  code({ className, children }) {
    const match = /language-(\w+)/.exec(className || '');
    const codeText = String(children ?? '');
    // react-markdown 규칙:
    //   - 인라인 코드(`foo`)는 children에 개행이 없음
    //   - 펜스드 코드블록(```...```)은 children 끝에 개행이 포함됨
    // 언어 지정 여부와 무관하게 펜스드 블록이면 CodeBlock으로 처리하여
    // 복사 버튼/스타일을 제공한다 (#214). 언어 미지정 시 빈 문자열 전달.
    const isFencedBlock = match !== null || codeText.includes('\n');
    if (isFencedBlock) {
      return (
        <CodeBlock
          language={match ? match[1] : ''}
          code={codeText.replace(/\n$/, '')}
        />
      );
    }
    return (
      <code className={className}>
        {children}
      </code>
    );
  },
};

function MarkdownContent({ content, hasNeighbor }: { content: string; hasNeighbor: boolean }) {
  return (
    // wrap-break-word: 답변 속 공백 없는 긴 URL·토큰도 말풍선 폭 안에서 줄바꿈한다(WD-509) — 말풍선은 overflow-hidden 이라 넘치면 잘린다.
    // break-word 는 최소 폭 계산에 영향을 주지 않아 표·코드 블록의 가로 스크롤 동작은 그대로다. 마크다운 본문에만 둬 도구 카드·차트에는 번지지 않는다.
    <div data-ai-answer-block className={cn(
      'prose prose-sm dark:prose-invert max-w-none wrap-break-word prose-p:my-1 prose-headings:my-2 prose-ul:my-1 prose-ol:my-1 prose-li:my-0 prose-pre:my-2 prose-table:my-0',
      hasNeighbor && 'mt-2',
    )}>
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        remarkRehypeOptions={REMARK_REHYPE_OPTIONS}
        components={MARKDOWN_COMPONENTS}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

function RenderToolCall({ tc, isStreaming }: { tc: AIToolCall; isStreaming?: boolean }) {
  const widget = getWidget(tc.name);
  // AI 가 시키는 이동은 <a> 클릭을 거치지 않으므로, 작성 중인 폼을 확인 없이 버리지 않게 가드를 거친다 (WD-1776).
  const guardedNavigate = useGuardedNavigate();
  const { mode, setMode } = useAI();

  const handleNavigate = (path: string, state?: Record<string, unknown>) => {
    // state가 있으면 React Router location.state로 전달 — 위젯이 대상 페이지에 데이터 프리필 가능.
    // 전체 화면은 바로 이동한 때만 side 로 줄인다 — 확인 창이 뜨면 그대로 두고, 「이탈」하면 AppLayout 이 줄인다(WD-1786).
    if (guardedNavigate(path, state) && mode === 'fullscreen') setMode('side');
  };

  if (widget && tc.input) {
    // In native mode, all widgets are placed on canvas — show placeholder in chat
    if (mode === 'native') {
      return <CanvasPlaceholderCard label={widget.label} icon={widget.icon} />;
    }
    const WidgetComponent = widget.component;
    return (
      <Suspense fallback={<WidgetSkeleton label={widget.label} />}>
        <WidgetErrorBoundary>
          <WidgetComponent
            input={tc.input}
            onNavigate={handleNavigate}
            displayMode={mode}
          />
        </WidgetErrorBoundary>
      </Suspense>
    );
  }
  return <ToolCallDisplay toolCall={tc} isStreaming={isStreaming} />;
}

function AssistantContent({ message, isStreaming }: { message: Partial<AIMessage>; isStreaming?: boolean }) {
  const hasContent = !!message.content;
  const hasToolCalls = !!(message.toolCalls && message.toolCalls.length > 0);
  const hasBlocks = !!(message.contentBlocks && message.contentBlocks.length > 0);

  // contentBlocks가 있으면 도착 순서대로 렌더링 (각 text 블록은 자기 구간만 표시)
  if (hasBlocks) {
    return (
      <>
        {message.contentBlocks!.map((block, idx) => {
          if (block.type === 'text' && hasContent) {
            // textStart ~ 다음 text 블록의 textStart까지 슬라이스
            const start = block.textStart ?? 0;
            const nextTextBlock = message.contentBlocks!.slice(idx + 1).find(b => b.type === 'text');
            const end = (nextTextBlock?.type === 'text' ? nextTextBlock.textStart : undefined) ?? message.content!.length;
            const blockContent = message.content!.slice(start, end);
            if (!blockContent) return null;
            return <MarkdownContent key={`block-${idx}`} content={blockContent} hasNeighbor={idx > 0} />;
          }
          if (block.type === 'tool_use' && message.toolCalls) {
            const tc = message.toolCalls[block.toolCallIndex];
            if (!tc) return null;
            return (
              <div key={`block-${idx}`} className={cn(idx > 0 && 'mt-1')}>
                <RenderToolCall tc={tc} isStreaming={isStreaming} />
              </div>
            );
          }
          return null;
        })}
      </>
    );
  }

  // contentBlocks가 없으면 (히스토리 로드 등) 기존 순서: tools → text
  return (
    <>
      {hasToolCalls && (
        <div className="space-y-0.5">
          {message.toolCalls!.map((tc, i) => (<RenderToolCall key={`tool-${i}`} tc={tc} isStreaming={isStreaming} />))}
        </div>
      )}
      {hasContent && (
        <MarkdownContent content={message.content!} hasNeighbor={hasToolCalls} />
      )}
    </>
  );
}

interface MessageBubbleProps {
  message: Partial<AIMessage>;
  isStreaming?: boolean;
}

/**
 * 어시스턴트 메시지 액션 바
 * - 메시지 본문 아래에 hover 시 노출되는 액션 영역
 * - 복사: message.content(마크다운 원문)을 클립보드로 복사하고 toast 피드백 제공
 * - 스트리밍 중이거나 본문이 비어있으면 노출하지 않는다 (불필요한 빈 복사 방지)
 */
function AssistantMessageActions({ content }: { content: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(content).then(() => {
      setCopied(true);
      toast.success('복사되었습니다.');
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {
      toast.error('복사에 실패했습니다.');
    });
  }, [content]);

  return (
    <div
      className="mt-1 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
      data-testid="assistant-message-actions"
    >
      <button
        type="button"
        onClick={handleCopy}
        className="flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted-foreground/10 hover:text-foreground"
        aria-label="메시지 복사"
      >
        {copied ? (
          <><Check size={12} className="text-green-500" /><span className="text-green-500">복사됨</span></>
        ) : (
          <><Copy size={12} /><span>복사</span></>
        )}
      </button>
    </div>
  );
}

export function MessageBubble({ message, isStreaming }: MessageBubbleProps) {
  const isUser = message.role === 'user';
  const isSystem = message.role === 'system';
  const hasToolCalls = !!(message.toolCalls && message.toolCalls.length > 0);

  if (isSystem) {
    return (
      <div className="flex items-center gap-2 py-2">
        <div className="h-px flex-1 bg-border" />
        <span className="shrink-0 text-xs text-muted-foreground">{message.content}</span>
        <div className="h-px flex-1 bg-border" />
      </div>
    );
  }

  // 어시스턴트 메시지는 hover 시 액션 바를 노출하기 위해 group 클래스를 부여한다.
  // 스트리밍 중이거나 본문이 없으면 액션 바를 숨겨 빈 텍스트 복사를 방지한다.
  const showAssistantActions = !isUser && !isStreaming && !!message.content;

  return (
    <div className={cn('group flex w-full', isUser ? 'justify-end' : 'justify-start')}>
      {/* data-ai-answer: # 링크의 대상을 이 답변 안에서만 찾는다(WD-1874) */}
      <div data-ai-answer={isUser ? undefined : true} className={cn(
        'rounded-lg px-3 py-2 text-sm',
        isUser ? 'max-w-[85%] bg-primary text-primary-foreground' : cn('max-w-[85%] min-w-0 bg-muted overflow-hidden', hasToolCalls && 'w-full')
      )}>
        {isUser ? (
          <>
            {message.attachments && message.attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {message.attachments.map(att => (
                  <AttachmentPreview key={att.id} attachment={att} />
                ))}
              </div>
            )}
            {/* 공백 없는 긴 URL·토큰은 줄바꿈 지점이 없어 말풍선 밖으로 넘친다(WD-509).
                anywhere 는 최소 폭까지 줄여 내용 폭만큼 늘던 말풍선이 max-w 안에 머물고,
                줄에 들어가지 않을 때만 끊으므로 일반 문장 줄바꿈은 그대로다. */}
            {message.content && <p className="whitespace-pre-wrap wrap-anywhere">{message.content}</p>}
          </>
        ) : (
          <AssistantContent message={message} isStreaming={isStreaming} />
        )}
        {showAssistantActions && (
          <AssistantMessageActions content={message.content!} />
        )}
        {message.timestamp && (
          <p className="mt-1 text-xs opacity-70">
            {parseUtcDate(message.timestamp).toLocaleTimeString('ko-KR', {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </p>
        )}
      </div>
    </div>
  );
}

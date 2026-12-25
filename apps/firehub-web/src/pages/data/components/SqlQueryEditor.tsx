import axios from 'axios';
import { AlertCircle, AlertTriangle, BarChart3,CheckCircle2, ExternalLink, Loader2, Play } from 'lucide-react';
import { lazy,Suspense, useCallback, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { PendingButton } from '../../../components/PendingButton';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { InlineBanner } from '../../../components/ui/inline-banner';
import { useExecuteQuery } from '../../../hooks/queries/useDatasets';
import { ignoreEnterRepeat } from '../../../lib/ignoreEnterRepeat';
import { RUN_SHORTCUT_LABEL } from '../../../lib/sql-run-shortcut-label';
import type { ErrorResponse } from '../../../types/auth';
import type { DatasetColumnResponse, SqlQueryResponse } from '../../../types/dataset';
import { SqlQueryHistory } from './SqlQueryHistory';

// Lazy-loaded CodeMirror wrapper for code splitting
const CodeMirrorEditor = lazy(() =>
  import('./CodeMirrorEditor').then((m) => ({ default: m.CodeMirrorEditor }))
);

interface SqlQueryEditorProps {
  datasetId: number;
  columns: DatasetColumnResponse[];
}

export function SqlQueryEditor({ datasetId, columns }: SqlQueryEditorProps) {
  const navigate = useNavigate();
  const [sql, setSql] = useState('');
  // 결과에 그 결과를 낸 SQL 을 함께 둔다 — 실행 뒤 편집기를 고쳐도 아래 두 링크가 화면의 결과와 같은 SQL 을 넘기게 한다(WD-2008)
  const [result, setResult] = useState<(SqlQueryResponse & { sql: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  const executeQuery = useExecuteQuery(datasetId);

  // 실행 중 표시. 단축키 재입력·키 반복으로 같은 SQL 이 또 나가지 않게 막는다 — 버튼 잠금은 단축키를 막지 않아 DML 이 두 번 적용될 수
  // 있다(WD-87). isPending 은 다시 그려져야 바뀌어 빠른 연타를 놓치므로 렌더와 무관한 ref 로 판정한다.
  const runningRef = useRef(false);

  const handleExecute = useCallback(async () => {
    if (runningRef.current) return;
    const trimmed = sql.trim();
    if (!trimmed) {
      toast.error('SQL 쿼리를 입력하세요.');
      return;
    }
    setError(null);
    setResult(null);
    runningRef.current = true;
    try {
      const data = await executeQuery.mutateAsync({ sql: trimmed });
      setResult({ ...data, sql: trimmed });
      if (data.error) {
        setError(data.error);
      }
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.data) {
        const errData = err.response.data as ErrorResponse;
        setError(errData.message || '쿼리 실행에 실패했습니다.');
      } else {
        setError('쿼리 실행에 실패했습니다.');
      }
    } finally {
      runningRef.current = false;
    }
  }, [sql, executeQuery]);

  const handleLoadFromHistory = useCallback((historySql: string) => {
    setSql(historySql);
    setHistoryOpen(false);
  }, []);

  const columnNames = columns.map((c) => c.columnName);

  // (WD-2036) 편집기 SQL 이 화면 결과를 낸 SQL 과 다르면 결과·두 링크는 이전 실행의 것이다 — 렌더 때 견줘 배너를 띄운다.
  // 실행 때 trim 해 보관하므로 편집기 값도 trim 해 견줘야 앞뒤 공백만으로 뜨지 않는다.
  // 줄바꿈은 따로 맞추지 않는다 — 이력의 CRLF SQL 도 편집기가 곧바로 LF 로 바꿔 돌려주므로 실행하는 값부터 LF 다.
  const resultStale = result != null && result.sql !== sql.trim();

  return (
    <Card className="p-4 space-y-3">
      {/* Toolbar */}
      <div className="flex items-center gap-2">
        <SqlQueryHistory
          datasetId={datasetId}
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          onSelect={handleLoadFromHistory}
        />
        <div className="flex-1" />
        {/* 단축키 안내는 플랫폼별(Cmd/Ctrl) — 분석 쿼리 편집기와 같은 문구(WD-87) */}
        <span className="text-xs text-muted-foreground">{RUN_SHORTCUT_LABEL}</span>
        {/* (WD-2008) 실행 중 잠금은 pending(aria-disabled) — disabled 는 누른 버튼의 초점을 body 로 떨어뜨린다.
            초점이 남으므로 누르고 있던 Enter 의 반복이 같은 SQL(특히 DML)을 또 실행하지 않게 버린다. */}
        <PendingButton
          size="sm"
          onClick={handleExecute}
          onKeyDown={ignoreEnterRepeat}
          pending={executeQuery.isPending}
          disabled={!sql.trim()}
        >
          {executeQuery.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Play className="h-4 w-4" />
          )}
          실행
        </PendingButton>
      </div>

      {/* Editor */}
      <Suspense
        fallback={
          <div className="flex items-center justify-center h-[150px] border rounded-md bg-muted">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        }
      >
        <CodeMirrorEditor
          value={sql}
          onChange={setSql}
          onExecute={handleExecute}
          columnNames={columnNames}
        />
      </Suspense>

      {/* Result panel */}
      {executeQuery.isPending && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          쿼리 실행 중...
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 p-3 rounded-md bg-destructive/10 text-destructive text-sm">
          <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
          <pre className="whitespace-pre-wrap break-all font-mono text-xs">{error}</pre>
        </div>
      )}

      {result && !error && (
        <>
          {/* (WD-2036) 분석 쿼리 편집기(WD-1535)와 같은 모양. 두 링크는 실행한 SQL 을 넘기므로(WD-2008) 그것도 알린다 */}
          {resultStale && (
            <InlineBanner variant="warning" icon={<AlertTriangle />}>
              {/* 다시 실행하라는 말은 조회이고 실행할 SQL 이 있을 때만 한다 — DML 은 이미 반영돼 다시 실행하면 두 번 적용될 수 있다 */}
              {result.queryType === 'SELECT' && sql.trim()
                ? '이전 실행 결과 — SQL 이 바뀌어 다시 실행하세요.'
                : '이전 실행 결과 — SQL 이 바뀌었습니다.'}{' '}
              아래 버튼은 고친 SQL 이 아니라 실행한 SQL 을 엽니다.
            </InlineBanner>
          )}
          {result.queryType === 'SELECT' ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Badge variant="secondary" className="text-xs">{result.queryType}</Badge>
                <span>{result.rows.length}행 반환</span>
                <span>({result.executionTimeMs}ms)</span>
              </div>
              {result.rows.length > 0 ? (
                /* scroll-pt-10: sticky thead 뒤로 행이 숨지 않도록 */
                <div className="rounded-md border overflow-x-auto max-h-[300px] overflow-y-auto overscroll-contain scroll-pt-10">
                  <table className="w-full text-sm" style={{ borderCollapse: 'collapse' }}>
                    <thead className="bg-muted sticky top-0">
                      <tr>
                        {result.columns.map((col) => (
                          <th
                            key={col}
                            className="text-left px-3 py-2 font-medium text-xs whitespace-nowrap border-b"
                          >
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.map((row, i) => (
                        <tr key={i} className="hover:bg-muted/30">
                          {result.columns.map((col) => (
                            <td
                              key={col}
                              className="px-3 py-1.5 text-xs whitespace-nowrap border-b max-w-[300px] truncate"
                              title={row[col] != null ? String(row[col]) : undefined}
                            >
                              {row[col] == null ? (
                                <span className="text-muted-foreground italic">NULL</span>
                              ) : (
                                String(row[col])
                              )}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">결과가 없습니다.</p>
              )}
            </div>
          ) : (
            <InlineBanner variant="success" icon={<CheckCircle2 />}>
              {result.affectedRows}행이 영향 받았습니다.
              <span className="text-muted-foreground ml-2">({result.executionTimeMs}ms)</span>
            </InlineBanner>
          )}

          <div className="flex gap-2 mt-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                navigate(
                  `/analytics/queries/new?datasetId=${datasetId}&sql=${encodeURIComponent(result.sql)}`
                )
              }
            >
              <ExternalLink size={14} className="" />
              분석 쿼리로 열기
            </Button>
            {result.queryType === 'SELECT' && result.rows.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  navigate(
                    `/analytics/charts/new?queryId=adhoc&sql=${encodeURIComponent(result.sql)}&datasetId=${datasetId}`
                  )
                }
              >
                <BarChart3 size={14} className="" />
                차트로 만들기
              </Button>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

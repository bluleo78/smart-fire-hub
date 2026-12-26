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
import { describeQueryResult } from '../../analytics/query-result-summary';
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
  // 마지막 실행 — 결과·오류에 그것을 낸 SQL 을 함께 둔다. 실행 뒤 편집기를 고쳐도 아래 두 링크가 화면의 결과와 같은 SQL 을 넘기고(WD-2008),
  // 이전 실행의 결과·오류임을 알릴 수 있게 한다(WD-2036). response 가 null 이면 응답을 받지 못했거나 거절된 요청 실패다.
  const [execution, setExecution] = useState<{ sql: string; response: SqlQueryResponse | null; error: string | null } | null>(null);
  const result = execution?.response ?? null;
  const error = execution?.error ?? null;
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
    setExecution(null);
    runningRef.current = true;
    try {
      const data = await executeQuery.mutateAsync({ sql: trimmed });
      setExecution({ sql: trimmed, response: data, error: data.error });
    } catch (err) {
      const serverMessage =
        axios.isAxiosError(err) && err.response?.data ? (err.response.data as ErrorResponse).message : undefined;
      setExecution({ sql: trimmed, response: null, error: serverMessage || '쿼리 실행에 실패했습니다.' });
    } finally {
      runningRef.current = false;
    }
  }, [sql, executeQuery]);

  const handleLoadFromHistory = useCallback((historySql: string) => {
    setSql(historySql);
    setHistoryOpen(false);
  }, []);

  const columnNames = columns.map((c) => c.columnName);

  // (WD-2036) 편집기 SQL 이 화면의 결과·오류를 낸 SQL 과 다르면 그것은 이전 실행의 것이다 — 렌더 때 견줘 배너를 띄운다.
  // 실행 때 trim 해 보관하므로 편집기 값도 trim 해 견줘야 앞뒤 공백만으로 뜨지 않는다.
  // 줄바꿈은 따로 맞추지 않는다 — 이력의 CRLF SQL 도 편집기가 곧바로 LF 로 바꿔 돌려주므로 실행하는 값부터 LF 다.
  const executedSql = execution?.sql ?? '';
  const executionStale = execution != null && executedSql !== sql.trim();
  // 다시 실행하라는 말은 실행할 SQL 이 있고, 앞 실행이 데이터를 바꾸지 않은 것이 확실할 때만 한다 — 이미 반영된 DML 을 다시 실행하면
  // 두 번 적용될 수 있다. 서버가 응답에 오류를 담아 주면 변경은 되돌려졌다. 요청 실패는 거절(4xx)·연결 끊김을 가리지 않고 권하지 않는다 —
  // 반영됐는지 알 수 없는 경우가 섞여 있다.
  const rerunSafe = sql.trim() !== '' && (error ? result != null : result?.queryType === 'SELECT');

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

      {/* (WD-2038) 실행 결과 요약 낭독 — live region 은 처음부터 DOM 에 있어야 변경이 읽히므로 늘 그린다.
          실행을 시작할 때 비워지므로 문장이 앞과 같아도 새 노드라 다시 읽힌다. 오류는 아래 alert 가 맡아 비운다. 마지막 자식이면 Card 의 space-y-3 가 앞 요소에 여백을 더해 화면이 바뀌므로 여기에 둔다. */}
      <div role="status" className="sr-only">
        {result && !error && <span>{describeQueryResult(result)}</span>}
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

      {/* (WD-2036) 분석 쿼리 편집기(WD-1535)와 같은 모양. 결과에는 두 링크가 실행한 SQL 을 넘긴다는 것도 알린다(WD-2008) — 오류에는 링크가 없다 */}
      {executionStale && (
        <InlineBanner variant="warning" icon={<AlertTriangle />}>
          {rerunSafe ? '이전 실행 결과 — SQL 이 바뀌어 다시 실행하세요.' : '이전 실행 결과 — SQL 이 바뀌었습니다.'}
          {!error && ' 아래 버튼은 고친 SQL 이 아니라 실행한 SQL 을 엽니다.'}
        </InlineBanner>
      )}

      {/* (WD-2038) 실행 오류는 스크린 리더가 바로 읽도록 alert. 실행 시작의 setExecution(null) 이 상자를 떼므로
          같은 문구가 다시 와도 새 노드라 다시 낭독된다 — key 는 필요 없다. */}
      {error && (
        <div role="alert" className="flex items-start gap-2 p-3 rounded-md bg-destructive/10 text-destructive text-sm">
          <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" />
          <pre className="whitespace-pre-wrap break-all font-mono text-xs">{error}</pre>
        </div>
      )}

      {result && !error && (
        <>
          {result.queryType === 'SELECT' ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Badge variant="secondary" className="text-xs">{result.queryType}</Badge>
                {/* (WD-2039) 서버 행 상한에서 잘렸으면 전체가 아님을 알린다 — 분석 쿼리 편집기의 결과 배지와 같은 표현 */}
                <span>
                  {result.rows.length}행 반환{result.truncated && ` (상위 ${result.rows.length}행)`}
                </span>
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
            /* (WD-2038) 위 요약이 낭독하므로 배너의 status 는 뗀다 — 두 번 읽지 않게 */
            <InlineBanner variant="success" icon={<CheckCircle2 />} role={undefined} aria-live={undefined}>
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
                  `/analytics/queries/new?datasetId=${datasetId}&sql=${encodeURIComponent(executedSql)}`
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
                    `/analytics/charts/new?queryId=adhoc&sql=${encodeURIComponent(executedSql)}&datasetId=${datasetId}`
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

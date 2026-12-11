import { History, Loader2 } from 'lucide-react';

import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../../components/ui/popover';
import { useQueryHistory } from '../../../hooks/queries/useDatasets';
import { formatDate } from '../../../lib/formatters';

interface SqlQueryHistoryProps {
  datasetId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (sql: string) => void;
}

const queryTypeBadgeVariant = (queryType: string) => {
  switch (queryType) {
    case 'SELECT':
      return 'secondary';
    case 'INSERT':
      return 'default';
    case 'UPDATE':
      return 'outline';
    case 'DELETE':
      return 'destructive';
    default:
      return 'secondary';
  }
};

export function SqlQueryHistory({ datasetId, open, onOpenChange, onSelect }: SqlQueryHistoryProps) {
  const { data: historyData, isLoading } = useQueryHistory(datasetId, 0, 20);

  const items = historyData?.content ?? [];

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          <History className="h-4 w-4" />
          이력
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-96 p-0" align="start">
        <div className="p-3 border-b">
          <p className="text-sm font-medium">쿼리 이력</p>
        </div>
        <div className="max-h-[300px] overflow-y-auto">
          {isLoading ? (
            <div className="flex items-center justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : items.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">이력이 없습니다.</p>
          ) : (
            <div className="divide-y">
              {items.map((item) => (
                <button
                  key={item.id}
                  className="w-full text-left px-3 py-2 hover:bg-muted/50 transition-colors disabled:hover:bg-transparent disabled:cursor-not-allowed"
                  // WD-1409: 서버가 SQL 을 가린 행(참조 데이터를 열람할 수 없거나 판정할 수 없는 쿼리)은 선택할 수 없다
                  disabled={item.sqlHidden}
                  onClick={() => {
                    if (item.sql) onSelect(item.sql);
                  }}
                >
                  <div className="flex items-center gap-2 mb-1">
                    <Badge variant={queryTypeBadgeVariant(item.queryType) as 'default' | 'secondary' | 'destructive' | 'outline'} className="text-xs px-1.5 py-0">
                      {item.queryType}
                    </Badge>
                    {/* 가린 행은 처리 행 수·소요 시간을 그리지 않는다 — 서버도 0 으로 지워 보낸다(WD-1409) */}
                    {item.success && !item.sqlHidden && (
                      <span className="text-xs text-muted-foreground">
                        {item.affectedRows}행 | {item.executionTimeMs}ms
                      </span>
                    )}
                    {!item.success && <span className="text-xs text-destructive">실패</span>}
                    <span className="text-xs text-muted-foreground ml-auto">
                      {formatDate(item.executedAt)}
                    </span>
                  </div>
                  {item.sqlHidden ? (
                    // 가린 행은 SQL·오류문 대신 안내만 보인다 (실패 표시는 위에서 그대로 유지). 가리는 까닭이 권한만이 아니어서
                    // (파싱 불가·데이터셋 삭제·판정 조회 실패도 가림) 까닭을 단정하지 않는 문구를 쓴다(리뷰 후속)
                    <p className="text-xs text-muted-foreground italic">
                      표시할 수 없는 쿼리입니다
                    </p>
                  ) : (
                    <p className="text-xs font-mono text-muted-foreground truncate">
                      {item.sql}
                    </p>
                  )}
                  {!item.sqlHidden && item.error && (
                    <p className="text-xs text-destructive truncate mt-0.5">{item.error}</p>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

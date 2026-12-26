import { useQueryClient } from '@tanstack/react-query';
import { BarChart2, FileCode } from 'lucide-react';

import { Button } from '../../../components/ui/button';
import { schemaInfoQueryOptions } from '../../../hooks/queries/useAnalytics';
import { useDataStoreCapabilities } from '../../../hooks/queries/useDataStoreCapabilities';
import { useStillHere } from '../../../hooks/useStillHere';
import type { DatasetDetailResponse } from '../../../types/dataset';
import { previewQuery } from '../../analytics/components/schema-explorer-utils';

interface AnalysisShortcutsProps {
  dataset: DatasetDetailResponse;
  /** 페이지의 requestNavigate — 직접 navigate 는 편집 중 떠나기 가드를 우회한다 (WD-1174) */
  onNavigate: (to: string) => void;
}

/**
 * 「쿼리 작성」·「차트 만들기」 바로가기 — 쿼리/차트 에디터로 이동하면서 ?datasetId=, ?sql= 파라미터로
 * 현재 데이터셋을 prefill 해, 사용자가 메뉴 → 새 차트 → 데이터 소스 검색을 거치지 않게 한다 (#98).
 * 페이지가 key 로 데이터셋마다 새로 만들면 앞 데이터셋에서 누른 바로가기의 늦은 응답이 지금 화면을 옮기지 않는다 (WD-1893)
 */
export function AnalysisShortcuts({ dataset, onNavigate }: AnalysisShortcutsProps) {
  const queryClient = useQueryClient();
  const captureHere = useStillHere();
  // 상세 화면이 이미 받아 둔 저장소 종류(같은 캐시 키) — 스키마 조회가 실패했을 때 방언을 정하는 데 쓴다
  const { data: capabilities } = useDataStoreCapabilities();

  /**
   * 쿼리/차트 바로가기에 넣을 미리보기 SQL.
   * 방언(PG/MySQL/Tibero)은 스키마 응답에 있으므로 클릭 시점에 조회한다 — useSchemaInfo 와 같은 캐시 키라
   * 쿼리 화면을 한 번이라도 열었다면 재요청 없이 쓰고, 이 페이지에는 상시 fetch 를 추가하지 않는다.
   * 조회 실패 시에는 저장소 종류로 방언을 정해 바로가기 자체는 막지 않는다 — MySQL 에 큰따옴표를 쓰면 문자열로 읽혀 실행이 거부된다.
   * 저장소 종류도 모르면 PG 로 본다. Tibero 는 스키마 이름이 없어 이때의 SQL 을 사용자가 고쳐야 한다.
   */
  const buildPreviewSql = async (tableName: string) => {
    try {
      const info = await queryClient.fetchQuery(schemaInfoQueryOptions);
      return previewQuery(tableName, info);
    } catch {
      return previewQuery(tableName, { dialect: capabilities?.backend });
    }
  };

  /** 미리보기 SQL 을 만든 뒤 toPath 가 돌려준 주소로 옮긴다 — 누른 화면을 아직 보고 있을 때만 */
  const openWithPreview = async (toPath: (encodedSql: string) => string) => {
    const stillHere = captureHere();
    const sql = await buildPreviewSql(dataset.tableName);
    if (stillHere()) onNavigate(toPath(encodeURIComponent(sql)));
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="gap-1 text-xs"
        onClick={() => openWithPreview((sql) => `/analytics/queries/new?datasetId=${dataset.id}&sql=${sql}`)}
      >
        <FileCode className="h-3 w-3" />
        쿼리 작성
      </Button>
      <Button
        variant="outline"
        size="sm"
        className="gap-1 text-xs"
        onClick={() =>
          openWithPreview((sql) => `/analytics/charts/new?queryId=adhoc&sql=${sql}&datasetId=${dataset.id}`)
        }
      >
        <BarChart2 className="h-3 w-3" />
        차트 만들기
      </Button>
    </>
  );
}

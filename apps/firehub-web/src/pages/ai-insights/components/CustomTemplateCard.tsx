import { memo } from 'react';
import { Link } from 'react-router-dom';

import type { ReportTemplateSummary } from '@/api/proactive';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { formatDateTimeMinute } from '@/lib/formatters';
import { rowClickProps } from '@/lib/row-click';

interface CustomTemplateCardProps {
  template: ReportTemplateSummary;
  /** 카드를 열 때 부른다 — 부모에서 useCallback 으로 안정화해 넘겨야 memo 가 효과를 낸다 */
  onOpen: (id: number) => void;
}

/**
 * 커스텀 리포트 양식 카드 한 장(WD-1402).
 * 검색어를 칠 때마다 부모가 다시 그려져도 카드(최대 수백 장)가 통째로 재렌더되지 않도록 memo 로 분리했다 —
 * template 과 onOpen 참조가 그대로면 건너뛴다.
 */
export const CustomTemplateCard = memo(function CustomTemplateCard({ template: t, onOpen }: CustomTemplateCardProps) {
  return (
    <Card
      className="card-hover cursor-pointer flex flex-col"
      // 행 클릭은 글자 선택·Shift 는 무시, Ctrl/Cmd/가운데는 새 탭 — 판정은 row-click.ts(WD-1290·WD-1291)
      // 같은 탭 이동은 부모가 넘긴 onOpen 으로 해 memo 카드의 props 를 그대로 둔다
      {...rowClickProps(`/ai-insights/templates/${t.id}`, () => onOpen(t.id))}
    >
      <CardHeader className="pb-2 flex-shrink-0">
        <div className="flex items-start justify-between gap-2">
          {/* 띄어쓰기 없는 긴 이름(최대 200자)이 카드 밖으로 넘쳐 옆 카드와 겹치지 않게 칸을 줄이고(min-w-0) 줄바꿈한다(WD-1991) */}
          <CardTitle className="min-w-0 text-sm font-medium">
            {/* 히트 영역 32×32(WD-891): 링크 세로를 최소 32px 로 유지하고,
              이름이 짧아도 가로가 32px 미만이 되지 않도록 min-w-8 로 최소 너비를 함께 둔다.
              클릭은 카드 onClick 과 겹쳐 두 번 이동하지 않게 번지지 않게 막는다(WD-335). */}
            <Link
              to={`/ai-insights/templates/${t.id}`}
              className="inline-flex min-h-8 min-w-8 items-center py-1.5 wrap-anywhere rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
  );
});

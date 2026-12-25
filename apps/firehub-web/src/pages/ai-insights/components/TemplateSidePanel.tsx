import { useMemo, useState } from 'react';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTabFocusGuard } from '@/hooks/useTabFocusGuard';
import { parseTemplateSections, SECTION_TYPES } from '@/lib/template-section-types';

import { SectionPreview } from './SectionPreview';

interface TemplateSidePanelProps {
  jsonValue: string;
}

function GuideTab() {
  const [expandedType, setExpandedType] = useState<string | null>(null);

  return (
    <div className="space-y-2">
      {/* WD-755: 항목 면은 card — 흐린 muted 면 대신 외곽선이 항목을 가르고, 안쪽 예시 코드(bg-muted)와 hover 가 그 위에서 구분된다.
          hover 는 단색 — design-tokens §1-7 */}
      {SECTION_TYPES.map((st) => (
        <div
          key={st.type}
          className="p-3 bg-card rounded-md border border-border cursor-pointer hover:bg-muted transition-colors"
          onClick={() => setExpandedType(expandedType === st.type ? null : st.type)}
        >
          <div className="flex items-center justify-between">
            <div className="inline-flex items-center gap-1 font-medium text-sm">
              <st.icon aria-hidden="true" className="size-3.5" /> {st.label}
            </div>
          </div>
          <p className="text-xs text-muted-foreground mt-1">{st.description}</p>
          {expandedType === st.type && (
            <pre className="mt-2 p-2 bg-muted rounded text-xs font-mono overflow-x-auto">
              {JSON.stringify(st.snippet, null, 2)}
            </pre>
          )}
        </div>
      ))}
    </div>
  );
}

export function TemplateSidePanel({ jsonValue }: TemplateSidePanelProps) {
  const sections = useMemo(() => parseTemplateSections(jsonValue), [jsonValue]);
  // 토스트가 되돌린 초점이 탭을 고르지 않게 한다 — 지금 탭을 알아야 해서 상태로 든다 (WD-1902)
  const [tab, setTab] = useState('guide');
  const guardTab = useTabFocusGuard(() => tab);

  return (
    <Tabs value={tab} onValueChange={setTab} className="h-full flex flex-col">
      <TabsList className="w-full grid grid-cols-2 shrink-0">
        <TabsTrigger value="guide" {...guardTab('guide')}>가이드</TabsTrigger>
        <TabsTrigger value="preview" {...guardTab('preview')}>미리보기</TabsTrigger>
      </TabsList>
      <TabsContent value="guide" className="flex-1 overflow-auto mt-4">
        <GuideTab />
      </TabsContent>
      <TabsContent value="preview" className="flex-1 overflow-auto mt-4">
        {sections === null ? (
          <div className="flex flex-col items-center justify-center py-12 text-muted-foreground text-sm">
            <p>JSON 형식이 올바르지 않습니다.</p>
            <p className="text-xs mt-1">에디터에서 수정해주세요.</p>
          </div>
        ) : (
          <SectionPreview sections={sections} emptyHint="왼쪽 에디터에서 섹션을 추가해보세요." />
        )}
      </TabsContent>
    </Tabs>
  );
}

import { useQueryClient } from '@tanstack/react-query';
import { Info, PauseCircle } from 'lucide-react';
import { type SyntheticEvent, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '../../../components/ui/button';
import { InlineBanner } from '../../../components/ui/inline-banner';
import { Input } from '../../../components/ui/input';
import { Tabs, TabsControlsContent, TabsList, TabsTrigger } from '../../../components/ui/tabs';
import { useSearchDocuments } from '../../../hooks/queries/useDocuments';
import {
  availableSearchModes,
  PLATFORM_DB_CAPABILITIES_KEY,
  usePlatformDbFeatures,
} from '../../../hooks/queries/usePlatformDbCapabilities';
import { useImeSafeEnter } from '../../../hooks/useImeSafeEnter';
import { useTabFocusGuard } from '../../../hooks/useTabFocusGuard';
import { clampToMaxLength, MAX_SEARCH_QUERY_LENGTH } from '../../../lib/validations/search-query';
import type { DocumentSearchHit, DocumentSearchMode } from '../../../types/document';

/** 검색 모드 탭 라벨. 표시 순서·노출 여부는 availableSearchModes 가 정한다. */
const MODE_LABELS: Record<DocumentSearchMode, string> = {
  HYBRID: '하이브리드',
  SEMANTIC: '의미',
  KEYWORD: '키워드',
};

interface DocumentSearchPanelProps {
  datasetId: number;
}

/** 데이터셋 범위 의미검색. 전역 검색은 #282로 deferred. */
export function DocumentSearchPanel({ datasetId }: DocumentSearchPanelProps) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<DocumentSearchHit[]>([]);
  // 검색 모드: 기본 하이브리드(HYBRID). 의미(SEMANTIC)=벡터, 키워드(KEYWORD)=트라이그램.
  const [mode, setMode] = useState<DocumentSearchMode>('HYBRID');
  // 실제 검색에 사용된 모드 — 결과 점수 표기에 사용 (토글을 검색 후 바꿔도 결과 표기는 유지).
  const [searchedMode, setSearchedMode] = useState<DocumentSearchMode>('HYBRID');
  // 확장된 청크 ID 집합 — 클릭 시 content를 펼쳐서 전문을 보여주는 accordion 패턴 (#291).
  const [expandedChunks, setExpandedChunks] = useState<Set<number>>(new Set());
  // WD-1143: 조합이 끝났거나(compositionend) 조합 중 포커스를 잃었을 때(compositionend 가 오지 않을 수 있다)
  //   조합 상태를 풀고 상한으로 자른 값을 남긴다.
  //   조합 여부 ref 는 훅(useImeSafeEnter)이 갱신한다 — 여기서는 값 자르기만 한다.
  const finishComposition = (e: SyntheticEvent<HTMLInputElement>) => {
    setQuery(clampToMaxLength(e.currentTarget.value, MAX_SEARCH_QUERY_LENGTH));
  };
  const search = useSearchDocuments();
  const queryClient = useQueryClient();
  // 플랫폼 DB 가 끈 검색 기능(WD-495). 조회 중·실패면 둘 다 켜짐이라 PG 설치본 화면은 그대로다.
  const features = usePlatformDbFeatures();
  // 모드별로 필요한 기능이 켜졌을 때만 보인다(스펙 2) — 매핑 규칙은 availableSearchModes 참고.
  const availableModes = availableSearchModes(features);
  // 고른 모드가 숨겨졌으면 남은 첫 모드를 쓴다 — effect 로 상태를 고치지 않고 렌더마다 계산해,
  // capabilities 응답이 늦게 와도 꺼진 모드로 검색 요청이 나가지 않는다.
  const effectiveMode: DocumentSearchMode = availableModes.includes(mode)
    ? mode
    : (availableModes[0] ?? mode);
  // 토스트가 되돌린 초점이 검색 방식을 바꾸면 고른 것과 다른 방식으로 검색하므로 막는다 (WD-1902)
  const guardTab = useTabFocusGuard(() => effectiveMode);

  /** 청크 accordion 토글 — 이미 열려 있으면 접고, 닫혀 있으면 펼친다. */
  const toggleChunk = (chunkId: number) => {
    setExpandedChunks((prev) => {
      const next = new Set(prev);
      if (next.has(chunkId)) {
        next.delete(chunkId);
      } else {
        next.add(chunkId);
      }
      return next;
    });
  };

  // 벡터 저장소(Qdrant)가 잠깐 내려가 있으면 검색이 늘 빈 결과다(WD-724) — 안내를 띄우고 검색을 막는다.
  const storeDown = !features.vectorStoreAvailable;

  /**
   * 검색 실행. Enter 는 입력칸의 DOM 값(조합 확정 직후엔 상태가 아직 낡았을 수 있다)을, 버튼은 상태 query 를 넘긴다.
   * 검색 버튼 비활성 조건(저장소 중단·요청 중·빈 값)과 같게 막는다.
   */
  const handleSearch = (raw: string) => {
    if (storeDown || search.isPending) return;
    // WD-1143: 조합 중 버튼 클릭 등으로 상한을 넘은 값이 상태에 있을 수 있어 보내기 전에 한 번 더 자른다.
    const q = clampToMaxLength(raw, MAX_SEARCH_QUERY_LENGTH).trim();
    if (!q) return;
    setSearchedMode(effectiveMode);
    search.mutate(
      { query: q, datasetIds: [datasetId], topK: 5, mode: effectiveMode },
      {
        onSuccess: (data) => {
          setHits(data);
          // 저장소가 그새 내려가도 서버는 빈 목록(200)을 준다(WD-724) — 빈 결과면 기능 상태를 다시 물어 「일시 중단」 안내를 띄운다.
          if (data.length === 0) void queryClient.invalidateQueries({ queryKey: PLATFORM_DB_CAPABILITIES_KEY });
        },
        onError: () => toast.error('검색에 실패했습니다. 임베딩 서비스 상태를 확인하세요.'),
      },
    );
  };

  // WD-1159: 한글 조합 확정 Enter 한 번으로 검색 — 브라우저별 Enter 순서 차이는 훅이 흡수한다.
  const imeEnter = useImeSafeEnter(handleSearch);

  // 벡터·트라이그램이 모두 꺼진 설치본(Tibero)은 쓸 수 있는 모드가 없다 — 늘 빈 결과를 내는 검색창 대신 안내만 둔다.
  if (availableModes.length === 0) {
    return (
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">문서 검색</h2>
        <InlineBanner variant="info" icon={<Info />}>
          이 설치본(Tibero)에서는 문서 검색을 쓸 수 없습니다.
        </InlineBanner>
      </section>
    );
  }

  // storeDown 안내는 복구되면 저절로 사라진다(기능 상태를 주기로 다시 묻는다) — 위 Tibero 안내와 다르다.
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">문서 검색</h2>
      {storeDown && (
        <InlineBanner variant="warning" icon={<PauseCircle />}>
          검색 저장소가 일시 중단되어 지금은 문서 검색을 쓸 수 없습니다. 잠시 뒤 다시 시도하세요.
        </InlineBanner>
      )}
      {/* 검색 모드 토글 — 하이브리드(기본)/의미/키워드. 서버는 생략 시 HYBRID.
          검색 입력·결과를 TabsControlsContent 로 감싸 선택 모드 탭이 실제 패널을 가리킨다(WD-514, ui/tabs.tsx).
          검색어·결과 상태는 이 컴포넌트에 있어 모드를 바꿔도 유지된다. gap-3 은 이전 space-y-3 유지 */}
      <Tabs className="gap-3" value={effectiveMode} onValueChange={(v) => setMode(v as DocumentSearchMode)}>
        <TabsList>
          {availableModes.map((m) => (
            <TabsTrigger key={m} value={m} {...guardTab(m)}>
              {MODE_LABELS[m]}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsControlsContent value={effectiveMode} className="space-y-3">
          <div className="flex gap-2">
            {/* shadcn Input 사용 — 다크모드 배경·포커스링·border-input 토큰 일관성 보장 (#288) */}
            <Input
              className="flex-1"
              placeholder="검색어를 입력하세요"
              // 서버 검색어 상한(1,000자, WD-600)과 같은 값 — 넘기면 400 이 되므로 입력 단계에서 막는다.
              maxLength={MAX_SEARCH_QUERY_LENGTH}
              value={query}
              // WD-1131: 한글 IME 조합이 끝나며 브라우저가 maxlength 를 넘긴 값을 줄 수 있어 직접 잘라 400 요청을 막는다.
              // WD-1143: 조합 중에는 자르면 조합 문자가 깨지므로 그대로 두고, 조합이 끝날 때(onCompositionEnd) 자른다.
              onChange={(e) =>
                setQuery(
                  imeEnter.isComposingRef.current
                    ? e.target.value
                    : clampToMaxLength(e.target.value, MAX_SEARCH_QUERY_LENGTH),
                )
              }
              onCompositionStart={imeEnter.onCompositionStart}
              // finishComposition 먼저 — 칸 값을 상한으로 자른 뒤 훅이 검색한다.
              onCompositionEnd={(e) => {
                finishComposition(e);
                imeEnter.onCompositionEnd(e);
              }}
              onBlur={(e) => {
                finishComposition(e);
                imeEnter.onBlur();
              }}
              // WD-1143: 조합 중 Enter 는 확정용이라 바로 검색하지 않고, WD-1159: 확정되면 훅이 한 번 검색한다.
              onKeyDown={imeEnter.onKeyDown}
              onKeyUp={imeEnter.onKeyUp}
            />
            <Button type="button" disabled={!query.trim() || search.isPending || storeDown} onClick={() => handleSearch(query)}>
              {search.isPending ? '검색 중...' : '검색'}
            </Button>
          </div>

          {search.isSuccess && hits.length === 0 && (
            <p className="text-sm text-muted-foreground">검색 결과가 없습니다.</p>
          )}
          <ul className="space-y-2">
            {hits.map((h, index) => {
              const isExpanded = expandedChunks.has(h.chunkId);
              return (
                /* 클릭 시 청크 내용을 accordion 방식으로 펼침/접기 (#291) */
                <li
                  key={h.chunkId}
                  role="button"
                  tabIndex={0}
                  aria-expanded={isExpanded}
                  className="rounded-md border p-3 cursor-pointer hover:bg-accent/50 transition-colors"
                  onClick={() => toggleChunk(h.chunkId)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleChunk(h.chunkId); } }}
                >
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>{h.fileName} · 청크 #{h.chunkIndex}</span>
                    {/* HYBRID의 score는 RRF 점수라 백분율 의미가 없어 순위로 표기. SEMANTIC/KEYWORD는 0~1이라 % 유지. */}
                    {searchedMode === 'HYBRID' ? (
                      <span>관련도 {index + 1}위</span>
                    ) : (
                      <span>유사도 {(h.score * 100).toFixed(1)}%</span>
                    )}
                  </div>
                  {/* 접힌 상태: 첫 줄만 표시. 펼친 상태: 전문 표시. */}
                  <p className={`mt-1 text-sm whitespace-pre-wrap ${isExpanded ? '' : 'line-clamp-1'}`}>
                    {h.content}
                  </p>
                  {/* 펼침 상태 힌트 */}
                  <p className="mt-1 text-xs text-muted-foreground select-none">
                    {isExpanded ? '▲ 접기' : '▼ 펼치기'}
                  </p>
                </li>
              );
            })}
          </ul>
        </TabsControlsContent>
      </Tabs>
    </section>
  );
}

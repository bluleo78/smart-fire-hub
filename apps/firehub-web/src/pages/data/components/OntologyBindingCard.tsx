import { useState } from 'react';
import { toast } from 'sonner';

import { RequiredMark } from '../../../components/RequiredMark';
import { Button } from '../../../components/ui/button';
import { Label } from '../../../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../components/ui/select';
import { useDatasetPermissions } from '../../../hooks/queries/useDatasets';
import { useBindOntology, useOntologyList } from '../../../hooks/queries/useMapping';
import { handleApiError } from '../../../lib/api-error';

/**
 * 온톨로지 연결(PUT) 성공 토스트 문구(WD-184).
 * 이전 모델 기준 매핑이 지워졌으면 그 사실과 이전 모델 이름을 함께 알린다.
 * 연결 카드와 「지식 모델 변경」 대화상자(WD-1694)가 같은 문구를 쓰도록 한 곳에 둔다.
 * @param result 연결 응답 — 테스트 목처럼 본문이 없으면 null
 */
// eslint-disable-next-line react-refresh/only-export-components -- 문구 함수는 이 카드와 변경 대화상자가 함께 쓰는 공유 규칙이다
export function bindSuccessMessage(
  result: { mappingRemoved?: boolean; previousOntologyName?: string | null } | null | undefined,
): string {
  if (result?.mappingRemoved) {
    const previous = result.previousOntologyName ?? '이전 모델';
    return `지식 모델을 연결했습니다. 이전 모델(${previous}) 기준 매핑을 삭제했습니다.`;
  }
  return '지식 모델을 연결했습니다.';
}

interface OntologyBindingCardProps {
  datasetId: number;
}

/**
 * 미바인딩 데이터셋에 온톨로지를 연결한다.
 * 바인딩이 없으면 백엔드가 매핑 저장·활성화를 거부하므로, 매핑 편집의 선행 단계다.
 */
export function OntologyBindingCard({ datasetId }: OntologyBindingCardProps) {
  // 연결은 서버가 dataset:write 로 막는다 — 권한이 없으면 선택·연결 대신 안내만 보인다(WD-131).
  // 매핑 탭·문서 탭이 함께 쓰는 카드라 권한 판정을 카드 안에 둔다.
  // 권한을 불러오는 동안은 선택·연결도 안내도 그리지 않는다 — 조회 전용 사용자에게 연결 버튼이 잠깐 보였다 사라지지 않게(WD-139, 매핑 탭과 같은 규칙).
  const { canWriteDataset: canEdit, isLoading: isPermissionsLoading } = useDatasetPermissions();
  const { data: ontologies, isLoading } = useOntologyList();
  const bindOntology = useBindOntology(datasetId);
  // Select는 문자열 값만 다루므로 ID를 문자열로 보관하고 전송 직전에 숫자로 바꾼다.
  const [selected, setSelected] = useState('');

  const handleBind = async () => {
    if (!selected) return;
    try {
      // 「연결 없음」을 보고 누른 것이다 — 그사이 다른 온톨로지가 연결됐으면 덮지 않고 409 로 거절돼 최신 연결을 다시 읽는다(WD-1919).
      const result = await bindOntology.mutateAsync({ ontologyId: Number(selected), base: { ontologyId: null } });
      // 「변경」 창과 같은 문구 함수를 쓴다(WD-184) — 여기서는 다른 연결을 덮지 않으므로 보통 첫 문장만 나온다.
      toast.success(bindSuccessMessage(result));
    } catch (error) {
      handleApiError(error, '지식 모델 연결에 실패했습니다.');
    }
  };

  return (
    <div className="rounded-md border p-6 space-y-4" data-testid="ontology-binding-card">
      <div>
        <h2 className="text-xl leading-7 font-semibold">지식 모델 연결</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          이 데이터셋을 지식그래프로 투영하려면 기준이 될 지식 모델을 먼저 연결해야 합니다.
        </p>
      </div>

      {isPermissionsLoading ? null : !canEdit ? (
        <p className="text-sm text-muted-foreground" data-testid="ontology-binding-readonly">
          지식 모델이 아직 연결되지 않았습니다. 연결하려면 데이터셋 쓰기 권한이 필요합니다. 관리자에게 권한을 요청하세요.
        </p>
      ) : (
        <>
      <div className="space-y-2 max-w-sm">
        <Label htmlFor="ontology-select">
          <span>지식 모델 <RequiredMark /></span>
        </Label>
        <Select value={selected} onValueChange={setSelected}>
          {/* 필수 칸 안내(WD-964) */}
          <SelectTrigger id="ontology-select" data-testid="ontology-select" aria-required="true">
            <SelectValue placeholder="지식 모델을 선택하세요" />
          </SelectTrigger>
          <SelectContent>
            {(ontologies ?? []).map((o) => (
              <SelectItem key={o.id} value={String(o.id)}>
                {o.domain} (v{o.schemaVersion})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <Button onClick={handleBind} disabled={!selected || isLoading || bindOntology.isPending}>
        {bindOntology.isPending ? '연결 중...' : '연결'}
      </Button>
        </>
      )}
    </div>
  );
}

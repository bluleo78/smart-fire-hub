import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';

import { RequiredMark } from '../../../components/RequiredMark';
import { Button } from '../../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../../../components/ui/dialog';
import { InlineBanner } from '../../../components/ui/inline-banner';
import { Label } from '../../../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../components/ui/select';
import { useDatasetPermissions } from '../../../hooks/queries/useDatasets';
import { mappingKey, useBindOntology, useMapping, useOntologyList } from '../../../hooks/queries/useMapping';
import { handleApiError } from '../../../lib/api-error';
import { bindSuccessMessage } from './OntologyBindingCard';

interface OntologyChangeControlProps {
  datasetId: number;
  /** 지금 연결된 온톨로지 id — 선택 목록에서 뺀다 */
  ontologyId: number;
  /** 지금 연결된 온톨로지 이름 — 대화상자 설명 줄 「현재: …」에 쓴다 */
  ontologyDomain: string;
  /** 호출 화면에 저장하지 않은 편집이 있는지 — 있으면 그것도 사라진다고 경고한다(문서 탭은 편집이 없어 false) */
  dirty?: boolean;
  /** 변경 성공 뒤 호출 화면이 로컬 상태(매핑 draft 등)를 비우도록 알린다 */
  onChanged?: () => void;
}

/**
 * 이미 온톨로지가 연결된 데이터셋의 연결을 다른 활성 온톨로지로 바꾸는 「변경」 버튼 + 대화상자(WD-1694).
 * 바꾸면 서버가 이전 모델 기준 매핑을 지우므로(WD-184), 지워질 저장 매핑 수와 저장하지 않은 편집을 미리 경고한다.
 * 매핑 탭·문서 탭이 함께 쓰므로 권한 판정·조회·연결 호출을 이 컴포넌트 안에 모아 둔다.
 */
export function OntologyChangeControl({ datasetId, ontologyId, ontologyDomain, dirty = false, onChanged }: OntologyChangeControlProps) {
  // 연결은 서버가 dataset:write 로 막는다 — 권한이 없거나 아직 불러오는 중이면 버튼을 그리지 않는다
  // (조회 전용 사용자에게 버튼이 잠깐 보였다 사라지지 않게, 연결 카드와 같은 규칙).
  const { canWriteDataset: canEdit, isLoading: isPermissionsLoading } = useDatasetPermissions();
  // 기본(active) 목록 — 초안·은퇴 온톨로지로는 바꿀 수 없다.
  const { data: ontologies, isLoading: isOntologiesLoading } = useOntologyList();
  // 지워질 매핑 수는 화면의 로컬 draft 가 아니라 서버 저장본 기준이다(저장하지 않은 편집은 dirty 로 따로 알린다).
  // 로딩·오류(404 외)에는 저장 매핑 유무를 모르므로 그 상태를 따로 받아 경고·실행 버튼에 반영한다(리뷰 후속).
  const { data: mapping, isLoading: isMappingLoading, isError: isMappingError, fetchStatus: mappingFetchStatus } = useMapping(datasetId);
  // 「없음」(null)을 다시 읽는 중에는 isLoading 이 거짓이지만 그사이 매핑이 생겼을 수 있어 아직 확인 중으로 본다(WD-1845).
  const isMappingUnverified = isMappingLoading || (mapping === null && mappingFetchStatus !== 'idle');
  const bindOntology = useBindOntology(datasetId);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  // Select 는 문자열 값만 다루므로 id 를 문자열로 보관하고 전송 직전에 숫자로 바꾼다.
  const [selected, setSelected] = useState('');

  if (isPermissionsLoading || !canEdit) return null;

  // 지금 연결된 것은 고를 의미가 없으므로 뺀다. 서버가 active 만 주지만, 다른 상태가 섞여도 고를 수 없게 한 번 더 거른다.
  const choices = (ontologies ?? []).filter((o) => o.id !== ontologyId && o.status === 'active');
  const entityCount = mapping?.spec.entities.length ?? 0;
  const relationCount = mapping?.spec.relations.length ?? 0;
  const hasSavedMapping = mapping != null;
  // 저장 매핑이든 저장하지 않은 편집이든 무언가 사라지면 경고하고 실행 버튼도 파괴적 문구로 바꾼다.
  // 매핑 조회가 실패하면(404 는 「없음」으로 처리돼 오류가 아니다) 지워질 매핑이 있는지 알 수 없으므로 파괴적으로 간주한다.
  const destructive = hasSavedMapping || dirty || isMappingError;

  // 열 때마다 고른 값을 비운다 — 이전에 고르다 닫은(또는 실패한) 값이 남아 의도치 않게 실행되지 않게.
  const handleOpenChange = (next: boolean) => {
    if (next) setSelected('');
    setOpen(next);
  };

  const handleChange = async () => {
    if (!selected) return;
    try {
      const result = await bindOntology.mutateAsync(Number(selected));
      // 연결 카드와 같은 WD-184 문구를 쓴다.
      toast.success(bindSuccessMessage(result));
      // 다른 모델로 바꾸면 이전 모델 기준 저장 매핑은 남지 않는다. 훅은 응답이 mappingRemoved 일 때만 매핑을 다시 읽으므로,
      // 응답 본문이 없거나 그 표시가 빠져도 옛 매핑(상태 배지 등)이 새 모델 아래 남지 않게 여기서 한 번 더 무효화한다.
      void queryClient.invalidateQueries({ queryKey: mappingKey(datasetId) });
      setOpen(false);
      onChanged?.();
    } catch (error) {
      // 실패하면 대화상자와 고른 값을 그대로 두어 바로 다시 시도할 수 있게 한다.
      handleApiError(error, '온톨로지 변경에 실패했습니다.');
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="link" size="sm" className="h-auto p-0 ml-1 align-baseline" data-testid="ontology-change-button">
          변경
        </Button>
      </DialogTrigger>
      <DialogContent data-testid="ontology-change-dialog">
        <DialogHeader>
          <DialogTitle>온톨로지 변경</DialogTitle>
          <DialogDescription>현재: {ontologyDomain}</DialogDescription>
        </DialogHeader>

        {isOntologiesLoading ? (
          <p className="text-sm text-muted-foreground">불러오는 중...</p>
        ) : choices.length === 0 ? (
          // 고를 대상이 없으면 빈 선택 상자 대신 이유와 온톨로지를 만들거나 활성화할 곳을 안내한다.
          <p className="text-sm text-muted-foreground" data-testid="ontology-change-empty">
            바꿀 수 있는 활성 온톨로지가 없습니다.{' '}
            <Link to="/knowledge-graph/model" className="text-primary underline-offset-4 hover:underline">
              지식 모델
            </Link>
          </p>
        ) : (
          <div className="space-y-2">
            <Label htmlFor="ontology-change-select">
              <span>
                새 온톨로지 <RequiredMark />
              </span>
            </Label>
            <Select value={selected} onValueChange={setSelected}>
              {/* 필수 칸 안내(WD-964) */}
              <SelectTrigger id="ontology-change-select" data-testid="ontology-change-select" aria-required="true" className="w-full">
                <SelectValue placeholder="새 온톨로지를 선택하세요" />
              </SelectTrigger>
              <SelectContent>
                {choices.map((o) => (
                  <SelectItem key={o.id} value={String(o.id)}>
                    {o.domain} (v{o.schemaVersion})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {destructive && (
          // 되돌릴 수 없이 지워지는 것을 알린다 — 디자인 시스템의 파괴적 결과 경고(InlineBanner destructive).
          <InlineBanner variant="destructive" title="기존 매핑 삭제" data-testid="ontology-change-warning">
            {hasSavedMapping && (
              <p>
                엔티티 {entityCount}개 · 관계 {relationCount}개 매핑이 삭제됩니다. 이미 적재된 그래프는 남습니다.
              </p>
            )}
            {/* 저장 매핑 조회 실패 — 몇 개가 지워지는지 모르므로 일반 경고로 알린다. */}
            {isMappingError && !hasSavedMapping && <p>기존 매핑이 삭제될 수 있습니다.</p>}
            {/* 저장하지 않은 편집은 막지 않고 함께 사라진다는 사실만 알린다. */}
            {dirty && <p>저장하지 않은 변경도 사라집니다.</p>}
          </InlineBanner>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            취소
          </Button>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            onClick={handleChange}
            // 저장 매핑을 아직 읽는 중이면 경고 없이 실행될 수 있으므로 읽기를 마칠 때까지 막는다.
            disabled={!selected || choices.length === 0 || bindOntology.isPending || isMappingUnverified}
          >
            {bindOntology.isPending ? '변경 중...' : destructive ? '매핑 삭제 후 변경' : '변경'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

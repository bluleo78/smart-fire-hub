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
import { mappingFreshness, useBindOntology, useMapping, useMappingInDoubt, useOntologyList } from '../../../hooks/queries/useMapping';
import { offlineMessage, useOnlineStatus } from '../../../hooks/useOnlineStatus';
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

/** 「변경」 창에 보이는 안내 — 무엇이 사라지는지와 실행 버튼의 문구를 정한다 */
interface ChangeNotice {
  /** 무언가 사라지거나 사라질 수 있는지 — 실행 버튼을 파괴적 문구로 바꾼다 */
  destructive: boolean;
  /** 지워질 저장 매핑의 개수 — 최신으로 확인된 매핑이 없으면 null */
  counts: { entities: number; relations: number } | null;
  /** 매핑을 아직 확인하지 못한 까닭(확인 중·오프라인) — 확인이 끝났으면 null */
  unverified: string | null;
  /** 매핑을 읽지 못했는지 */
  readFailed: boolean;
  /** 저장하지 않은 편집이 있는지 */
  dirty: boolean;
}

/**
 * 이미 온톨로지가 연결된 데이터셋의 연결을 다른 활성 온톨로지로 바꾸는 「변경」 버튼 + 대화상자(WD-1694).
 * 바꾸면 서버가 이전 모델 기준 매핑을 지우므로(WD-184), 지워질 저장 매핑 수와 저장하지 않은 편집을 미리 경고한다.
 * 매핑이 최신인지 모르면 개수를 보이지 않는다(WD-1899) — 확인 중·오프라인이면 실행을 잠그고, 읽지 못했으면 모두 삭제된다고 알리고 실행은 허용한다.
 * 화면을 오래 열어 둔 사이 바뀐 매핑의 옛 개수로 경고하지 않게, 창을 열 때마다 매핑을 다시 읽는다(WD-1899 리뷰 후속).
 * 매핑 탭·문서 탭이 함께 쓰므로 권한 판정·조회·연결 호출을 이 컴포넌트 안에 모아 둔다.
 */
export function OntologyChangeControl({ datasetId, ontologyId, ontologyDomain, dirty = false, onChanged }: OntologyChangeControlProps) {
  // 연결은 서버가 dataset:write 로 막는다 — 권한이 없거나 아직 불러오는 중이면 버튼을 그리지 않는다
  // (조회 전용 사용자에게 버튼이 잠깐 보였다 사라지지 않게, 연결 카드와 같은 규칙).
  const { canWriteDataset: canEdit, isLoading: isPermissionsLoading } = useDatasetPermissions();
  // 기본(active) 목록 — 초안·은퇴 온톨로지로는 바꿀 수 없다.
  const { data: ontologies, isLoading: isOntologiesLoading } = useOntologyList();
  // 지워질 매핑 수는 화면의 로컬 draft 가 아니라 서버 저장본 기준이다(저장하지 않은 편집은 dirty 로 따로 알린다).
  // 캐시의 매핑(「없음」 포함)이 최신인지는 매핑 탭의 「활성화」와 같은 판정을 쓴다(WD-1899).
  const mappingQuery = useMapping(datasetId);
  const { data: mapping } = mappingQuery;
  const freshness = mappingFreshness(mappingQuery, useMappingInDoubt(datasetId));
  const isOnline = useOnlineStatus();
  const bindOntology = useBindOntology(datasetId);
  const [open, setOpen] = useState(false);
  // Select 는 문자열 값만 다루므로 id 를 문자열로 보관하고 전송 직전에 숫자로 바꾼다.
  const [selected, setSelected] = useState('');
  // 실행하거나 닫을 때 보이던 안내. 변경이 끝나면 매핑을 다시 읽고 편집도 비워지므로, 실행 중이거나 닫히는 창의 안내가
  // 그에 따라 바뀌어 창이 출렁이지 않게 붙잡아 둔다(WD-1899 리뷰 후속). null 이면 지금 상태를 그대로 보인다.
  const [frozenNotice, setFrozenNotice] = useState<ChangeNotice | null>(null);

  if (isPermissionsLoading || !canEdit) return null;

  // 지금 연결된 것은 고를 의미가 없으므로 뺀다. 서버가 active 만 주지만, 다른 상태가 섞여도 고를 수 없게 한 번 더 거른다.
  const choices = (ontologies ?? []).filter((o) => o.id !== ontologyId && o.status === 'active');
  const hasSavedMapping = mapping != null;
  // 확인이 끝나기 전에는 경고 없이 실행될 수 있으므로 버튼을 잠근다.
  const isUnverified = freshness === 'checking' || freshness === 'paused';
  // 멈춤은 오프라인일 때만 연결 안내를 한다 — 탭 숨김으로 멈춘 것(온라인)은 곧 이어지므로 확인 중이다(WD-966).
  const unverifiedMessage =
    freshness === 'paused' && !isOnline ? offlineMessage('기존 매핑을') : '기존 매핑을 확인하는 중입니다…';
  const currentNotice: ChangeNotice = {
    // 저장 매핑이든 저장하지 않은 편집이든 무언가 사라지면 실행 버튼을 파괴적 문구로 바꾼다. 읽지 못했으면(404 는 「없음」이라 실패가 아니다)
    // 지워질 매핑이 있는지 알 수 없어 파괴적으로 본다. 다시 읽는 동안에는 캐시 값을 따라 문구가 출렁이지 않게 한다.
    destructive: hasSavedMapping || dirty || freshness === 'failed',
    // 개수는 확인된 매핑일 때만 보인다 — 옛 개수를 확정된 것처럼 보이지 않는다(WD-1899).
    counts:
      freshness === 'verified' && mapping
        ? { entities: mapping.spec.entities.length, relations: mapping.spec.relations.length }
        : null,
    unverified: isUnverified ? unverifiedMessage : null,
    readFailed: freshness === 'failed',
    dirty,
  };
  const notice = frozenNotice ?? currentNotice;

  const handleOpenChange = (next: boolean) => {
    if (next) {
      // 열 때마다 고른 값을 비운다 — 이전에 고르다 닫은(또는 실패한) 값이 남아 의도치 않게 실행되지 않게.
      setSelected('');
      // 실행 중에 닫았다 다시 연 창은 실행할 때의 안내를 그대로 둔다.
      if (!bindOntology.isPending) {
        setFrozenNotice(null);
        // 화면을 연 뒤 다른 곳에서 바뀐 매핑의 개수로 경고하도록 다시 읽는다 — 읽는 동안은 「확인하는 중」과 실행 잠금이 맡는다.
        void mappingQuery.refetch();
      }
    } else {
      setFrozenNotice(notice);
    }
    setOpen(next);
  };

  const handleChange = async () => {
    if (!selected) return;
    setFrozenNotice(notice);
    try {
      const result = await bindOntology.mutateAsync(Number(selected));
      // 연결 카드와 같은 WD-184 문구를 쓴다.
      toast.success(bindSuccessMessage(result));
      setOpen(false);
      onChanged?.();
    } catch (error) {
      // 실패하면 대화상자와 고른 값을 그대로 두어 바로 다시 시도할 수 있게 한다. 안내는 다시 지금 상태를 따른다.
      setFrozenNotice(null);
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

        {notice.unverified && (
          // 아직 모르는 상태는 파괴적 경고가 아니므로 배너 밖에 둔다.
          <p role="status" className="text-sm text-muted-foreground" data-testid="ontology-change-checking">
            {notice.unverified}
          </p>
        )}

        {(notice.counts || notice.readFailed || notice.dirty) && (
          // 되돌릴 수 없이 지워지는 것을 알린다 — 디자인 시스템의 파괴적 결과 경고(InlineBanner destructive).
          <InlineBanner variant="destructive" title="기존 매핑 삭제" data-testid="ontology-change-warning">
            {notice.counts && (
              <p>
                엔티티 {notice.counts.entities}개 · 관계 {notice.counts.relations}개 매핑이 삭제됩니다. 이미 적재된 그래프는 남습니다.
              </p>
            )}
            {/* 매핑을 확인하지 못함 — 몇 개가 지워지는지 모르므로 일반 경고로 알린다. */}
            {notice.readFailed && <p>기존 매핑을 확인하지 못했습니다. 매핑이 있으면 모두 삭제됩니다.</p>}
            {/* 확인 전이라도 편집 경고만 남으면 저장된 매핑은 남는 것처럼 읽히므로 개수 없이 함께 알린다. */}
            {notice.unverified && notice.dirty && <p>저장된 매핑이 있으면 모두 삭제됩니다.</p>}
            {/* 저장하지 않은 편집은 막지 않고 함께 사라진다는 사실만 알린다. */}
            {notice.dirty && <p>저장하지 않은 변경도 사라집니다.</p>}
          </InlineBanner>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            취소
          </Button>
          <Button
            variant={notice.destructive ? 'destructive' : 'default'}
            onClick={handleChange}
            disabled={!selected || choices.length === 0 || bindOntology.isPending || isUnverified}
          >
            {bindOntology.isPending ? '변경 중...' : notice.destructive ? '매핑 삭제 후 변경' : '변경'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

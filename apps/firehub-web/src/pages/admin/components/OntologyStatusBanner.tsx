import { AlertTriangle, Archive } from 'lucide-react';
import { useId } from 'react';

import { Button } from '@/components/ui/button';
import { InlineBanner } from '@/components/ui/inline-banner';
import { useCanWriteOntology, useOntologyStatusTransition } from '@/hooks/queries/useOntology';
import type { OntologySummary } from '@/types/ontology';

interface OntologyStatusBannerProps {
  /** 엔티티 타입 수(entityCount)로 활성화 가능 여부를 판정한다 — 스키마를 든 화면은 살아 있는 수로 덮어 넘긴다 */
  ontology: OntologySummary;
}

/**
 * 비-active 온톨로지의 상태 안내 배너.
 * 툴바에 버튼을 얹는 대신 배너로 둔 이유: draft·archived는 버튼이 아니라 설명이 필요한 상태이고,
 * 툴바에 조건부 버튼을 얹으면 선택에 따라 컨트롤 개수가 흔들려 레이아웃이 재배치된다.
 * 배너의 설명 문구는 비-ADMIN에게도 유용하므로("왜 데이터셋에 연결할 수 없는지") 그대로 노출하되,
 * 상태 전이 액션(활성화/복귀)은 편집 권한(ontology:write) 보유자 전용 — 서버와 같은 기준이다(WD-128).
 */
export default function OntologyStatusBanner({ ontology }: OntologyStatusBannerProps) {
  const canWrite = useCanWriteOntology();
  const { transition, isPending } = useOntologyStatusTransition();
  // 활성화를 막는 이유 문구를 버튼의 aria-describedby 로 잇기 위한 id (훅은 조기 return 앞에 둔다)
  const reasonId = useId();

  // active는 정상 상태 — 배너를 띄우지 않는다.
  if (ontology.status === 'active') return null;

  // draft→활성화, archived→복귀. 목적지는 둘 다 active이고 라벨만 다르다.
  const isDraft = ontology.status === 'draft';
  const actionLabel = isDraft ? '활성화' : '복귀';

  // 엔티티 0개 초안은 서버가 400 으로 거절하므로 클라이언트가 미리 막고 이유를 보인다(WD-1710).
  // 사전조건은 여기서 막고, 서버 400 은 경합 등을 위한 최후 방어선으로 실패 토스트에 남는다.
  // 쓰기 권한이 없으면 버튼도 타입 만들기도 없으니 「만든 뒤 활성화」 안내는 보이지 않는다
  const blocked = canWrite && isDraft && ontology.entityCount === 0;
  const run = () =>
    transition({
      id: ontology.id,
      status: 'active',
      successMessage: `지식 모델이 ${actionLabel}되었습니다.`,
      failureMessage: `지식 모델 ${actionLabel}에 실패했습니다.`,
    });

  return (
    <InlineBanner
      data-testid="ontology-status-banner"
      variant={isDraft ? 'warning' : 'info'}
      icon={isDraft ? <AlertTriangle /> : <Archive />}
      className="mb-4"
      actions={
        canWrite ? (
          <Button
            size="sm"
            variant={blocked ? 'outline' : 'default'}
            onClick={run}
            disabled={isPending || blocked}
            aria-describedby={blocked ? reasonId : undefined}
          >
            {actionLabel}
          </Button>
        ) : undefined
      }
    >
      {isDraft
        ? '이 지식 모델은 초안입니다. 데이터셋에 바인딩할 수 없습니다.'
        : '은퇴한 지식 모델입니다. 신규 바인딩은 할 수 없고, 기존 적재 데이터는 그대로 조회됩니다.'}
      {blocked && (
        <>
          {' '}
          <span id={reasonId}>엔티티 타입을 1개 이상 만든 뒤 활성화할 수 있습니다.</span>
        </>
      )}
    </InlineBanner>
  );
}

import { AlertTriangle } from 'lucide-react';
import { Fragment, type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { InlineBanner } from '@/components/ui/inline-banner';
import { useApiConnectionReferences } from '@/hooks/queries/useApiConnections';

/**
 * 참조 조회 상태 — 안내 분기와 삭제 버튼 활성 여부를 정한다.
 * error 에서도 삭제를 허용한다: 조회 장애가 핵심 삭제 기능을 막으면 안 되고, 쓰는 파이프라인이 있으면 서버가 FK 로 409 를 내 안전하다.
 */
type Status = 'loading' | 'error' | 'ready' | 'blocked';

/** 이름을 다 나열하면 창이 길어지므로 앞의 몇 개만 링크로 보이고 나머지는 "외 n개"로 줄인다. */
const MAX_NAMES = 3;

/**
 * 참조 안내 — 창이 열려 있을 때만 마운트·조회된다. 삭제 버튼은 공용 다이얼로그 바닥에 있어 상태를 onStatus 로 올리고,
 * 언마운트 때 loading 으로 되돌려 다시 열었을 때 이전 결과로 켜진 채 보이지 않게 한다.
 */
function ReferencesDetails({ connectionId, onStatus }: { connectionId: number; onStatus: (s: Status) => void }) {
  const { data, isPending, isFetching, isError } = useApiConnectionReferences(connectionId);
  // isFetching: 닫힘 애니메이션 중 다시 열면 이전 결과가 캐시에 남아 있으므로, 새 조회가 끝날 때까지는 그 결과로 판단하지 않는다.
  const loading = isPending || isFetching;
  const status: Status = loading ? 'loading' : isError ? 'error' : data && data.totalCount > 0 ? 'blocked' : 'ready';

  useEffect(() => onStatus(status), [status, onStatus]);
  useEffect(() => () => onStatus('loading'), [onStatus]);

  if (loading) {
    return (
      <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
        이 연결을 쓰는 파이프라인을 확인하는 중…
      </p>
    );
  }
  if (isError) {
    return (
      <ReferencesBanner title="참조 정보를 불러오지 못했습니다">
        이 연결을 쓰는 파이프라인이 있으면 삭제되지 않을 수 있습니다.
      </ReferencesBanner>
    );
  }
  if (!data || data.totalCount === 0) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="api-connection-references-none">
        이 연결을 쓰는 파이프라인이 없습니다.
      </p>
    );
  }

  // 서버는 순서 없이 주므로, 열 때마다 앞 3개가 바뀌지 않게 이름(한글 순)·id 순으로 정렬한 뒤 자른다.
  const sorted = [...data.pipelines].sort((a, b) => a.name.localeCompare(b.name, 'ko') || a.id - b.id);
  const shown = sorted.slice(0, MAX_NAMES);
  // 막힘 판정(totalCount)과 같은 수를 쓴다 — 서버가 pipelines 를 잘라 주면 목록 길이는 전체보다 작을 수 있다.
  const rest = data.totalCount - shown.length;
  return (
    <ReferencesBanner alert title={`이 연결을 쓰는 파이프라인 ${data.totalCount}개`}>
      <p>파이프라인 스텝이 이 연결을 쓰고 있어 삭제할 수 없습니다. 스텝에서 다른 연결로 바꾸거나 스텝을 지운 뒤 삭제하세요.</p>
      <p className="mt-1">
        {shown.map((p, i) => (
          <Fragment key={p.id}>
            {i > 0 && ', '}
            {/* 링크를 누르면 라우트가 바뀌어 창도 언마운트되므로 따로 닫지 않는다. */}
            <Link to={`/pipelines/${p.id}`} className="underline underline-offset-2 hover:text-primary">
              {p.name}
            </Link>
          </Fragment>
        ))}
        {rest > 0 && ` 외 ${rest}개`}
      </p>
    </ReferencesBanner>
  );
}

/** 경고 상자 — 디자인 시스템 인라인 배너(destructive). 삭제가 막히거나 실패할 수 있는 사유라 데이터셋 삭제 창과 같은 모양을 쓴다. */
function ReferencesBanner({ title, children, alert }: { title: string; children: ReactNode; alert?: boolean }) {
  return (
    <InlineBanner
      variant="destructive"
      icon={<AlertTriangle />}
      title={<span className="text-destructive">{title}</span>}
      // break-keep: 한국어 이름 목록이 어절 중간에서 잘리지 않게 한다.
      className="break-keep"
      // alert: 삭제가 막힌 이유는 AlertDialogDescription 밖에 있어 aria-describedby 로 읽히지 않는다. 조회 뒤에 나타나므로
      // role=alert 로 나타나는 즉시 낭독시킨다(InlineBanner 기본 status/polite 를 덮어쓴다).
      {...(alert ? { role: 'alert', 'aria-live': 'assertive' as const } : {})}
      data-testid="api-connection-references"
    >
      {children}
    </InlineBanner>
  );
}

interface ApiConnectionDeleteConfirmDialogProps {
  connectionId: number;
  itemName: string;
  /** (#647) 같은 이름의 다른 연결과 혼동하지 않도록 ID/Base URL 을 확인 문구에 덧붙인다. */
  extraDetail?: string;
  onConfirm: () => void;
  trigger: ReactNode;
}

/**
 * API 연결 삭제 확인 창(WD-1334). 파이프라인 스텝이 연결을 쓰면 서버가 FK 로 삭제를 409 로 막는데, 사용자는 누르기 전까지 모른다 —
 * 그래서 창을 열 때 서버 참조 조회를 받아 쓰는 파이프라인을 보이고, 조회 중이거나 쓰는 파이프라인이 있으면 확정을 막는다.
 * 공용 DeleteConfirmDialog 를 그대로 쓰고 details 슬롯에 안내만 끼운다(데이터셋 삭제 창과 같은 구성).
 */
export function ApiConnectionDeleteConfirmDialog({
  connectionId,
  itemName,
  extraDetail,
  onConfirm,
  trigger,
}: ApiConnectionDeleteConfirmDialogProps) {
  const [status, setStatus] = useState<Status>('loading');
  // 열 때마다 1 씩 올려 ReferencesDetails 를 새로 마운트한다 — 닫힘 애니메이션(~150ms) 중 다시 열면 언마운트되지 않아
  // 이전 조회 결과로 「삭제」 가 켜질 수 있다.
  const [openCount, setOpenCount] = useState(0);
  return (
    <DeleteConfirmDialog
      entityName="API 연결"
      itemName={itemName}
      extraDetail={extraDetail}
      onConfirm={onConfirm}
      trigger={trigger}
      onOpenChange={(open) => {
        if (open) {
          setStatus('loading');
          setOpenCount((c) => c + 1);
        }
      }}
      details={<ReferencesDetails key={openCount} connectionId={connectionId} onStatus={setStatus} />}
      confirmDisabled={status === 'loading' || status === 'blocked'}
    />
  );
}

import { X } from 'lucide-react';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from 'react';

import { Button } from '@/components/ui/button';
import { useDockedPanelEscape } from '@/hooks/useOverlayEscape';
import { isFocusDropped } from '@/lib/focus-lost';
import { cn } from '@/lib/utils';
import type { EntityTypeDef, Triple } from '@/types/ontology';

// 해상도 정책 한국어 라벨 — EntityInspector 의 해상도 Select 항목과 같은 문구(읽기 화면과 편집 화면이 다르게 말하지 않게).
const RESOLUTION_LABEL: Record<'embedding' | 'exact', string> = {
  exact: '정확 매칭',
  embedding: '임베딩 해소',
};

interface Props {
  // 패널 요소의 id — 타입 목록 항목의 aria-controls 가 이 패널을 가리킨다(WD-1806).
  id?: string;
  // 보여줄 타입 — 호출부가 읽기 선택 id 로 스키마에서 찾아 넘긴다.
  entity: EntityTypeDef & { id: number };
  // 호출부가 타입을 연 횟수 — 같은 타입을 다시 연 것까지 패널이 알아야 복귀 자리·제목 초점을 새로 잡는다(WD-1738).
  openSeq: number;
  // 이 타입이 주어이거나 목적어인 관계만(호출부가 거른다).
  relations: Triple[];
  onClose: () => void;
  // 「그래프 탐색에서 보기」 — 타입 이름을 넘겨 그래프 탐색 뷰로 이동시킨다.
  onDrillDown: (type: string) => void;
  // 닫을 때 돌아갈 목록 항목이 없으면(사라짐·캔버스로 엶) 초점을 받을 대체 자리(WD-1743).
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  // 패널이 사라지는 순간 초점이 패널 안이었는지를 적어 주는 자리 — 저절로 닫힌 때 호출부가 초점을 옮길지 판단한다(WD-1762).
  heldFocusRef?: RefObject<boolean>;
}

// 빈 문자열은 「—」 로 보여 「값이 없음」을 분명히 한다.
const orDash = (v: string | null | undefined) => (v && v.trim() ? v : '—');

/**
 * 읽기 모드 타입 상세 패널(WD-1680).
 * 읽기 모드에서는 편집 인스펙터가 없어 타입의 설명·속성·관계를 볼 길이 없었다 — 입력란·삭제 없이
 * 순수 표시만 하는 패널로 그 자리를 채운다. 열릴 때 제목으로 포커스를 옮겨 키보드·스크린리더가
 * 패널 안에서 시작하게 하고, Esc 로 닫는다(열린 대화상자의 Esc 는 가로채지 않는다).
 */
export default function TypeDetailPanel({
  id,
  entity,
  openSeq,
  relations,
  onClose,
  onDrillDown,
  fallbackFocusRef,
  heldFocusRef,
}: Props) {
  const asideRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // 마지막으로 연 순간의 패널 바깥 포커스 위치(타입 목록 항목) — 닫힐 때 되돌려 키보드 사용자가 길을 잃지 않게 한다.
  // 닫힌 상태에서 캔버스 노드를 눌러 열면(노드는 DOM 요소가 아니라 초점이 body 다) 돌아갈 곳 없음(null)이다(WD-1743).
  // 패널은 타입이 바뀌어도 다시 마운트되지 않으므로, 열린 채 다시 열 때의 복귀 자리는 아래 effect 가 정한다(WD-1737, WD-1738).
  const openerRef = useRef(isFocusDropped() ? null : (document.activeElement as HTMLElement));

  // 마지막으로 반영한 「열기」의 번호와 타입 id — 번호가 바뀐 때만 복귀 자리를 갱신한다. 첫 마운트, StrictMode 의
  // effect 재실행, 스키마 재조회는 번호가 그대로다. 이때는 초점이 이미 제목에 있을 수 있어 갱신하면 복귀 자리를 잃는다(WD-1737, WD-1738).
  const openedRef = useRef({ seq: openSeq, id: entity.id });

  // 사용자가 직접 닫을 때 마지막으로 연 순간의 바깥 요소로, 그 요소가 없으면(null·문서에서 빠짐) 대체 자리로
  // 포커스를 돌려준다(WD-1743). 수정 모드 토글·온톨로지 전환처럼 패널 밖 컨트롤이 닫는 경우는
  // 그 컨트롤이 포커스를 쥐고 있으니 언마운트에서 빼앗지 않는다.
  const close = useCallback(() => {
    const opener = openerRef.current;
    const target = opener?.isConnected ? opener : fallbackFocusRef?.current;
    target?.focus();
    onClose();
  }, [onClose, fallbackFocusRef]);

  // 언마운트 순간 초점이 패널 안이었는지 적는다(WD-1762). layout effect 의 정리는 DOM 이 빠지기 전에 돌아 초점이 아직
  // 패널 안이다 — 일반 effect 의 정리에서는 이미 body 로 떨어진 뒤라 알 수 없다.
  useLayoutEffect(() => {
    const aside = asideRef.current;
    return () => {
      if (heldFocusRef) heldFocusRef.current = !!aside?.contains(document.activeElement);
    };
  }, [heldFocusRef]);

  // 타입을 열 때마다(같은 타입 포함) 복귀 자리를 정하고 제목에 포커스를 옮긴다(순서가 바뀌면 제목이 기억된다).
  useEffect(() => {
    const opened = openedRef.current;
    if (opened.seq !== openSeq) {
      openedRef.current = { seq: openSeq, id: entity.id };
      const active = document.activeElement;
      // 패널 밖 요소에서 열었으면 그곳이 새 복귀 자리다. 그 밖(캔버스를 눌러 body, 패널 안)이면 다른 타입일 때만
      // 비워 옛 타입의 항목으로 보내지 않고, 같은 타입이면 앞서 기억한 자리를 지킨다(WD-1737, WD-1738).
      if (!isFocusDropped(active) && !asideRef.current?.contains(active)) openerRef.current = active as HTMLElement;
      else if (opened.id !== entity.id) openerRef.current = null;
    }
    headingRef.current?.focus();
  }, [openSeq, entity.id]);

  // Esc 는 패널 밖에 초점을 둔 채로도 눌린다. 초점이 패널 안이거나 이미 사라졌을 때만 연 자리(없으면 대체 자리)로 되돌리고,
  // 그 밖(다른 목록 항목·AI 패널 버튼 등)이면 사용자가 지금 있는 자리라 닫기만 한다(NodeDetailDrawer 와 같은 판정, WD-1738).
  const handleEscape = useCallback(() => {
    const active = document.activeElement;
    if (isFocusDropped(active) || asideRef.current?.contains(active)) close();
    else onClose();
  }, [close, onClose]);

  // Esc 로 닫기 — 공용 훅이 이미 소비된 Esc(Select·메뉴·대화상자가 자기를 닫으며 preventDefault)·한글 IME 조합 중 Esc·
  // 입력란에 포커스가 있을 때의 Esc·AI 오버레이가 본문을 덮은 동안의 Esc 를 거른다. onClose 는 호출부가 안정 참조로 넘긴다.
  useDockedPanelEscape(asideRef, true, handleEscape);

  return (
    <aside
      id={id}
      ref={asideRef}
      data-testid="type-detail-panel"
      aria-label={`${entity.type} 상세`}
      className={cn(
        'flex h-full w-80 shrink-0 flex-col gap-4 overflow-y-auto border-l bg-background p-4',
        // 캔버스 영역 폭이 600px(캔버스 최소 280 + 패널 320) 미만이면 아래 시트로 바뀐다 — 래퍼가 pointer-events-none 이라 패널이 직접 받는다.
        'pointer-events-auto @max-[600px]/kg-canvas:h-(--kg-sheet-height) @max-[600px]/kg-canvas:w-full @max-[600px]/kg-canvas:border-l-0 @max-[600px]/kg-canvas:border-t',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <h2 ref={headingRef} tabIndex={-1} className="min-w-0 break-words text-base font-semibold outline-none">
          {entity.type}
        </h2>
        <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label="상세 패널 닫기" onClick={close}>
          <X className="h-4 w-4" />
        </Button>
      </div>

      <dl className="flex flex-col gap-3 text-sm">
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">설명</dt>
          <dd className="whitespace-pre-wrap break-words">{orDash(entity.description)}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">명명 규칙</dt>
          <dd className="whitespace-pre-wrap break-words">{orDash(entity.naming)}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">해상도 정책</dt>
          <dd>{RESOLUTION_LABEL[entity.resolution] ?? entity.resolution}</dd>
        </div>
      </dl>

      <section className="flex flex-col gap-2" aria-label="속성">
        <h3 className="text-sm font-medium">속성 {entity.properties.length}</h3>
        {entity.properties.length === 0 ? (
          <p className="text-sm text-muted-foreground">속성 없음</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {entity.properties.map((p, i) => (
              <li key={p.id ?? i} className="flex flex-col gap-0.5 rounded border p-2 text-sm">
                <div className="flex flex-wrap items-center gap-x-2">
                  <span className="font-medium break-all">{p.name}</span>
                  <span className="text-xs text-muted-foreground">{p.dataType ?? 'text'}</span>
                  {p.unit ? <span className="text-xs text-muted-foreground">{p.unit}</span> : null}
                </div>
                {p.description ? <p className="text-xs text-muted-foreground">{p.description}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-2" aria-label="관계">
        <h3 className="text-sm font-medium">관계 {relations.length}</h3>
        {relations.length === 0 ? (
          <p className="text-sm text-muted-foreground">관계 없음</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {relations.map((r, i) => (
              <li key={r.id ?? i} className="flex flex-col gap-0.5 rounded border p-2 text-sm">
                <div className="flex flex-wrap items-center gap-x-1.5">
                  <span className="break-all">{r.subject}</span>
                  <span aria-hidden="true">→</span>
                  <span className="font-medium break-all">{r.relation}</span>
                  <span aria-hidden="true">→</span>
                  <span className="break-all">{r.object}</span>
                </div>
                {r.description ? <p className="text-xs text-muted-foreground">{r.description}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <Button variant="outline" size="sm" onClick={() => onDrillDown(entity.type)}>
        그래프 탐색에서 보기
      </Button>
    </aside>
  );
}

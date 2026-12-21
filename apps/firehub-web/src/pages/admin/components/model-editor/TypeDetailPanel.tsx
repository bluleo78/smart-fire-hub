import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { Button } from '@/components/ui/button';
import type { EntityTypeDef, Triple } from '@/types/ontology';

// 해상도 정책 한국어 라벨 — EntityInspector 의 해상도 Select 항목과 같은 문구(읽기 화면과 편집 화면이 다르게 말하지 않게).
const RESOLUTION_LABEL: Record<'embedding' | 'exact', string> = {
  exact: '정확 매칭',
  embedding: '임베딩 해소',
};

interface Props {
  // 보여줄 타입 — 호출부가 읽기 선택 id 로 스키마에서 찾아 넘긴다.
  entity: EntityTypeDef & { id: number };
  // 이 타입이 주어이거나 목적어인 관계만(호출부가 거른다).
  relations: Triple[];
  onClose: () => void;
  // 「그래프 탐색에서 보기」 — 타입 이름을 넘겨 그래프 탐색 뷰로 이동시킨다.
  onDrillDown: (type: string) => void;
}

// 빈 문자열은 「—」 로 보여 「값이 없음」을 분명히 한다.
const orDash = (v: string | null | undefined) => (v && v.trim() ? v : '—');

/**
 * 읽기 모드 타입 상세 패널(WD-1680).
 * 읽기 모드에서는 편집 인스펙터가 없어 타입의 설명·속성·관계를 볼 길이 없었다 — 입력란·삭제 없이
 * 순수 표시만 하는 패널로 그 자리를 채운다. 열릴 때 제목으로 포커스를 옮겨 키보드·스크린리더가
 * 패널 안에서 시작하게 하고, Esc 로 닫는다(열린 대화상자의 Esc 는 가로채지 않는다).
 */
export default function TypeDetailPanel({ entity, relations, onClose, onDrillDown }: Props) {
  const headingRef = useRef<HTMLHeadingElement>(null);

  // 다른 타입으로 바뀔 때마다 제목에 포커스를 옮긴다.
  useEffect(() => {
    headingRef.current?.focus();
  }, [entity.id]);

  // Esc 로 닫기 — 모달(대화상자)이 떠 있으면 그 Esc 는 모달의 몫이라 건드리지 않는다.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[role=dialog]')) return;
      onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <aside
      data-testid="type-detail-panel"
      aria-label={`${entity.type} 상세`}
      className="flex h-full w-80 shrink-0 flex-col gap-4 overflow-y-auto border-l bg-background p-4 @max-[640px]/kg-body:h-[65%] @max-[640px]/kg-body:w-full @max-[640px]/kg-body:border-l-0 @max-[640px]/kg-body:border-t"
    >
      <div className="flex items-start justify-between gap-2">
        <h2 ref={headingRef} tabIndex={-1} className="min-w-0 break-words text-base font-semibold outline-none">
          {entity.type}
        </h2>
        <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label="상세 패널 닫기" onClick={onClose}>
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

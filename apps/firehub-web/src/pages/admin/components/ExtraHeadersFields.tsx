import { Plus, Trash2 } from 'lucide-react';
import { useId, useRef } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useRemovedItemFocus } from '@/hooks/useRemovedItemFocus';
import {
  extraHeaderNameInputId,
  type ExtraHeaderRow,
  extraHeaderValueInputId,
  isExtraHeaderValueError,
  keptStoredMasked,
  MAX_EXTRA_HEADERS,
  newExtraHeaderRow,
} from '@/lib/api-connection-extra-headers';
import { ignoreEnterRepeat } from '@/lib/ignoreEnterRepeat';

interface ExtraHeadersFieldsProps {
  rows: ExtraHeaderRow[];
  /** 행 목록 전체를 바꿔 돌려준다 — 값·오류 상태는 화면(만들기 대화상자·상세 편집)이 들고 있다. */
  onChange: (rows: ExtraHeaderRow[]) => void;
  /** 행 id → 오류 문구(extraHeaderRowErrors). 고친 행의 오류 지우기는 화면이 onChange 에서 한다. */
  errors?: Record<string, string>;
}

/**
 * API 연결 추가 인증 헤더 입력 칸(WD-753).
 *
 * 네이버 API HUB 처럼 인증 헤더가 둘 이상 필요한 API 를 위해 메인 인증 칸 아래에 헤더 이름·값 행을 여러 개(최대 10개) 둔다.
 * 값은 비밀이라 가린 입력(password)이고, 저장된 행은 값을 비운 채 「저장된 값 유지 (가린 값)」 자리표시로 보인다 —
 * 비워 두면 화면이 가린 값을 되돌려 보내 서버가 저장 원문을 유지한다(extraHeadersToConfig).
 * 파이프라인 API 스텝의 키값 편집기와는 비밀 값·저장값 유지 규칙이 달라 공용으로 빼지 않고 연결 전용으로 둔다.
 *
 * 각 칸에 눈에 보이는 라벨을 둔다(WD-1538) — placeholder 는 입력을 시작하면 사라져 라벨 역할을 못 한다.
 */
export function ExtraHeadersFields({ rows, onChange, errors = {} }: ExtraHeadersFieldsProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const helpId = `${baseId}-help`;
  // 행을 지우면 누른 삭제 버튼이 사라져 초점이 body 로 떨어진다 — 같은 순번(없으면 새 마지막) 행의 삭제 버튼으로,
  // 남은 행이 없으면 「헤더 추가」로 옮겨 키보드 사용자가 위치를 잃지 않게 한다(WD-1984)
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const removeFocus = useRemovedItemFocus({ selector: '[data-extra-header-remove]', fallbackFocusRef: addButtonRef });

  /** 한 행만 고친 새 목록을 돌려준다. */
  const updateRow = (id: string, patch: Partial<ExtraHeaderRow>) => {
    onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  return (
    <div role="group" aria-labelledby={titleId} aria-describedby={helpId} className="space-y-2" {...removeFocus}>
      <p id={titleId} className="text-sm leading-none font-medium">
        추가 헤더
      </p>
      <p id={helpId} className="text-xs text-muted-foreground">
        인증 헤더가 둘 이상 필요한 API(예: 네이버 API HUB 키 ID)에 씁니다. 값은 암호화해 저장하고 화면에는 가려 보입니다.
      </p>
      {rows.map((row, index) => {
        const n = index + 1;
        const error = errors[row.id];
        const errorId = `${row.id}-error`;
        // 라벨 ↔ 입력 연결(htmlFor·id)에 쓰는 칸 id — 첫 오류 칸 포커스와도 같은 id
        const nameId = extraHeaderNameInputId(row.id);
        const valueId = extraHeaderValueInputId(row.id);
        // 오류 문구는 그 오류가 난 칸(값 빠짐 → 값, 이름 빠짐·겹침 → 이름)에만 잇는다
        const valueError = isExtraHeaderValueError(error);
        const nameInvalid = !!error && !valueError;
        // 지금 이름으로 유지할 수 있는 저장값(가린 값) — 이름을 바꾸면 없다
        const kept = keptStoredMasked(row);
        return (
          <div key={row.id} className="space-y-1">
            {/* 삭제 버튼이 각 칸이 아니라 행 맨 아래(입력 아래)에 붙도록 items-end (WD-1538) */}
            <div className="flex items-end gap-2">
              {/* 라벨→입력 8px(space-y-2) 디자인 시스템 필드 구조 — placeholder 대신 눈에 보이는 라벨 (WD-1538) */}
              <div className="min-w-0 flex-1 space-y-2">
                <Label htmlFor={nameId}>이름</Label>
                <Input
                  id={nameId}
                  aria-label={`추가 헤더 이름 ${n}`}
                  aria-invalid={nameInvalid || undefined}
                  aria-describedby={nameInvalid ? errorId : undefined}
                  autoComplete="off"
                  placeholder="X-Header-Name"
                  className="font-mono"
                  value={row.name}
                  onChange={(e) =>
                    // 저장된 행의 이름을 바꾸면 다른 헤더가 된다 — 가린 값은 원래 이름의 저장값이라 새 이름으로 되돌릴 수 없다(서버가 거절).
                    // 가린 값·원래 이름은 행에 그대로 두고, 유지 여부는 keptStoredMasked 가 이름으로 판단한다 — 이름을 원래대로
                    // 되돌리면 다시 「저장된 값 유지」가 된다(WD-753 리뷰).
                    updateRow(row.id, { name: e.target.value })
                  }
                />
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                <Label htmlFor={valueId}>값</Label>
                <Input
                  id={valueId}
                  type="password"
                  aria-label={`추가 헤더 값 ${n}`}
                  aria-invalid={valueError || undefined}
                  aria-describedby={valueError ? errorId : undefined}
                  autoComplete="new-password"
                  placeholder={kept ? `저장된 값 유지 (${kept})` : '값을 입력하세요'}
                  value={row.value}
                  onChange={(e) => updateRow(row.id, { value: e.target.value })}
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                // 칸 스택이 줄어들 때 삭제 버튼이 함께 줄지 않게 고정한다(shrink-0)
                className="shrink-0"
                aria-label={`추가 헤더 ${n} 삭제`}
                data-extra-header-remove
                // 초점이 이웃 삭제 버튼으로 옮겨 가므로, 누르고 있는 Enter 의 반복이 남은 행까지 지우지 않게 버린다(WD-1984)
                onKeyDown={ignoreEnterRepeat}
                onClick={() => onChange(rows.filter((r) => r.id !== row.id))}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
            {error && (
              <p id={errorId} className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
        );
      })}
      <Button
        ref={addButtonRef}
        type="button"
        variant="outline"
        size="sm"
        // 버튼은 행 수(빈 행 포함)로 막아 빈 행을 끝없이 더하지 못하게 한다. 저장 검사는 보낼 행 수로 본다 —
        // 보낼 행 ≤ 행이라 버튼으로는 상한을 넘지 못하고, 재조회로 늘어난 초과는 행 오류로 보인다(WD-804 반려)
        disabled={rows.length >= MAX_EXTRA_HEADERS}
        onClick={() => onChange([...rows, newExtraHeaderRow()])}
        // 마지막 행을 지운 Enter 가 눌린 채면 초점을 받은 이 버튼이 행을 다시 만든다 — 반복은 버린다(WD-1984)
        onKeyDown={ignoreEnterRepeat}
      >
        <Plus className="h-4 w-4" />
        헤더 추가
      </Button>
    </div>
  );
}

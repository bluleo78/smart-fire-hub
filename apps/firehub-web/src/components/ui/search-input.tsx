import { Search, X } from 'lucide-react';
import { type ChangeEvent, type CompositionEvent, type Ref, type RefObject, useCallback, useEffect, useRef, useState } from 'react';

import { cn } from '@/lib/utils';
import { clampToMaxLength } from '@/lib/validations/search-query';

import { Input } from './input';

interface SearchInputProps {
  placeholder?: string;
  /** 스크린리더용 접근 가능 이름. 미지정 시 placeholder를 대신 사용 */
  'aria-label'?: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  /**
   * 입력이 이만큼(ms) 멈춘 뒤에 onChange 를 한 번만 부른다(WD-513). 생략하면 매 입력마다 즉시 부른다.
   * 목록 검색처럼 onChange 가 서버 요청·페이지 초기화·URL 갱신으로 이어지는 곳에서 쓴다 —
   * 검색어만 따로 늦추면 페이지·탭 초기화가 옛 검색어로 요청을 한 번 더 보내므로, 부모에 전달하는 시점 자체를 늦춘다.
   * 지우기(X)는 기다리지 않고 바로 전달한다.
   */
  debounceMs?: number;
  /** 안쪽 input 요소의 ref (WD-985) — 「검색 초기화」 뒤 초점을 검색 입력으로 돌려주려는 호출부가 넘긴다 */
  inputRef?: Ref<HTMLInputElement>;
  /**
   * 입력 글자 수 상한(WD-1111) — 안쪽 input 의 maxLength 로 그대로 넘긴다. 서버가 길이 상한을 두고 400 으로 거절하는 검색(감사 로그 등)이
   * 사용자가 애초에 넘기지 못하게 막으려고 쓴다. 생략하면 제한 없음(기존 호출부 동작 그대로).
   */
  maxLength?: number;
}

/**
 * 받은 ref(함수형·객체형)에 노드를 넣는다(WD-1276).
 * 받은 prop 을 컴포넌트 안에서 바꾸면 react-hooks/immutability lint 에 걸리므로 컴포넌트 밖에 둔다.
 */
function assignRef(ref: Ref<HTMLInputElement> | undefined, node: HTMLInputElement | null) {
  if (typeof ref === 'function') ref(node);
  else if (ref) (ref as RefObject<HTMLInputElement | null>).current = node;
}

/**
 * 검색 입력 컴포넌트.
 *
 * 한글 IME 조합(composition) 처리:
 * - 부모(예: URL searchParams 동기화)에서 매 입력마다 `value`가 round-trip 되면
 *   조합 중인 한글의 임시 글자가 외부 값으로 덮어써져 자모가 분리되는 버그가 있다.
 * - 이를 막기 위해 컴포넌트 내부에 표시용 `draft` 상태를 두고,
 *   조합 중에는 부모로 onChange를 보내지 않는다. 조합 중 들어온 외부 value 는 기준값(lastExternal)에만
 *   기록하고 표시 글자(draft)는 그대로 둔다(WD-979).
 * - compositionstart 에서는 앞 글자 때문에 늦춰 둔 onChange 를 취소한다(옛 값이 조합 중 칸을 덮지 않도록).
 * - 조합이 끝나면(`compositionend`) 최종 글자를 한 번에 부모에 전달한다.
 * - IME를 쓰지 않는 영문/숫자 입력은 기존과 동일하게 매 입력마다 즉시 전달된다.
 */
export function SearchInput({ placeholder = '검색...', 'aria-label': ariaLabel, value, onChange, className, debounceMs, inputRef, maxLength }: SearchInputProps) {
  // 조합 중 표시되는 임시 글자를 담는 내부 상태. 부모 value와 분리해 IME 끊김을 방지한다.
  // WD-1143: 처음 받은 바깥 값이 상한을 넘으면 잘라서 시작한다.
  const [draft, setDraft] = useState(() => clampToMaxLength(value, maxLength));
  // 직전 렌더에서 받은 외부 value. 외부 value 변동을 렌더 중에 감지하기 위한 비교 기준.
  const [lastExternal, setLastExternal] = useState(value);
  // 한글 IME 조합 진행 여부.
  const [isComposing, setIsComposing] = useState(false);

  // WD-1276: 「검색어 지우기」 뒤 초점을 입력으로 돌려주려고 안쪽 input 을 이 컴포넌트도 직접 잡는다(WCAG 2.4.3).
  //   호출부가 넘긴 inputRef 도 그대로 유지해야 해서 두 ref 에 함께 넣는 콜백 ref 를 쓴다.
  const internalRef = useRef<HTMLInputElement | null>(null);
  const setRefs = useCallback(
    (node: HTMLInputElement | null) => {
      internalRef.current = node;
      assignRef(inputRef, node);
    },
    [inputRef],
  );

  // 늦춰 둔 onChange 타이머(WD-513). 새 입력·지우기·외부 값 변경·언마운트 때 취소한다.
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelPending = () => {
    if (pendingTimer.current !== null) {
      clearTimeout(pendingTimer.current);
      pendingTimer.current = null;
    }
  };
  useEffect(() => cancelPending, []);

  // 외부 value 변경을 렌더 중에 감지한다(렌더 중 setState — React 권장 패턴).
  // WD-979: lastExternal 은 조합 여부와 무관하게 늘 갱신한다 — 조합 중에 건너뛰면 조합이 끝난 렌더에서
  //   "바뀐 값"으로 보여 옛 외부 값이 방금 조합한 글자를 덮어 글자가 빠진다.
  // draft 는 조합 중에만 건드리지 않는다(자모 분리 방지).
  if (value !== lastExternal) {
    setLastExternal(value);
    if (!isComposing) {
      // WD-1143: 상한을 넘는 바깥 값은 잘라 표시한다(부모 알림은 아래 effect 에서)
      setDraft(clampToMaxLength(value, maxLength));
    }
  }
  // WD-1143: 바깥 value 가 상한을 넘으면 잘린 값을 부모에 즉시(디바운스 없이) 알려 부모 상태를 맞춘다.
  //   렌더 중 부모 setState 를 피하려고 effect 에서 부른다. 조합 중에는 글자를 깨뜨리지 않도록 건너뛰고
  //   조합이 끝나면 사용자가 조합한 값(잘린 값)이 바깥 값을 대신한다. 부모가 잘린 값을 내려주면 상한 이하라 다시 부르지 않는다.
  useEffect(() => {
    if (isComposing) return;
    const clamped = clampToMaxLength(value, maxLength);
    if (clamped !== value) onChange(clamped);
    // isComposing·onChange 는 의도적으로 제외 — 조합 종료·콜백 변경만으로 재알림하지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, maxLength]);
  // 부모가 값을 바꿨으면(탭 전환으로 검색 초기화 등) 늦춰 둔 옛 입력이 뒤늦게 덮어쓰지 않게 취소한다(WD-513).
  // 렌더 중에는 ref 를 바꾸지 않도록 effect 에서 한다.
  useEffect(() => {
    cancelPending();
  }, [value]);

  /** 부모에 값을 전달한다 — debounceMs 가 있으면 입력이 멈춘 뒤 마지막 값으로 한 번만 */
  const emit = (next: string) => {
    cancelPending();
    if (!debounceMs) {
      onChange(next);
      return;
    }
    pendingTimer.current = setTimeout(() => {
      pendingTimer.current = null;
      onChange(next);
    }, debounceMs);
  };

  const hasValue = draft.length > 0;

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    // WD-1131: 조합 중에는 자르지 않는다 — 조합 중인 글자를 잘라 내면 IME 가 만든 음절이 깨진다.
    //   조합이 끝나는 compositionend 에서 자른다. 조합이 아닌 입력은 여기서 바로 자른다.
    const next = isComposing ? e.target.value : clampToMaxLength(e.target.value, maxLength);
    setDraft(next);
    // 조합 중이면 onChange 발화 보류 — compositionend 에서 최종값을 한 번에 전달한다.
    if (!isComposing) emit(next);
  };

  const handleCompositionStart = () => {
    // WD-979: 앞 글자 조합이 끝나며 늦춰 둔 onChange 가 다음 글자 조합 중에 불리면 부모 value 가 옛 글자로
    //   돌아와 칸을 덮는다. 조합이 시작되면 늦춘 전달을 취소하고, 조합이 끝날 때 최종값으로 다시 전달한다.
    cancelPending();
    setIsComposing(true);
  };

  const handleCompositionEnd = (e: CompositionEvent<HTMLInputElement>) => {
    setIsComposing(false);
    // WD-1131: 조합이 끝난 최종값이 maxLength 를 넘었으면 잘라 표시하고 잘린 값만 부모에 보낸다.
    const next = clampToMaxLength(e.currentTarget.value, maxLength);
    setDraft(next);
    emit(next);
  };

  const handleClear = () => {
    // 지우기는 사용자가 결과를 바로 되돌리려는 동작이라 기다리지 않는다(늦춰 둔 입력도 취소)
    cancelPending();
    setDraft('');
    onChange('');
    // WD-1276: X 버튼은 곧 사라지므로 초점이 body 로 떨어진다 — 검색 입력으로 돌려 키보드·스크린리더 사용자가 이어 입력하게 한다.
    internalRef.current?.focus();
  };

  return (
    <div className={cn('relative flex-1 max-w-sm', className)}>
      <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        // ref 는 React 19 에서 일반 prop 이라 Input 에 그대로 전달된다(WD-985). WD-1276: 내부 ref 와 외부 inputRef 를 함께 채운다.
        ref={setRefs}
        placeholder={placeholder}
        // aria-label: 스크린리더에서 입력 목적을 인식할 수 있도록 aria-label 전달.
        // placeholder는 VoiceOver/NVDA에서 accessible name으로 처리되지 않으므로 명시 필요.
        aria-label={ariaLabel ?? placeholder}
        // WD-1111: 상한이 있으면 브라우저가 붙여넣기·입력을 그 길이로 잘라 받는다
        maxLength={maxLength}
        value={draft}
        onChange={handleChange}
        onCompositionStart={handleCompositionStart}
        onCompositionEnd={handleCompositionEnd}
        // WD-1520: 오른쪽 여백 40px = right-2(8px) + 버튼 32px — 글자가 버튼 박스·호버 배경에 닿지 않는다
        className={cn('pl-9', hasValue && 'pr-10')}
      />
      {hasValue && (
        <button
          type="button"
          onClick={handleClear}
          aria-label="검색어 지우기"
          // WD-1520: 최소 클릭 타겟 32×32(디자인 가이드) — 아이콘 크기는 그대로 두고 클릭 영역만 넓힌다
          className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

// 출처: apps/firehub-web/src/components/ui/search-input.tsx 에서 복사(P7-c2a, R-2).
// 공유 패키지로 추출하지 않는 것이 확정 결정이다. 원본을 고칠 일이 생기면 양쪽을 함께 본다.
// WD-1297: 웹 원본의 한글 조합·길이 상한 수정(WD-979·WD-1131·WD-1143)과 지우기 뒤 초점(WD-1272/1276)을 모두 옮겼다.
// 원본과 다른 점: debounceMs(WD-513)만 일부러 뺐다 — 운영자 콘솔 호출부는 useDebounceValue 로 늦춘다.
//   maxLength 는 원본(WD-1111)과 같은 prop 이며, 상한 자르기는 lib/search-limits.ts 의 clampToMaxLength 가 맡는다.
import { Search, X } from 'lucide-react';
import { type ChangeEvent, type CompositionEvent, type Ref, type RefObject, useCallback, useEffect, useRef, useState } from 'react';

import { clampToMaxLength } from '@/lib/search-limits';
import { cn } from '@/lib/utils';

import { Input } from './input';

interface SearchInputProps {
  placeholder?: string;
  /** 스크린리더용 접근 가능 이름. 미지정 시 placeholder를 대신 사용 */
  'aria-label'?: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  /** 입력 길이 상한. 서버 검색어 상한과 맞춰 400 을 막을 때 쓴다(WD-317). 안쪽 input 의 maxLength 로도 넘기고, 조합 끝·외부 값도 이 길이로 자른다. */
  maxLength?: number;
  /** 안쪽 input 요소의 ref (WD-1270, 웹 WD-985 와 같은 이유) — 「검색 초기화」 뒤 초점을 검색 입력으로 돌려주려는 호출부가 넘긴다 */
  inputRef?: Ref<HTMLInputElement>;
  /** 안쪽 input 의 id — 바깥 `<Label htmlFor>` 와 잇는다(WD-1352) */
  id?: string;
  /**
   * 돋보기·지우기 버튼·감싸는 상자 없이 일반 입력 칸처럼 그린다(WD-1352) — 감사 로그의 행위자·대상 같은 폼 필터 칸용.
   * 이때 className 은 input 에 붙고, aria-label 을 따로 주지 않으면 placeholder 로 대신하지 않는다(바깥 Label 이 이름이다).
   */
  plain?: boolean;
}

/**
 * 함수형/객체형 ref 에 노드를 대입한다 (WD-1272).
 * 컴포넌트 밖 함수로 둔 이유: 받은 prop(ref) 을 컴포넌트 안에서 직접 바꾸면 react-hooks/immutability 규칙에 걸린다(커밋 훅에서 확인).
 */
function assignRef(ref: Ref<HTMLInputElement> | undefined, node: HTMLInputElement | null) {
  if (typeof ref === 'function') {
    ref(node);
  } else if (ref) {
    (ref as RefObject<HTMLInputElement | null>).current = node;
  }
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
 * - 조합이 끝나면(`compositionend`) 최종 글자를 한 번에 부모에 전달한다.
 * - maxLength 가 있으면 조합이 끝난 값·일반 입력·긴 외부 값을 모두 그 길이로 잘라 서버 상한을 넘겨 400 이 나는 검색어가 부모로 나가지 않게 한다(WD-1131·WD-1143).
 * - 이 입력이 부모에 보냈지만 아직 value 로 돌아오지 않은 값(emittedRef)은 외부 변경으로 보지 않는다(WD-1352).
 *   react-router 는 주소 갱신을 transition 으로 적용해 입력이 빠르면 'ab' 를 보낸 뒤에도 value 가 옛 'a' 로 한 번 돌아오는데,
 *   이를 외부 값으로 보면 글자와 커서가 되돌려진다. 진짜 외부 값(링크·초기화·뒤로가기)이 오면 기록을 비우고 draft 를 맞춘다.
 *   렌더를 늘리지 않으려고 state 가 아닌 ref 에 둔다(렌더 중에는 읽기만, 정리는 effect 에서).
 * - IME를 쓰지 않는 영문/숫자 입력은 기존과 동일하게 매 입력마다 즉시 전달된다.
 */
export function SearchInput({ placeholder = '검색...', 'aria-label': ariaLabel, value, onChange, className, maxLength, inputRef, id, plain }: SearchInputProps) {
  // 조합 중 표시되는 임시 글자를 담는 내부 상태. 부모 value와 분리해 IME 끊김을 방지한다.
  // WD-1143: 처음 받은 바깥 값이 상한을 넘으면 잘라서 시작한다.
  const [draft, setDraft] = useState(() => clampToMaxLength(value, maxLength));
  // 직전 렌더에서 받은 외부 value. 외부 value 변동을 렌더 중에 감지하기 위한 비교 기준.
  const [lastExternal, setLastExternal] = useState(value);
  // 한글 IME 조합 진행 여부.
  const [isComposing, setIsComposing] = useState(false);

  // 이 입력이 내보냈지만 아직 value 로 돌아오지 않은 값들(순서대로). ref 라 바뀌어도 렌더를 일으키지 않는다.
  const emittedRef = useRef<string[]>([]);
  /** 부모에 값을 보내고 그 값을 기록한다 — 나중에 value 로 되돌아오면 외부 변경이 아니라 내 값의 메아리로 알아본다. */
  const emit = (next: string) => {
    emittedRef.current.push(next);
    onChange(next);
  };

  // 외부 value 변경을 렌더 중에 감지한다(렌더 중 setState — React 권장 패턴).
  // WD-979: lastExternal 은 조합 여부와 무관하게 늘 갱신한다 — 조합 중에 건너뛰면 조합이 끝난 렌더에서
  //   "바뀐 값"으로 보여 옛 외부 값이 방금 조합한 글자를 덮어 글자가 빠진다.
  // draft 는 조합 중에만 건드리지 않는다(자모 분리 방지).
  if (value !== lastExternal) {
    setLastExternal(value);
    // 내가 내보낸 값이 (뒤늦게) 돌아온 것이면 draft 를 건드리지 않는다(WD-1352) — 기록 정리는 아래 effect.
    if (!isComposing && !emittedRef.current.includes(value)) {
      // WD-1143: 상한을 넘는 바깥 값은 잘라 표시한다(부모 알림은 아래 effect 에서)
      setDraft(clampToMaxLength(value, maxLength));
    }
  }
  // WD-1143: 바깥 value 가 상한을 넘으면 잘린 값을 부모에 알려 부모 상태를 맞춘다.
  //   렌더 중 부모 setState 를 피하려고 effect 에서 부른다. 조합 중에는 글자를 깨뜨리지 않도록 건너뛰고
  //   조합이 끝나면 사용자가 조합한 값(잘린 값)이 바깥 값을 대신한다. 부모가 잘린 값을 내려주면 상한 이하라 다시 부르지 않는다.
  useEffect(() => {
    if (isComposing) return;
    const clamped = clampToMaxLength(value, maxLength);
    if (clamped !== value) emit(clamped);
    // isComposing·onChange 는 의도적으로 제외 — 조합 종료·콜백 변경만으로 재알림하지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, maxLength]);

  // 돌아온 값까지의 기록을 비운다. 기록에 없는 값이면 진짜 외부 변경이므로 전부 비운다(WD-1352).
  useEffect(() => {
    const emitted = emittedRef.current;
    const idx = emitted.indexOf(value);
    if (idx >= 0) emitted.splice(0, idx + 1);
    else emitted.length = 0;
  }, [value]);

  // 안쪽 input 요소를 컴포넌트 안에서도 쥐기 위한 내부 ref (WD-1272).
  // 호출부가 inputRef 를 안 넘겨도 「검색어 지우기」 뒤 초점을 되돌릴 수 있어야 한다.
  const internalRef = useRef<HTMLInputElement | null>(null);
  // 내부 ref 와 외부 inputRef(함수/객체 모두)를 함께 채우는 콜백 ref — WD-1270 의 외부 ref 동작을 유지한다.
  const setRefs = useCallback(
    (node: HTMLInputElement | null) => {
      internalRef.current = node;
      assignRef(inputRef, node);
    },
    [inputRef],
  );

  const hasValue = draft.length > 0;

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    // WD-1131: 조합 중에는 자르지 않는다 — 조합 중인 글자를 잘라 내면 IME 가 만든 음절이 깨진다.
    //   조합이 끝나는 compositionend 에서 자른다. 조합이 아닌 입력은 여기서 바로 자른다.
    const next = isComposing ? e.target.value : clampToMaxLength(e.target.value, maxLength);
    setDraft(next);
    // 조합 중이면 onChange 발화 보류 — compositionend 에서 최종값을 한 번에 전달한다.
    if (!isComposing) {
      emit(next);
    }
  };

  const handleCompositionStart = () => {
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
    setDraft('');
    emit('');
    // X 버튼은 값이 비면 사라지므로 초점이 body 로 떨어진다 — 키보드·스크린리더 사용자가 위치를 잃지 않게
    // 검색 입력으로 초점을 돌려준다 (WD-1272, WCAG 2.4.3).
    internalRef.current?.focus();
  };

  if (plain) {
    return (
      <Input
        ref={setRefs}
        id={id}
        placeholder={placeholder}
        aria-label={ariaLabel}
        value={draft}
        maxLength={maxLength}
        onChange={handleChange}
        onCompositionStart={handleCompositionStart}
        onCompositionEnd={handleCompositionEnd}
        className={className}
      />
    );
  }

  return (
    <div className={cn('relative flex-1 max-w-sm', className)}>
      <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        // ref 는 React 19 에서 일반 prop 이라 Input 에 그대로 전달된다(WD-1270, 웹 WD-985 와 동일)
        ref={setRefs}
        id={id}
        placeholder={placeholder}
        // aria-label: 스크린리더에서 입력 목적을 인식할 수 있도록 aria-label 전달.
        // placeholder는 VoiceOver/NVDA에서 accessible name으로 처리되지 않으므로 명시 필요.
        aria-label={ariaLabel ?? placeholder}
        value={draft}
        maxLength={maxLength}
        onChange={handleChange}
        onCompositionStart={handleCompositionStart}
        onCompositionEnd={handleCompositionEnd}
        className={cn('pl-9', hasValue && 'pr-9')}
      />
      {hasValue && (
        <button
          type="button"
          onClick={handleClear}
          aria-label="검색어 지우기"
          className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

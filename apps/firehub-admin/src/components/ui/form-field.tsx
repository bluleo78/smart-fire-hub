// 출처: apps/firehub-web/src/components/ui/form-field.tsx 에서 복사(P7-c2a, R-2).
// 공유 패키지로 추출하지 않는 것이 확정 결정이다. 원본을 고칠 일이 생기면 양쪽을 함께 본다.
// WD-1254: web WD-908 규칙 일부(별표 aria-hidden + 필수 입력에 aria-required 주입)를 옮겼다. 설명·힌트 등 나머지는 옮기지 않았다.
// web 과 달리 감싼 div 안의 입력까지 찾는다 — admin 의 임시 비밀번호 칸이 입력+버튼 줄이라 화면마다 따로 달지 않게.
import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';

import { cn } from '@/lib/utils';

import { Label } from './label';

interface FormFieldProps {
  label: string;
  htmlFor?: string;
  error?: string;
  required?: boolean;
  children: ReactNode;
  className?: string;
}

type AnyElement = ReactElement<Record<string, unknown>>;

/** 이 칸의 입력(id === htmlFor)인가 — 입력 옆 도움말 문구 등은 제외한다. */
function isFieldInput(node: ReactNode, htmlFor: string | undefined): node is AnyElement {
  return Boolean(htmlFor) && isValidElement<Record<string, unknown>>(node) && node.props.id === htmlFor;
}

/** node 또는 그 자손(JSX 로 직접 쓴 children)에서 이 칸의 입력을 찾는다 — 입력을 div 로 감싼 칸(임시 비밀번호 등)도 찾는다. */
function findFieldInput(node: ReactNode, htmlFor: string | undefined): AnyElement | undefined {
  if (isFieldInput(node, htmlFor)) return node;
  if (!isValidElement<Record<string, unknown>>(node)) return undefined;
  for (const child of Children.toArray(node.props.children as ReactNode)) {
    const found = findFieldInput(child, htmlFor);
    if (found) return found;
  }
  return undefined;
}

function containsFieldInput(node: ReactNode, htmlFor: string | undefined): boolean {
  return findFieldInput(node, htmlFor) !== undefined;
}

/**
 * 입력이 결국 필수를 알리는가 — 화면이 정하지 않았으면 우리가 aria-required 를 다니 참,
 * 정했으면 그 값(aria-required 는 true·'true', required 는 참)을 따른다.
 * aria-required={false}·required={false} 처럼 필수가 아니라고 정한 입력은 필수를 알리지 않는다(WD-1254 리뷰 후속).
 */
function announcesRequired(input: AnyElement): boolean {
  const ariaRequired = input.props['aria-required'];
  const nativeRequired = input.props.required;
  if (ariaRequired === undefined && nativeRequired === undefined) return true;
  return ariaRequired === true || ariaRequired === 'true' || Boolean(nativeRequired);
}

/**
 * 입력에 aria-required 를 단다 — 화면이 aria-required·required 를 직접 정했으면 존중한다.
 * 입력을 품은 감싼 요소만 자식을 다시 만들고, 입력이 없는 가지는 원래 요소를 그대로 돌려준다.
 */
function withAriaRequired(node: ReactNode, htmlFor: string | undefined): ReactNode {
  if (isFieldInput(node, htmlFor)) {
    if (node.props['aria-required'] !== undefined || node.props.required !== undefined) return node;
    return cloneElement(node, { 'aria-required': true });
  }
  if (!isValidElement<Record<string, unknown>>(node) || !containsFieldInput(node, htmlFor)) return node;
  const element: AnyElement = node;
  return cloneElement(element, {
    children: Children.map(element.props.children as ReactNode, (child) => withAriaRequired(child, htmlFor)),
  });
}

export function FormField({ label, htmlFor, error, required, children, className }: FormFieldProps) {
  // 필수면 id 가 htmlFor 인 입력(감싼 div 안이어도)에 aria-required 를 단다(WD-1254).
  // native required 는 브라우저 검증 말풍선이 zod 안내와 겹치므로 쓰지 않는다.
  // required 가 아닐 때도 늘 Children.map 을 거친다 — required 가 바뀔 때 자식 key 가 바뀌면 입력이 다시 마운트돼 포커스를 잃는다(web 과 같은 이유).
  const content = Children.map(children, (child) => (required ? withAriaRequired(child, htmlFor) : child));
  // 입력을 찾았고 그 입력이 필수를 알릴 때만 별표를 숨긴다 — 못 찾았거나 화면이 입력을 필수 아님(aria-required={false}·required={false})으로
  // 정했는데 숨기면 보조 기술에서 필수 정보가 사라진다(web WD-908 code-review 와 같은 안전장치, WD-1254 리뷰 후속).
  const markerHidden =
    Boolean(required) &&
    Children.toArray(children).some((child) => {
      const input = findFieldInput(child, htmlFor);
      return input !== undefined && announcesRequired(input);
    });
  return (
    <div className={cn('space-y-2', className)}>
      <Label htmlFor={htmlFor}>
        {label}
        {/* 별표는 장식 — 입력이 aria-required 로 필수를 알릴 때만 접근 가능 이름에서 숨긴다(WD-1254). */}
        {required && (
          <span className="text-destructive ml-0.5" aria-hidden={markerHidden || undefined}>
            *
          </span>
        )}
      </Label>
      {content}
      {error && (
        // id 는 입력의 aria-describedby 가 가리킬 수 있게 `${htmlFor}-error` 로 고정한다(WD-46, 웹 원본과 같은 규칙).
        // role="alert" — 제출로 오류가 뜬 칸은 보조 기술이 한 번 끊어 읽어 낭독한다(WD-1576, 웹 원본 WD-515 와 같은 값).
        <p id={htmlFor ? `${htmlFor}-error` : undefined} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

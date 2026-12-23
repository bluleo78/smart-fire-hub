// 임베딩 임계값(0.78) 미달이지만 완전히 무관하지는 않은 근접쌍(0.5~0.78)을 LLM으로 재판단해
// 표기 변형을 넘어선 의미적 동의어(예: "전기적 요인" ↔ "분전반의 누전")를 병합 후보로 승격한다.
// judge.ts와 동일하게 CLI 기반 CompleteFn을 감싼다.
// HITL(사람 검수) 도입으로 same=true 판정도 즉시 병합하지 않고 rationale과 함께 대기열에 등록만 한다 —
// 반환 타입이 boolean → {same, rationale}로 확장된 이유.
import type { CompleteFn } from './llm-completer.js';
import type { EntityType } from './ontology.js';
import { completeOrNull } from './complete-or-null.js';

export function buildLinkPrompt(nameA: string, nameB: string, entityType: EntityType): string {
  return `너는 화재조사 도메인 지식그래프의 엔티티 해소 판정자다.
아래 두 이름이 같은 ${entityType}를 가리키는지 판단하라. 표현이 달라도 의미가 같으면(동일 원인/설비/규정을
다르게 표현) "같다"로, 실제로 다른 대상이면(둘 다 그럴듯해 보여도 별개 사실) "다르다"로 판단한다.

[이름 A] ${nameA}
[이름 B] ${nameB}

다음 JSON 코드블록만 출력하라(설명 금지):
\`\`\`json
{"same":<true|false>,"rationale":"한 줄 근거"}
\`\`\``;
}

// failed: 호출 실패·읽지 못한 응답(WD-1764) — "다르다" 판정과 구분한다. 정상 응답이면 키가 없다.
export interface LinkVerdict { same: boolean; rationale: string; failed?: true; }

// 판정에 실패했을 때의 보수적 폴백(병합 안 함).
function failedVerdict(): LinkVerdict {
  return { same: false, rationale: '', failed: true };
}

// JSON 코드블록을 파싱. 실패 시 same=false(병합 안 함)로 안전 폴백 —
// 잘못된 병합(서로 다른 엔티티를 하나로 합침)이 병합 누락보다 더 나쁜 실패라서 보수적으로 간다.
export function parseLinkVerdict(text: string): LinkVerdict {
  const m = text.match(/```json\s*([\s\S]*?)```/);
  const raw = m ? m[1] : text;
  try {
    const o = JSON.parse(raw.trim());
    return {
      same: o.same === true,
      rationale: typeof o.rationale === 'string' ? o.rationale : '',
      // same 이 불리언이 아니면 판정을 받지 못한 것이다.
      ...(typeof o.same === 'boolean' ? {} : { failed: true as const }),
    };
  } catch {
    return failedVerdict();
  }
}

export type LinkFn = (nameA: string, nameB: string, entityType: EntityType) => Promise<LinkVerdict>;

export async function link(
  complete: CompleteFn,
  nameA: string,
  nameB: string,
  entityType: EntityType,
): Promise<LinkVerdict> {
  // LLM 호출 실패 → "병합 안 함"(보수적 폴백). 자격증명 실패만은 전파된다(completeOrNull).
  const content = await completeOrNull(complete, buildLinkPrompt(nameA, nameB, entityType), nameA, 'link');
  if (content === null) return failedVerdict();
  return parseLinkVerdict(content);
}

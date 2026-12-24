// 청크 텍스트를 LLM에 넘겨 온톨로지 준수 엔티티/관계를 추출한다.
// LLM 호출은 CompleteFn으로 주입받는다(기본 구현은 llm-completer.ts → CompletionProvider).
// axios로 x-api-key를 직접 호출하던 방식은 prod에 유효한 API 키가 없어 제거했다.
import {
  ExtractionResult, EntityType, RelationType, Ontology, PropertyReviewCandidate,
  isEntityType, isRelationType, isAllowedTriple, buildExtractionPrompt,
} from './ontology.js';
import type { CompleteFn } from './llm-completer.js';
import { normalizePropertyChecked, stripUnitLabel } from './property-normalizer.js';
import { completeOrNull } from './complete-or-null.js';

export interface ExtractOptions { complete: CompleteFn; ontology: Ontology; }

// 원소에 꼭 있어야 하는 문자열 필드 — 아래 실패 판정과 폐기 필터가 함께 쓴다(둘이 어긋나면 버리고도 성공으로 센다).
const ENTITY_FIELDS = ['type', 'name'] as const;
const RELATION_FIELDS = ['subject', 'type', 'object'] as const;

// 원소가 객체이고 필요한 필드가 모두 문자열인가.
function hasStrings<K extends string>(item: unknown, fields: readonly K[]): item is Record<K, string> {
  const rec = item as Record<string, unknown> | null;
  return !!rec && fields.every((f) => typeof rec[f] === 'string');
}

// 모든 원소의 모양이 맞는가 — 하나라도 어긋난 원소는 버려지므로 묶음을 온전히 읽지 못한 것이다(WD-1764).
function wellFormed(items: unknown, fields: readonly string[]): boolean {
  return Array.isArray(items) && items.every((item) => hasStrings(item, fields));
}

// 추출에 실패한 묶음 — 결과는 비우되 failed 로 알린다(WD-1764).
function failedExtraction(): ExtractionResult {
  return { entities: [], relations: [], failed: true };
}

// ```json 코드블록(없으면 전체)에서 JSON을 파싱한다. 실패 시 null. (mapping-inference.ts도 재사용)
export function parseJsonBlock(text: string): unknown | null {
  const m = text.match(/```json\s*([\s\S]*?)```/);
  const raw = m ? m[1] : text;
  try { return JSON.parse(raw.trim()); } catch { return null; }
}

/**
 * 모델이 속성 값을 5000 처럼 숫자로 답했을 때 원문 글자로 바꾼다 — 글자로 답한 것과 똑같이 정규화하려는 것이다(WD-1764 리뷰 후속).
 * 되살릴 수 없는 값은 그대로 돌려줘 읽지 못한 것으로 세게 한다: 1e999 는 Infinity 가 된다.
 * 글자·날짜 속성은 표기가 곧 값이라 안전한 정수만 바꾼다 — 1.10 은 JSON 을 읽을 때 1.1 이 되고, 긴 번호는 끝자리가 이미 바뀌었다.
 * 2.0 은 읽고 나면 2 와 구분할 수 없어 「2」로 쓴다.
 */
function numberAsText(value: number, dataType: 'text' | 'number' | 'date'): string | number {
  const readable = dataType === 'number' ? Number.isFinite(value) : Number.isSafeInteger(value);
  return readable ? String(value) : value;
}

export async function extractGraph(text: string, opts: ExtractOptions): Promise<ExtractionResult> {
  // 전달된 ontology 로 시스템 프롬프트를 조립한다(정적 상수 → 동적, 소스 플립 대응).
  const systemPrompt = buildExtractionPrompt(opts.ontology);
  // LLM 호출 실패 → 경고 로그 후 실패 표시한 빈 결과(호출부에서 배치 계속). 자격증명 실패만은 전파된다.
  const content = await completeOrNull(opts.complete, systemPrompt, text, 'extractGraph');
  if (content === null) return failedExtraction();

  const parsed = parseJsonBlock(content) as { entities?: unknown[]; relations?: unknown[] } | null;
  if (!parsed) return failedExtraction();
  // 배열이 없거나 원소 모양이 깨졌으면 읽지 못한 응답으로 본다(WD-1764). 읽힌 것은 그대로 쓴다.
  // 온톨로지에 없는 타입·허용되지 않은 관계를 거르는 것은 정상 동작이라 실패로 세지 않는다.
  let incomplete = !wellFormed(parsed.entities, ENTITY_FIELDS) || !wellFormed(parsed.relations, RELATION_FIELDS);

  // 엔티티: 온톨로지 타입에 없는 것은 폐기. 이름→타입 맵을 만들어 관계 검증에 사용.
  // parsed.entities가 배열이 아닌 경우(형식 오류)에도 배치가 죽지 않도록 방어.
  // 온톨로지 타입별 속성 정의 맵(정규화·화이트리스트에 사용).
  const propDefsByType = new Map(opts.ontology.entities.map((e) => [e.type, e.properties ?? []]));

  // 정규화에 실패한(원문은 있으나 파싱 불가) 속성을 사람 검수 큐로 넘기기 위해 수집한다.
  const propertyReviewCandidates: PropertyReviewCandidate[] = [];
  const entities = (Array.isArray(parsed.entities) ? parsed.entities : [])
    .filter((e: unknown): e is { type: EntityType; name: string; properties?: Record<string, unknown>; confidence?: unknown; reason?: unknown } =>
      hasStrings(e, ENTITY_FIELDS) && isEntityType(opts.ontology, e.type))
    .map((e) => {
      // 온톨로지에 정의된 속성만 정규화해 채운다. 미정의 키는 폐기, 정규화 실패는 검수 후보로 수집.
      const defs = propDefsByType.get(e.type) ?? [];
      // properties 자체가 객체가 아니면 속성을 하나도 읽지 못한다 — 값이 없는 것과 구분해 실패로 센다(WD-1764).
      const rawProps: unknown = e.properties;
      if (defs.length > 0 && rawProps !== undefined && rawProps !== null
        && (typeof rawProps !== 'object' || Array.isArray(rawProps))) incomplete = true;
      const props: Record<string, number | string> = {};
      for (const def of defs) {
        const answered = e.properties?.[def.name];
        const raw = typeof answered === 'number' ? numberAsText(answered, def.dataType) : answered;
        if (typeof raw !== 'string') {
          // 값이 있는데 글자로 읽을 수 없으면 읽지 못하고 버린 것이다 — 그 속성의 옛 검수 항목이 정리되지 않게 한다(WD-1764).
          if (raw !== undefined && raw !== null) incomplete = true;
          continue;
        }
        const { value, status } = normalizePropertyChecked(def.dataType, def.unit, raw);
        if (value !== null) {
          props[def.name] = value;
        } else if (status === 'failed') {
          // 단위는 number 정정값의 기준이라 number 에만 싣는다(WD-1900). 화면이 「단위: 」를 붙이므로
          // '(단위: 만원)' 같은 꾸밈말은 떼고, 남는 것이 없으면 단위가 없는 것으로 본다.
          const unit = def.dataType === 'number' ? stripUnitLabel(def.unit) : '';
          propertyReviewCandidates.push({
            entityType: e.type, entityName: e.name, propertyName: def.name, dataType: def.dataType, rawText: raw,
            ...(unit ? { unit } : {}),
            // 승인 시점의 지금 이름을 찾을 근거(WD-1920).
            ...(def.id !== undefined ? { propertyId: def.id } : {}),
          });
        }
      }
      const hasProps = Object.keys(props).length > 0;
      // confidence는 0~1 숫자만 채택(그 외는 미신고=undefined). reason은 문자열만.
      const confidence = typeof e.confidence === 'number' && e.confidence >= 0 && e.confidence <= 1 ? e.confidence : undefined;
      const reason = typeof e.reason === 'string' && e.reason.trim() !== '' ? e.reason : undefined;
      return {
        type: e.type, name: e.name,
        ...(hasProps ? { properties: props } : {}),
        ...(confidence !== undefined ? { confidence } : {}),
        ...(reason ? { reason } : {}),
      };
    });
  const typeByName = new Map<string, EntityType>(entities.map((e) => [e.name, e.type]));

  // 관계: 관계타입 유효 + 주어·목적어가 추출된 엔티티 + 허용 트리플이어야 함.
  const relations = (Array.isArray(parsed.relations) ? parsed.relations : [])
    .filter((r: unknown): r is { subject: string; type: RelationType; object: string; confidence?: unknown; reason?: unknown } => {
      if (!hasStrings(r, RELATION_FIELDS) || !isRelationType(opts.ontology, r.type)) return false;
      const subjectType = typeByName.get(r.subject);
      const objectType = typeByName.get(r.object);
      return !!subjectType && !!objectType && isAllowedTriple(opts.ontology, subjectType, r.type, objectType);
    })
    .map((r) => {
      // confidence는 0~1 숫자만 채택(그 외 미신고=undefined). reason은 비어있지 않은 문자열만.
      const confidence = typeof r.confidence === 'number' && r.confidence >= 0 && r.confidence <= 1 ? r.confidence : undefined;
      const reason = typeof r.reason === 'string' && r.reason.trim() !== '' ? r.reason : undefined;
      return {
        subject: r.subject, type: r.type, object: r.object,
        ...(confidence !== undefined ? { confidence } : {}),
        ...(reason ? { reason } : {}),
      };
    });

  return {
    entities,
    relations,
    ...(propertyReviewCandidates.length > 0 ? { propertyReviewCandidates } : {}),
    ...(incomplete ? { failed: true as const } : {}),
  };
}

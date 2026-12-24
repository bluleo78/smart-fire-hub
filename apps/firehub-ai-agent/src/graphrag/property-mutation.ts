// HITL 승인된 정정 속성값을 Neo4j 엔티티 노드에 write한다(속성 정규화 검수 승인).
// loader.ts와 동일한 예약키 방어 — 정체성 필드를 덮어써 노드를 깨뜨리지 않게 한다.
// 검수에서 합쳐 없앤 노드의 key 는 존치 key 로 돌려 쓴다(WD-1913).
import { getSession } from './neo4j-client.js';
import { writeGraph } from './graph-write.js';
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';
import { GraphMutationRejectedError, GraphTargetMissingError, affectedCount } from './graph-mutation-guard.js';
import { RESERVED_NODE_KEYS } from './loader.js';
import { safeStringListCypher } from './aliases-cypher.js';
import { recordSourcesCypher } from './property-sources.js';
import { correctedRefNameCypher, formatCorrectedRef } from './corrected-property-ids.js';
import { moveRenamedCorrectionsOf } from './corrected-rename.js';
import type { Ontology } from './ontology.js';
import { isRealDate, readDateShape } from './property-normalizer.js';
import { assertNotRedirected, readNamedMergeRedirects, redirectKey } from './merge-redirects.js';

/** text 정정값 상한 — 속성값은 문장이 아니라 짧은 값이라는 전제. 초과분은 오추출/오입력으로 본다. */
const MAX_TEXT_LENGTH = 1000;

/**
 * 사람이 입력한 정정값이 속성의 dataType 규약을 만족하지 못하는 상태(#311).
 * 검수자가 값을 고치면 해결되므로 장애가 아니라 거절(409 + 한국어 사유)로 전파한다.
 */
export class PropertyValueInvalidError extends GraphMutationRejectedError {
  constructor(message: string) {
    super(message);
    this.name = 'PropertyValueInvalidError';
  }
}

/**
 * 합쳐 없앤 이름의 정정값이 존치 노드에서 이미 정정한 값과 부딪히는 상태(WD-1913).
 * 병합이 「양쪽 다 정정했으면 존치 노드 값」으로 정하므로(synonym-merge.ts), 늦게 승인한 옛 항목이 말없이 덮지 않게 거절한다.
 */
export class PropertyAlreadyCorrectedError extends GraphMutationRejectedError {
  constructor(propertyName: string) {
    super(`합쳐진 엔티티의 '${propertyName}' 값이 이미 다른 값으로 정정되어 있어 덮어쓰지 않습니다. 거부로 정리해 주세요.`);
    this.name = 'PropertyAlreadyCorrectedError';
  }
}

/**
 * 정정값(문자열)을 dataType 규약에 맞게 검증·정규화해 그래프에 저장할 값으로 바꾼다(#311).
 *
 * 왜 필요한가: 이 값은 "자동 정규화가 실패해 사람이 대신 정규화한 값"이다. 여기서 검증하지 않으면
 * `date` 속성에 '작년겨울' 같은 원문이 그대로 적재되어 정규화 검수 자체가 무의미해지고, 이후 이 속성을
 * 날짜로 소비하는 질의가 전부 깨진다. 예전에는 number만 NaN 검사가 있었고 date/text는 무검증이었다.
 * (number도 공백 문자열이 Number('') === 0으로 통과해 0이 조용히 적재되는 구멍이 있었다.)
 *
 * 관용 입력(2026.1.5, 2026년 1월 5일)은 자동 정규화기와 같은 규칙으로 받아 YYYY-MM-DD로 저장한다 —
 * 클라이언트가 안내하는 YYYY-MM-DD는 이 허용 범위의 부분집합이라 UI와 어긋나지 않는다.
 */
export function coercePropertyValue(dataType: 'text' | 'number' | 'date', value: string): number | string {
  const trimmed = value.trim();
  if (trimmed === '') {
    throw new PropertyValueInvalidError('정정값이 비어 있습니다. 값을 입력해 주세요.');
  }
  if (dataType === 'number') {
    const n = Number(trimmed);
    if (!Number.isFinite(n)) {
      throw new PropertyValueInvalidError(`숫자 속성의 정정값은 쉼표·단위 없이 숫자만 입력해 주세요. 입력값: "${value}"`);
    }
    return n;
  }
  if (dataType === 'date') {
    // normalizePropertyChecked 는 모양 오류와 없는 날짜를 똑같이 null 로 돌려주므로 쓰지 않는다.
    // 검수자에게 두 사유를 가려 안내하려고 모양 읽기와 달력 확인을 따로 부른다.
    const normalized = readDateShape(trimmed);
    if (normalized === null) {
      throw new PropertyValueInvalidError(`날짜 속성의 정정값은 YYYY-MM-DD 형식이어야 합니다(예: 2026-01-05). 입력값: "${value}"`);
    }
    if (!isRealDate(normalized)) {
      throw new PropertyValueInvalidError(`존재하지 않는 날짜입니다: "${value}"`);
    }
    return normalized;
  }
  // text — 검수 큐로 오는 일은 사실상 없다(비어있지 않은 텍스트는 자동 정규화가 항상 성공해 status='failed'가 안 난다).
  // 그래도 이 라우트는 직접 호출 가능하므로 최소 방어만 둔다: 공백뿐인 값 거부(위에서 처리) + 길이 상한.
  // 내부 연속 공백은 정규화기와 동일하게 한 칸으로 접는다.
  const collapsed = trimmed.replace(/\s+/g, ' ');
  if (collapsed.length > MAX_TEXT_LENGTH) {
    throw new PropertyValueInvalidError(`텍스트 속성의 정정값은 ${MAX_TEXT_LENGTH}자 이하여야 합니다(현재 ${collapsed.length}자).`);
  }
  return collapsed;
}

/**
 * ontologyId 로 스코프된 entityKey 노드의 propertyName 속성값을 정정값으로 설정한다.
 * 정정값은 dataType 규약에 맞게 검증·정규화한 뒤 저장한다(#311 — 위반 시 PropertyValueInvalidError).
 * 예약 속성명은 거부한다.
 * 정정한 속성 이름은 노드의 correctedProperties 에 한 번만 남긴다(WD-1832) — 표를 다시 투영해도 표 값으로 되돌리지 않는 표시.
 * entityKey 가 검수에서 합쳐 없앤 노드면 존치 노드에 쓴다(WD-1913 — 병합 전에 등록된 검수 항목은 옛 key 를 쥐고 있다).
 * 단, 존치 노드에서 그 속성을 이미 다른 값으로 정정했으면 쓰지 않고 PropertyAlreadyCorrectedError 로 거절한다.
 * propertyId 를 주면 correctedPropertyIds 에 "<id>:<이름>"도 남긴다(WD-1912). 같은 이름의 옛 항목은 늘 지운다.
 * ontology 를 주면 이름이 바뀐 속성의 앞선 정정값을 먼저 옮긴다 — 맞바꾼 이름에 써도 앞 정정이 덮이지 않는다(WD-1912).
 * 대상 노드가 없으면(MATCH 미스) 예전에는 조용히 no-op이었고, 호출측은 이를 성공으로 보고 검수 항목을
 * approved로 바꿔 정정 내용이 유실됐다(#310). 이제 반영 건수 0이면 실패로 전파한다.
 *
 * ontologyId 술어가 필요한 이유는 verified-ontology-id.ts 참고(크로스테넌트 논거의 정본).
 * 여기서 추가로 지킬 것 하나: 스코프 밖 키는 "없는 키"와 **똑같은** GraphTargetMissingError 가
 * 되어야 한다 — 사유 문구가 갈리면 그 자체가 "그 키가 남의 그래프에 있다"를 알려주는 읽기 오라클이 된다.
 */
export async function setEntityProperty(
  ontologyId: VerifiedOntologyId, entityKey: string, propertyName: string,
  dataType: 'text' | 'number' | 'date', value: string, propertyId?: number, ontology?: Ontology,
): Promise<void> {
  if (RESERVED_NODE_KEYS.has(propertyName)) {
    throw new Error(`예약된 속성명은 변경할 수 없습니다: ${propertyName}`);
  }
  const coerced = coercePropertyValue(dataType, value);
  // 예약키 방어를 통과한 propertyName만으로 병합 맵을 구성한다(동적 키를 JS측에서 안전하게 결정).
  const props: Record<string, number | string> = { [propertyName]: coerced };
  // 옛 데이터의 비리스트 값은 빈 목록으로 보고 새 목록으로 바꾼다.
  const corrected = safeStringListCypher('n', 'correctedProperties');
  // WD-1864: 값이 바뀌면 그 속성의 출처 항목을 모두 빼고 같으면 둔다 — 새 접두 없이, 노드는 늘 「자기 것」으로 두면 그렇게 된다.
  const dropChangedSources = recordSourcesCypher('n', {
    propsExpr: '$props', prefixesExpr: '[]', ownNodeExpr: 'true', keepsCorrected: false,
  });
  // WD-1912: 같은 이름의 옛 항목을 걷고 새 항목을 붙인다. id 를 모르면 옛 항목만 지운다.
  const refs = `[r IN ${safeStringListCypher('n', 'correctedPropertyIds')} WHERE ${correctedRefNameCypher('r')} <> $propertyName] + $newRefs`;
  const newRefs = propertyId === undefined ? [] : [formatCorrectedRef(propertyId, propertyName)];
  const session = getSession();
  try {
    // loader.ts와 동일한 맵-병합 관용구(SET n += $props) — Neo4j 버전 무관, 주입 안전.
    // 병합·정리와 겹쳐 실패하면 다시 한다(WD-1832).
    // WD-1913: 병합 표 읽기부터 SET 까지 한 트랜잭션에서 한다 — 다시 할 때 새 표로 돌려 써야 한다.
    await writeGraph(session, async (tx) => {
      const { redirects } = await readNamedMergeRedirects(tx, ontologyId);
      const key = redirectKey(redirects, entityKey);
      if (ontology) await moveRenamedCorrectionsOf(tx, ontologyId, ontology, [key]);
      if (key !== entityKey) {
        // 노드 락을 먼저 잡고 그 뒤의 값으로 판정한다(synonym-merge.ts 의 LOCK_AND_READ 와 같은 방식) — 락 없이 읽으면 읽은 뒤
        // 커밋된 다른 정정을 아래 SET 이 말없이 덮는다. 표시 속성은 바로 지운다(락은 커밋까지 남는다).
        const locked = await tx.run(
          'MATCH (n:Entity {key: $key}) WHERE n.ontologyId = $ontologyId '
            + 'SET n._mergeLock = true REMOVE n._mergeLock '
            + `RETURN $propertyName IN ${corrected} AND n[$propertyName] <> $value AS conflict`,
          { key, ontologyId: ontologyIdParam(ontologyId), propertyName, value: coerced },
        );
        if (locked.records[0]?.get('conflict') === true) throw new PropertyAlreadyCorrectedError(propertyName);
      }
      const result = await tx.run(
        'MATCH (n:Entity {key: $key}) WHERE n.ontologyId = $ontologyId '
          // 출처는 지금 값을 읽어 판단하므로 쓰기 락을 먼저 잡는다(WD-1864) — 안 그러면 그 사이 적재가 더한 항목을 지운다.
          + 'SET n._writeLock = true REMOVE n._writeLock '
          + `${dropChangedSources} `
          + `SET n += $props, n.correctedProperties = CASE WHEN $propertyName IN ${corrected} `
          + `THEN n.correctedProperties ELSE ${corrected} + $propertyName END, `
          // 빈 목록은 null 로 써서 속성을 만들지 않는다(WD-1912).
          + `n.correctedPropertyIds = CASE WHEN size(${refs}) = 0 THEN null ELSE ${refs} END `
          // 락을 기다리는 사이 병합이 노드를 지웠으면 SET 은 오류 없이 넘어가고 key 가 null 이 된다 — 세지 않아 실패로 알린다(WD-1832).
          + 'RETURN count(n.key) AS updated',
        { key, ontologyId: ontologyIdParam(ontologyId), props, propertyName, newRefs },
      );
      // 판정 기준은 "MATCH가 노드를 찾았는가"다. 정정값이 기존 값과 같아 실제 write가 없어도 성공이어야 한다.
      if (affectedCount(result, 'updated') === 0) {
        // 표를 읽은 뒤 커밋된 병합이면 처음부터 다시 해 존치 노드에 쓴다(WD-1913).
        await assertNotRedirected(tx, ontologyId, [key]);
        // 사유 문구에는 검수 항목이 쥔 입력 key 를 싣는다.
        throw new GraphTargetMissingError(
          `대상 엔티티가 그래프에 없어 속성을 정정할 수 없습니다(key=${entityKey}).`,
        );
      }
    });
  } finally {
    await session.close();
  }
}

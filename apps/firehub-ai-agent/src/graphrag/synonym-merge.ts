// HITL 승인된 근접쌍을 Neo4j에서 병합한다 — 이미 별도 노드로 적재된 두 엔티티의 관계를 재배선하고
// 중복 노드를 삭제한다(semantic-resolver.ts의 union-find는 노드 생성 "전" 메모리 병합이라 이 용도로 재사용 불가).
import { randomUUID } from 'node:crypto';
import { type Integer, type ManagedTransaction } from 'neo4j-driver';
import { getSession } from './neo4j-client.js';
import { WriteTargetGoneError, assertNoneGone, goneCountCypher, writeGraph } from './graph-write.js';
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';
import { EntityType, Ontology, entityTypeId } from './ontology.js';
import { collapseSpaces, entityKey } from './resolver.js';
import { safeAliasesCypher, safeStringListCypher, toStringList } from './aliases-cypher.js';
import { RESERVED_NODE_KEYS, userProps } from './reserved-node-keys.js';
import { correctedRefNameCypher } from './corrected-property-ids.js';
import { moveRenamedCorrectionsOf } from './corrected-rename.js';
import { pickCanonicalName } from './semantic-resolver.js';
import { PROPERTY_SOURCES_KEY, mergePropertySources, type PropertyNode } from './property-sources.js';
import { GraphTargetMissingError, affectedCount, assertEntityTypeDefined } from './graph-mutation-guard.js';
import { alreadyMerged, loadMergeRedirects } from './merge-redirects.js';

// node 는 속성 출처를 합치는 데 쓰는 속성·출처·정정 목록이다(WD-1864).
interface EntityRow { key: string; name: string; aliases: string[]; node: PropertyNode; }
// sourceChunkIds 는 속성이 없으면 null — 빈 목록(청크 없이 승인)과 구별해야 한다(WD-1832, unionChunksCypher).
// relationId: 원래 간선의 관계 id(neo4j INTEGER, 옛 간선이면 null) — 재배선한 새 간선에 복사한다.
interface RelRow { type: string; otherKey: string; sourceChunkIds: number[] | null; sourceDatasetIds: number[]; relationId: Integer | null; }

// keeper 의 다른 표기 목록 = keeper.aliases + loser 이름 + loser.aliases (WD-1668).
// 중복은 한 번만, keeper 자신의 이름과 같은 표기는 뺀다 — 이름이 곧 aliases 에 또 보이면 화면이 같은 말을 두 번 하게 된다.
// 비교는 collapseSpaces 한 모양(쓰기 경로 공통 기준)이며 대소문자는 구분한다.
function mergedAliases(keeper: EntityRow, loser: EntityRow): string[] {
  const keeperName = collapseSpaces(keeper.name);
  const all = [...keeper.aliases, loser.name, ...loser.aliases]
    .map(collapseSpaces)
    .filter((n) => n !== '' && n !== keeperName);
  return [...new Set(all)];
}

/**
 * entityType/nameA/nameB로 식별되는 두 엔티티 노드를 하나로 병합한다.
 * entityKey는 5-6부터 typeId 기반("<entity_type_id>:<정규화이름>")이라, entityType 문자열을
 * ontology로 typeId로 변환한 뒤에만 키를 계산할 수 있다(엔티티 타입 리네임에도 key가 안정적).
 * keeper(존치)/loser(삭제) 판정: semantic-resolver.ts의 pickCanonicalName과 동일한 규칙(긴 이름 우선,
 * 동률이면 localeCompare)을 사용한다 — 이 두 규칙이 어긋나면, 승인되어 삭제된 노드가 다음 적재 시
 * pickCanonicalName에 의해 canonical로 재선정되어 Neo4j에 다시 생성되는 버그가 발생한다(승인 병합이
 * 조용히 원복됨). 따라서 approval-time keeper는 반드시 향후 ingest가 수렴할 이름과 일치해야 한다.
 * 둘 중 하나라도 그래프에 아직 없으면(적재 전) 병합할 대상이 없다 — 예전에는 조용히 no-op했고 호출측이
 * 이를 성공으로 보고 검수 항목을 approved로 바꿔 병합 결정이 유실됐다(#310). 이제 실패로 전파한다.
 * 단, 두 이름이 이미 한 노드로 합쳐졌으면 그래프를 바꾸지 않고 성공한다(WD-1888) — 커밋 뒤 api 가 시간 초과로
 * 항목을 대기로 남겼을 때 다시 승인할 수 있어야 한다. 합쳐 없앤 이름이 다시 자기 노드로 생겼으면 실패한다.
 * startedAt 은 MERGE_TIME_LIMIT_MS 를 세기 시작하는 시각(요청을 받은 때)이다.
 *
 * 스코프 규약(근거는 verified-ontology-id.ts): 입구인 노드 조회에서 keyA/keyB 가 이 온톨로지 소속인지
 * 확인하고, 그 뒤 keeper/loser 는 그 결과에서만 나오므로 구성상 스코프 안이다 — entity-add 가 자기 노드에
 * 술어를 안 거는 것과 같은 이유다. 예외는 DETACH DELETE 한 곳: 되돌릴 수 없는 연산이라 술어를 한 번 더 건다.
 * 상대 끝점(o)은 호출자 통제 밖이라 반드시 술어가 필요하다.
 * 스코프 밖 키는 "없는 키"와 똑같이 GraphTargetMissingError 가 되어야 한다(갈리면 읽기 오라클이 된다).
 */
export async function mergeEntities(
  ontology: Ontology, ontologyId: VerifiedOntologyId, entityType: EntityType, nameA: string, nameB: string,
  startedAt = Date.now(),
): Promise<void> {
  // WD-429: 대기 중에 타입 이름이 바뀌었거나 삭제된 항목은 일반 Error(→ 502)가 아니라 사유가 담긴 409 로 거절한다.
  assertEntityTypeDefined(ontology, entityType);
  const typeId = entityTypeId(ontology, entityType);
  const keyA = entityKey(typeId, nameA);
  const keyB = entityKey(typeId, nameB);

  // 아래 모든 질의가 같은 값을 재사용한다(INTEGER 바인딩 근거는 ontologyIdParam 참고).
  const ontologyIdInt = ontologyIdParam(ontologyId);
  const session = getSession();
  try {
    if (keyA === keyB) {
      // 이미 같은 키(정규화 후 동일 이름) — 재배선/삭제할 것은 없다. 다만 "병합 불필요"와 "병합 대상이
      // 아예 없음"은 다르다(#316): 그 노드조차 그래프에 없으면 예전에는 조용히 성공으로 보고돼 검수 항목이
      // approved로 바뀌고 병합 결정이 유실됐다. 존재를 확인한 뒤에만 no-op 성공으로 처리한다.
      const sameKeyRes = await session.run(
        'MATCH (n:Entity {key: $key}) WHERE n.ontologyId = $ontologyId RETURN count(n) AS matched',
        { key: keyA, ontologyId: ontologyIdInt },
      );
      if (affectedCount(sameKeyRes, 'matched') === 0) {
        throw targetMissing(nameA);
      }
      return;
    }

    // 읽기 → 재배선 → 옮기기 → 삭제를 한 트랜잭션으로 묶는다(WD-1832) — 중간에 커밋하면 그 사이의 정리·병합이 노드나 별칭을
    // 잃게 한다. 겹친 쓰기로 실패하면 콜백을 처음부터 다시 하므로(writeGraph), 콜백은 바깥 상태를 바꾸지 않는다.
    await writeGraph(session, async (tx) => {
      // 정정값과 속성 출처를 이름으로 견주므로, 이름이 바뀐 속성의 정정값을 먼저 지금 이름으로 옮긴다(WD-1912).
      await moveRenamedCorrectionsOf(tx, ontologyId, ontology, [keyA, keyB]);
      // 락을 먼저 잡고 그 뒤의 값을 읽는다.
      const nodeRes = await tx.run(LOCK_AND_READ, { keyA, keyB, ontologyId: ontologyIdInt });
      const nodes = new Map<string, EntityRow>();
      for (const r of nodeRes.records) {
        const props = r.get('props');
        nodes.set(r.get('key'), {
          key: r.get('key'), name: r.get('name') ?? '', aliases: toStringList(r.get('aliases')),
          node: {
            props: userProps(props), sources: toStringList(props?.[PROPERTY_SOURCES_KEY]),
            corrected: toStringList(props?.correctedProperties),
          },
        });
      }
      const a = nodes.get(keyA);
      const b = nodes.get(keyB);
      // 둘 중 하나가 그래프에 없음 — 병합할 수 없으므로 승인을 실패시켜 항목을 pending으로 남긴다.
      // 단, 앞선 승인(또는 커밋 응답이 끊겨 드라이버가 다시 한 콜백)이 이미 합쳤으면 바꿀 것 없이 성공이다(WD-1888).
      if (!a || !b) {
        if (alreadyMerged(await loadMergeRedirects(ontologyId), keyA, keyB, nodes)) return;
        throw targetMissing(!a ? nameA : nameB);
      }

      const canonicalName = pickCanonicalName([nameA, nameB]);
      const keeperKey = entityKey(typeId, canonicalName);
      const [keeper, loser] = keeperKey === keyA ? [a, b] : [b, a];

      await reconnectRelations(tx, ontologyIdInt, loser.key, keeper.key, 'out');
      await reconnectRelations(tx, ontologyIdInt, loser.key, keeper.key, 'in');

      // aliases 도 같은 SET 에서 쓴다(WD-1668) — 지워지는 쪽 표기가 keeper 의 「다른 표기」로 남아야 이름이 흔적 없이 사라지지 않는다.
      // 비면 null 을 써서 속성 자체를 만들지 않는다(그래프 응답에서 aliases 키가 없는 것과 같은 의미).
      const aliases = mergedAliases(keeper, loser);
      // 속성 출처는 값을 옮기기 전(락을 잡고 읽은 값)을 기준으로 합친다(WD-1864) — 옮긴 뒤에는 존치 노드의 옛 값을 알 수 없다.
      const sources = mergePropertySources(keeper.node, loser.node);
      // mergeRevision 은 병합마다 새 값이다(WD-1832) — 정리(table-cleanup)가 후보를 찾은 뒤 병합이 끼었는지 안다. 별칭은 같은 이름을
      // 다시 합치면 그대로라 표시로 쓸 수 없다.
      // 출처와 검수 정정도 여기서 옮긴다(WD-1832, CARRY_SOURCES·CARRY_CORRECTED) — 지워지는 노드의 값을 읽으므로 삭제보다 앞이어야 한다.
      await tx.run(
        'MATCH (k:Entity {key: $keeperKey}), (l:Entity {key: $loserKey}) '
          + 'WHERE k.ontologyId = $ontologyId AND l.ontologyId = $ontologyId '
          + `${CARRY_SOURCES} ${CARRY_CORRECTED} SET k.aliases = $aliases, k.mergeRevision = $mergeRevision, `
          + `k.${PROPERTY_SOURCES_KEY} = $sources`,
        {
          keeperKey: keeper.key, loserKey: loser.key, ontologyId: ontologyIdInt, reserved: [...RESERVED_NODE_KEYS],
          aliases: aliases.length > 0 ? aliases : null, mergeRevision: randomUUID(),
          sources: sources.length > 0 ? sources : null,
        },
      );
      // 유일하게 술어를 중복으로 거는 곳 — 삭제는 되돌릴 수 없다(위 jsdoc 참고).
      await tx.run(
        'MATCH (l:Entity {key: $loserKey}) WHERE l.ontologyId = $ontologyId DETACH DELETE l',
        { loserKey: loser.key, ontologyId: ontologyIdInt },
      );
      if (Date.now() - startedAt > MERGE_TIME_LIMIT_MS) {
        throw new Error('다른 그래프 쓰기를 기다리다 시간이 넘어 동의어 병합을 되돌렸습니다.');
      }
    });
  } finally {
    await session.close();
  }
}

// 병합 대상이 없어 승인을 거절하는 오류.
function targetMissing(name: string): GraphTargetMissingError {
  return new GraphTargetMissingError(`병합할 엔티티가 그래프에 없어 동의어를 병합할 수 없습니다(${name}).`);
}

// 병합 하나에 쓸 수 있는 시간(ms). api 는 30초를 기다린 뒤 실패로 보고 항목을 대기로 남긴다 — 그 뒤에 커밋되면 지워진 노드를
// 다시 승인하게 되므로, 락 대기·재시도로 이 시간을 넘겼으면 커밋하지 않고 되돌린다.
const MERGE_TIME_LIMIT_MS = 25_000;

// 두 노드의 쓰기 락을 key 순서로 잡고(병합끼리의 교착을 줄인다) 그 뒤의 이름·별칭(WD-1832)과 속성·속성 출처·정정 목록(WD-1864)을 읽는다 — 읽은 뒤 잡으면 그 사이에
// 들어온 별칭·정정·출처가 유실된다. 표시 속성은 바로 지운다(락은 커밋까지 남는다).
const LOCK_AND_READ =
  'MATCH (n:Entity) WHERE n.key IN [$keyA, $keyB] AND n.ontologyId = $ontologyId '
  + 'WITH n ORDER BY n.key SET n._mergeLock = true REMOVE n._mergeLock '
  + 'RETURN n.key AS key, n.name AS name, ' + safeAliasesCypher('n') + ' AS aliases, properties(n) AS props';

// 두 출처 목록의 중복 없는 합집합 식.
function unionCypher(a: string, b: string): string {
  return `coalesce(${a}, []) + [v IN coalesce(${b}, []) WHERE NOT v IN coalesce(${a}, [])]`;
}
// 청크 출처: 양쪽 다 속성이 없으면 null(만들지 않는다), 한쪽이라도 있으면(빈 목록 포함) 목록을 남긴다(WD-1832). 정리는 속성이 있으면
// 문서·검수 승인 출처로 본다 — 표 전용 항목에 []를 만들면 영영 안 지워지고, 청크 없이 승인된 쪽의 []를 잃으면 지워진다.
function unionChunksCypher(a: string, b: string): string {
  return `CASE WHEN ${a} IS NULL AND ${b} IS NULL THEN null ELSE ${unionCypher(a, b)} END`;
}
// 표 출처: 합친 것이 비면 null 을 써서 원래 없던 속성을 만들지 않는다(WD-1832).
function unionDatasetsCypher(a: string, b: string): string {
  return `CASE WHEN size(coalesce(${a}, []) + coalesce(${b}, [])) = 0 THEN null ELSE ${unionCypher(a, b)} END`;
}

// 두 노드의 출처를 합친다(WD-1832). 락을 잡은 뒤의 값으로 합친다 — 앞서 읽어 둔 값을 쓰면 병합 도중 다른 투영이 더한 출처를 지우고,
// 「사라진 것 정리」가 그 노드를 다른 출처가 없는 것으로 보고 지운다.
const CARRY_SOURCES =
  `SET k.sourceChunkIds = ${unionChunksCypher('k.sourceChunkIds', 'l.sourceChunkIds')}, `
  + `k.sourceDatasetIds = ${unionDatasetsCypher('k.sourceDatasetIds', 'l.sourceDatasetIds')}`;

// 지워지는 노드(l)의 검수 정정을 존치 노드(k)로 옮긴다(WD-1832). 지워진 이름의 표 행은 이후 k 에 적재되므로,
// 옮기지 않으면 사람이 정정한 값이 표 값으로 되돌아간다.
// - 옮기는 것은 l 의 correctedProperties 에 있고 값이 있는 속성뿐이다(예약 속성명 제외).
// - k 도 정정한 속성은 k 의 값이 이기고, k 의 정정하지 않은 값은 옮긴 정정값이 덮는다.
// - 목록은 중복 없는 합집합이며 비면 null(속성 없음). 배열이 아닌 옛 값은 빈 목록으로 본다.
// - 속성 id 항목(correctedPropertyIds, WD-1912)도 따라간다: k 의 항목이 이기고, k 에 항목이 없는 이름은 l 의 항목을 쓴다.
const CARRY_CORRECTED =
  `WITH k, l, [p IN ${safeStringListCypher('k', 'correctedProperties')} WHERE NOT p IN $reserved] AS own, `
  + `[p IN ${safeStringListCypher('l', 'correctedProperties')} WHERE NOT p IN $reserved AND l[p] IS NOT NULL] AS moved `
  + 'FOREACH (p IN [x IN moved WHERE NOT x IN own OR k[x] IS NULL] | SET k[p] = l[p]) '
  // 두 목록을 고쳐 쓰기 전에 항목을 고른다 — own·moved 가 아직 살아 있는 자리다.
  + `WITH k, l, own, moved, [r IN ${safeStringListCypher('k', 'correctedPropertyIds')} WHERE ${correctedRefNameCypher('r')} IN own] AS kept `
  + `WITH k, own, moved, kept + [r IN ${safeStringListCypher('l', 'correctedPropertyIds')} WHERE ${correctedRefNameCypher('r')} IN moved `
  + `AND NOT ${correctedRefNameCypher('r')} IN [x IN kept | ${correctedRefNameCypher('x')}]] AS refs `
  + 'SET k.correctedPropertyIds = CASE WHEN size(refs) = 0 THEN null ELSE refs END '
  + 'WITH k, reduce(acc = [], x IN own + moved | CASE WHEN x IN acc THEN acc ELSE acc + x END) AS corrected '
  + 'SET k.correctedProperties = CASE WHEN size(corrected) = 0 THEN null ELSE corrected END WITH k';

// 재배선한 간선에 원래 간선의 출처를 더한다.
const ACCUMULATE_CHUNKS = `SET x.sourceChunkIds = ${unionChunksCypher('x.sourceChunkIds', 'rel.sourceChunkIds')}`;
const ACCUMULATE_DATASETS = `SET x.sourceDatasetIds = ${unionDatasetsCypher('x.sourceDatasetIds', 'rel.sourceDatasetIds')}`;

// 원래 간선의 relationId 를 새 간선에 복사한다. 새(keeper 쪽) 간선이 이미 relationId 를 가졌으면 그 값을 지키고
// (coalesce 의 첫 인자), 없을 때만 원래 값을 채운다 — 재배선이 이미 맞춰진 간선의 id 를 덮어쓰지 않게.
const COPY_RELATION_ID = 'SET x.relationId = coalesce(x.relationId, rel.relationId)';

// 새 간선에 ontologyId 를 스탬프한다(loader·entity-add 와 같은 last-write-wins 관용구). 빠뜨리면 간선 맞추기
// (relation-reconcile)가 전부 `x.ontologyId = $ontologyId` 로 걸러 이 간선에 닿지 못해, 관계를 지워도 재배선된 간선이
// 영영 남는다 — 그래프 읽기는 끝점 노드의 ontologyId 로 걸러 계속 보여 주므로 사용자 눈에는 안 지워진 채 남는다.
const STAMP_ONTOLOGY_ID = 'SET x.ontologyId = $ontologyId';

// loser의 관계(direction 방향)를 잠그고 조회해 keeper로 재배선한다. 두 이름 사이의 관계(상대가 keeper)는 제외한다 — 옮기면 자기 자신을 가리킨다.
// loser 가 원래부터 자기 자신을 가리키던 관계는 데이터가 말한 것이라 keeper 의 자기 관계로 옮긴다(redirectGraph 와 같은 규칙, WD-1888).
// 이 관계는 두 방향 모두에서 보이므로 'out' 에서만 옮긴다.
//
// 방향별로 다른 것은 화살표뿐이라 패턴 조각만 갈라 쓴다 — 예전에는 질의 네 벌이 통째로 복제돼 있어,
// 한쪽만 고치면 반대 방향이 조용히 어긋났다.
//
// 상대 끝점(o)에만 ontologyId 술어를 건다: o 를 열어두면 남의 온톨로지 노드의 key 가 조회 결과로
// 흘러나오고(읽기 누수), 그 키로 keeper 에 엣지가 새로 그어진다(쓰기 누수). loser/keeper 는 호출부의
// 노드 조회가 이미 스코프로 걸러낸 값이다. ontologyId 는 이미 INTEGER 로 감싼 값을 받는다.
async function reconnectRelations(
  tx: ManagedTransaction, ontologyId: Integer,
  loserKey: string, keeperKey: string, direction: 'out' | 'in',
): Promise<void> {
  const loserPattern = direction === 'out'
    ? '(l:Entity {key: $loserKey})-[r:REL]->(o:Entity)'
    : '(o:Entity)-[r:REL]->(l:Entity {key: $loserKey})';
  // 관계 락을 먼저 잡고 그 뒤의 값을 읽는다(WD-1888) — 관계가 많은 노드는 승인이 노드 락 없이 관계에 근거를 커밋할 수 있어,
  // 먼저 읽으면 그 근거가 노드 삭제와 함께 사라진다. 상대 key, 관계 type 순으로 잠가 병합끼리의 교착을 줄인다.
  const res = await tx.run(
    `MATCH ${loserPattern} WHERE o.key <> $keeperKey AND o.ontologyId = $ontologyId `
      + (direction === 'in' ? 'AND o.key <> $loserKey ' : '')
      + 'WITH r, o ORDER BY o.key, r.type SET r._mergeLock = true REMOVE r._mergeLock '
      + 'RETURN r.type AS type, o.key AS otherKey, r.sourceChunkIds AS sourceChunkIds, '
      + 'coalesce(r.sourceDatasetIds, []) AS sourceDatasetIds, r.relationId AS relationId',
    { loserKey, keeperKey, ontologyId },
  );
  // Cypher의 WHERE o.key <> $keeperKey로 두 이름 사이의 관계는 이미 걸러지지만, 방어적으로 한 번 더 제외한다.
  const rels: RelRow[] = res.records
    .map((r) => ({
      type: r.get('type'), otherKey: r.get('otherKey'), sourceChunkIds: r.get('sourceChunkIds'),
      sourceDatasetIds: r.get('sourceDatasetIds'), relationId: r.get('relationId') ?? null,
    }))
    .filter((r: RelRow) => r.otherKey !== keeperKey)
    .map((r) => (r.otherKey === loserKey ? { ...r, otherKey: keeperKey } : r));
  // 락을 기다리는 사이 지워진 관계는 type 이 null 로 읽힌다 — 옮기면 지운 것이 되살아나므로 병합을 처음부터 다시 한다(WD-1888).
  if (rels.some((r) => r.type === null)) throw new WriteTargetGoneError('옮기려던 관계가 다른 그래프 쓰기로 지워졌습니다.');

  const keeperPattern = direction === 'out'
    ? '(k)-[x:REL {type: rel.type}]->(o)'
    : '(o)-[x:REL {type: rel.type}]->(k)';
  if (rels.length === 0) return;
  // 관계가 많은 노드도 두 노드의 락을 오래 쥐지 않게 한 번에 보낸다(WD-1832).
  const moved = await tx.run(
    'UNWIND $rels AS rel MATCH (k:Entity {key: $keeperKey}), (o:Entity {key: rel.otherKey}) '
      + `WHERE o.ontologyId = $ontologyId MERGE ${keeperPattern} ${COPY_RELATION_ID} ${STAMP_ONTOLOGY_ID} ${ACCUMULATE_CHUNKS} ${ACCUMULATE_DATASETS} `
      + `RETURN ${goneCountCypher('x.type')}`,
    { keeperKey, ontologyId, rels },
  );
  // 존치 쪽에 있던 관계가 그사이 정리로 지워졌으면 옮긴 것이 사라졌으므로 병합을 처음부터 다시 한다(WD-1832).
  assertNoneGone(moved, '관계');
}

// 일회성 정리(WD-1864): 검증(WD-1860) 전에 그래프에 저장된 「2024-13-45」 같은 없는 날짜를 지운다.
// 온톨로지가 날짜로 정의한 속성만 지운다. 표 출처가 있는 노드(표가 말했을 수 있다)와 사람이 정정한 속성은 남긴다.
// 지운 값은 되돌릴 수 없으므로 기본은 미리보기이고, --apply 를 붙였을 때만 지운다. 여러 번 돌려도 된다.
//
// 환경변수: INTERNAL_SERVICE_TOKEN, MIGRATION_USER_ID, MIGRATION_ONTOLOGY_ID(온톨로지마다 한 번씩 실행),
//   MIGRATION_TENANT_ID(사용자가 워크스페이스 둘 이상이면 필수), API_BASE_URL, NEO4J_URI·NEO4J_USER·NEO4J_PASSWORD
// 실행(소스):      cd apps/firehub-ai-agent && npx tsx src/graphrag/clean-impossible-dates.ts [--apply]
// 실행(빌드 결과): cd apps/firehub-ai-agent && node dist/graphrag/clean-impossible-dates.js [--apply]
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { isValidTenantId } from '../agent/tenant-paths.js';
import { FireHubApiClient } from '../mcp/api-client.js';
import { closeDriver, getSession } from './neo4j-client.js';
import { resolveOntologyById } from './ontology-source.js';
import type { Ontology } from './ontology.js';
import { type PrunableNode, pruneProperties, toPrunableNode } from './property-cleanup.js';
import { isImpossibleDate } from './property-normalizer.js';
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';

/** 지울 대상 하나 — 노드의 날짜 속성과 거기 저장된 없는 날짜. */
export interface ImpossibleDate { key: string; name: string; property: string; value: string }

// 이 날짜 속성의 값을 지워도 되는가 — 찾을 때와 지울 때(잠근 뒤의 값)가 같은 조건을 쓴다.
function isCleanable(node: PrunableNode, property: string): boolean {
  return !node.hasTableSource && !node.corrected.includes(property) && isImpossibleDate(node.props[property]);
}

/** 이 온톨로지의 노드에서 지울 수 있는 없는 날짜를 찾는다. 날짜 속성인지는 노드의 타입 정의로 본다. 읽기만 한다. */
export async function findImpossibleDates(ontology: Ontology, ontologyId: VerifiedOntologyId): Promise<ImpossibleDate[]> {
  const dateProperties = new Map<string, string[]>(ontology.entities.map((e) => [
    e.type, (e.properties ?? []).filter((p) => p.dataType === 'date').map((p) => p.name),
  ]));
  const session = getSession();
  try {
    const result = await session.run(
      'MATCH (n:Entity) WHERE n.ontologyId = $ontologyId AND n.type IN $types '
        + 'RETURN n.key AS key, n.name AS name, n.type AS type, properties(n) AS props ORDER BY key',
      {
        ontologyId: ontologyIdParam(ontologyId),
        types: [...dateProperties].filter(([, names]) => names.length > 0).map(([type]) => type),
      },
    );
    return result.records.flatMap((r) => {
      const node = toPrunableNode(r.get('key'), r.get('type'), r.get('props'));
      return dateProperties.get(node.type)!
        .filter((property) => isCleanable(node, property))
        .map((property) => ({ key: node.key, name: r.get('name'), property, value: String(node.props[property]) }));
    });
  } finally {
    await session.close();
  }
}

/**
 * 찾은 값을 지우고 지운 속성 수를 돌려준다. 노드를 잠근 뒤의 값으로 다시 판단하므로,
 * 찾은 뒤 고쳐졌거나 정정됐거나 표 출처가 붙은 값은 남는다.
 */
export async function cleanImpossibleDates(ontologyId: VerifiedOntologyId, found: ImpossibleDate[]): Promise<number> {
  const byKey = new Map<string, string[]>();
  for (const { key, property } of found) byKey.set(key, [...(byKey.get(key) ?? []), property]);
  return pruneProperties(ontologyId, [...byKey.keys()], (node, requested) => ({
    dropSources: () => false,
    dropProperties: requested.flatMap((key) => byKey.get(key)!).filter((property) => isCleanable(node, property)),
  }));
}

/**
 * 찾은 값을 apply 일 때만 지우고, 알릴 줄들을 돌려준다. apply 가 아니면 그래프를 건드리지 않는다.
 * 지운 수가 찾은 수와 다르면(그사이 고쳐졌거나 정정됐거나 표 출처가 붙었거나 노드가 합쳐짐) 다시 확인하라고 알린다.
 */
export async function runCleanup(ontologyId: VerifiedOntologyId, found: ImpossibleDate[], apply: boolean): Promise<string[]> {
  if (found.length === 0) return ['지울 날짜가 없습니다'];
  if (!apply) return [`지울 속성 ${found.length}건 — 지우려면 --apply 를 붙여 다시 실행하세요`];
  const removed = await cleanImpossibleDates(ontologyId, found);
  const lines = [`속성 ${removed}건을 지웠습니다`];
  if (removed !== found.length) {
    lines.push(`찾은 ${found.length}건과 수가 다릅니다 — 그사이 값이 바뀌었거나 노드가 합쳐졌을 수 있으니 다시 미리보기로 확인하세요`);
  }
  return lines;
}

// 환경변수로 대상을 정해 찾고, --apply 면 지운다. 환경변수는 migrate-entity-keys-to-id.ts 와 같다.
async function main() {
  const apply = process.argv.includes('--apply');
  const apiBaseUrl = process.env.API_BASE_URL ?? 'http://localhost:5010/api/v1';
  const internalToken = process.env.INTERNAL_SERVICE_TOKEN;
  const userId = Number(process.env.MIGRATION_USER_ID ?? '0');
  const ontologyId = Number(process.env.MIGRATION_ONTOLOGY_ID ?? '0');
  if (!internalToken) throw new Error('INTERNAL_SERVICE_TOKEN 환경변수가 필요합니다.');
  if (!userId) throw new Error('MIGRATION_USER_ID 환경변수(dataset:read 권한을 가진 사용자 id)가 필요합니다.');
  if (!ontologyId) throw new Error('MIGRATION_ONTOLOGY_ID 환경변수(대상 온톨로지 id)가 필요합니다.');
  const tenantRaw = process.env.MIGRATION_TENANT_ID;
  const tenantId = tenantRaw ? Number(tenantRaw) : undefined;
  if (tenantRaw && !isValidTenantId(tenantId)) {
    throw new Error(`MIGRATION_TENANT_ID 는 양의 정수여야 합니다: ${tenantRaw}`);
  }

  // 소유권 확인(RLS)을 거쳐 읽는다 — Neo4j 는 전 테넌트가 함께 쓰므로 남의 온톨로지는 여기서 실패해야 한다.
  const apiClient = new FireHubApiClient(apiBaseUrl, internalToken, userId, tenantId);
  const resolved = await resolveOntologyById(apiClient, ontologyId);
  try {
    const found = await findImpossibleDates(resolved.ontology, resolved.ontologyId);
    for (const { name, key, property, value } of found) console.log(`${name}(${key}) · ${property} = ${value}`);
    for (const line of await runCleanup(resolved.ontologyId, found, apply)) console.log(line);
  } finally {
    await closeDriver();
  }
}

// 직접 실행했을 때만 돈다 — 테스트가 함수를 import 할 때는 아무것도 하지 않는다.
if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

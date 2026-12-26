// 표 투영 실행 관리(WD-1833) — api 워커가 「필요한 것 요청 → 답」으로 몰고 가는 투영.
// projectTableDataset 은 그대로 돌리고, 행·매핑·온톨로지를 읽을 자리에서 멈춰 api 에 요청을 돌려준 뒤 답이 오면 이어 간다.
// 실행 상태는 메모리에만 있다(ai-agent 한 대 전제) — 재시작하면 api 가 404 를 받고 처음부터 다시 한다.
import { randomUUID } from 'node:crypto';
import { Neo4jError } from 'neo4j-driver';
import { bootstrapConstraints } from './neo4j-client.js';
import { ontologyFromSystemRun, type SystemOntologyDocument } from './ontology-source.js';
import type { Ontology } from './ontology.js';
import { projectTableDataset, RunStoppedError, type DatasetMapping, type ProjectionSummary } from './table-projection.js';
import { tableProjectionDeps } from './table-projection-deps.js';
import type { VerifiedOntologyId } from './verified-ontology-id.js';

/** 요청 하나가 다음 요청·결과를 기다리는 최대 시간 — 넘으면 'working'(api 의 호출 제한 30초보다 짧게). */
const WAIT_MS = 15_000;
/** api 가 이 시간 동안 부르지 않으면 실행을 버린다(끝난 실행의 결과도 이때까지만 읽힌다). */
const IDLE_MS = 90_000;

type Need = { need: 'rows'; page: number } | { need: 'mapping' } | { need: 'ontology' };
/** 투영을 어떻게 닫을지 — 채팅 임대의 끝내기도 같은 값을 쓴다. */
export type ProjectionOutcome = 'SUCCESS' | 'RETRY' | 'FAILED';
type Final =
  | { state: 'done'; summary: ProjectionSummary; outcome: ProjectionOutcome; reason?: string }
  | { state: 'failed'; message: string };
export type ProjectionReply =
  { progress: number; rowsDone: number } & (({ state: 'need' } & Need) | { state: 'working' } | Final);

export type ProjectionAnswer =
  | { kind: 'rows'; page: number; rows: Record<string, unknown>[]; hasMore: boolean }
  | { kind: 'mapping'; mapping: DatasetMapping | null }
  | { kind: 'ontology'; ontology: SystemOntologyDocument };

export interface ProjectionInput {
  datasetId: number; mapping: DatasetMapping; ontology: SystemOntologyDocument;
  /** 이 데이터셋이 그래프에 썼던 온톨로지 전부(지금 것 포함, WD-1880) — 없으면 앞 온톨로지를 보지 않는다. */
  graphOntologyIds?: number[];
}

/** 모르는 runId 이거나 다른 테넌트의 실행 — 404. */
export class RunNotFoundError extends Error {}
/** 지금 요청한 것과 다른 답 — 409. */
export class AnswerMismatchError extends Error {}
/** 취소된 실행이 무언가를 더 읽거나 쓰려 할 때 던진다. */
class RunCancelledError extends RunStoppedError {
  constructor() { super('표 투영 실행이 취소되었습니다.'); }
}

/** 답을 기다리는 요청 하나 — 투영은 순서대로 읽으므로 동시에 둘 이상 생기지 않는다. */
interface Pending { need: Need; resolve(value: unknown): void; reject(err: Error): void }

class ProjectionRun {
  readonly id = randomUUID();
  /** 행 쪽을 다 쓸 때·확인 읽기 쪽을 받을 때·정리 묶음을 찾거나 지울 때 는다 — api 가 멈춤을 알아채는 값. */
  progress = 0;
  rowsDone = 0;
  cancelled = false;
  idleTimer?: NodeJS.Timeout;
  /** 실행이 완전히 멈추면(성공·실패·취소) 끝난다. 거부되지 않는다. */
  done: Promise<void> = Promise.resolve();
  private pending?: Pending;
  private result?: Final;
  private readonly waiters = new Set<() => void>();

  constructor(
    readonly tenantId: number, readonly datasetId: number, private readonly ontologyId: VerifiedOntologyId,
    private readonly graphOntologyIds?: readonly number[],
  ) {}

  /** 취소 — 기다리던 요청과 그 뒤의 모든 요청을 거부해, 오류 경로의 맞추기까지 곧바로 끝나게 한다. */
  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    const waiting = this.pending;
    this.pending = undefined;
    waiting?.reject(new RunCancelledError());
    this.finish({ state: 'failed', message: new RunCancelledError().message });
  }

  private assertActive(): void {
    if (this.cancelled) throw new RunCancelledError();
  }

  /** 결과는 처음 것만 남긴다(취소 뒤 투영이 끝나도 덮지 않는다). */
  private finish(result: Final): void {
    this.result ??= result;
    this.wake();
  }

  private wake(): void {
    for (const waiter of [...this.waiters]) waiter();
  }

  private ask(need: Need): Promise<unknown> {
    if (this.cancelled) return Promise.reject(new RunCancelledError());
    return new Promise((resolve, reject) => {
      this.pending = { need, resolve, reject };
      this.wake();
    });
  }

  /** api 의 답을 기다리던 요청에 넘긴다. 검증에 실패하면 요청은 그대로 남는다. 끝난 실행이면 답은 버린다. */
  answer(answer: ProjectionAnswer): void {
    if (this.result) return;
    const waiting = this.pending;
    if (!waiting || waiting.need.need !== answer.kind
      || (waiting.need.need === 'rows' && answer.kind === 'rows' && waiting.need.page !== answer.page)) {
      throw new AnswerMismatchError('지금 요청한 것과 다른 답입니다.');
    }
    let value: unknown;
    if (answer.kind === 'rows') value = answer;
    else if (answer.kind === 'mapping') value = answer.mapping;
    else value = ontologyFromSystemRun(answer.ontology, this.ontologyId).ontology;
    this.pending = undefined;
    waiting.resolve(value);
  }

  /** 다음 요청이나 결과가 생길 때까지 waitMs 만큼 기다려 지금 상태를 돌려준다. */
  async reply(waitMs: number): Promise<ProjectionReply> {
    if (!this.result && !this.pending) {
      await new Promise<void>((resolve) => {
        const waiter = () => {
          clearTimeout(timer);
          this.waiters.delete(waiter);
          resolve();
        };
        const timer = setTimeout(waiter, waitMs);
        timer.unref?.();
        this.waiters.add(waiter);
      });
    }
    const counts = { progress: this.progress, rowsDone: this.rowsDone };
    if (this.result) return { ...counts, ...this.result };
    if (this.pending) return { ...counts, state: 'need', ...this.pending.need };
    return { ...counts, state: 'working' };
  }

  /** 투영을 끝까지 돌리고 결과를 남긴다. */
  async execute(ontology: Ontology, mapping: DatasetMapping): Promise<void> {
    try {
      this.assertActive();
      await bootstrapConstraints();
      const deps = tableProjectionDeps(this.ontologyId, this.datasetId, {
        // 쪽 크기는 api 가 정한다(본문이 크면 줄인다) — 여기서는 hasMore 만 본다.
        fetchRows: async (_datasetId, page) => {
          const answer = await this.ask({ need: 'rows', page }) as Extract<ProjectionAnswer, { kind: 'rows' }>;
          return { rows: answer.rows, totalPages: answer.hasMore ? page + 2 : page + 1 };
        },
        refetchOntology: () => this.ask({ need: 'ontology' }) as Promise<Ontology>,
        readMapping: () => this.ask({ need: 'mapping' }) as Promise<DatasetMapping | null>,
      }, {
        // 버려진 실행이 새 실행과 겹쳐 쓰지 않게 취소를 확인한다.
        assertActive: () => this.assertActive(),
        beforeDelete: () => this.assertActive(),
        progressed: (rows = 0) => {
          this.progress += 1;
          this.rowsDone += rows;
        },
      }, this.graphOntologyIds);
      const summary = await projectTableDataset(deps, this.datasetId, ontology, this.ontologyId, mapping.spec);
      this.finish({ state: 'done', summary, ...judgeProjection(summary) });
    } catch (err) {
      if (!this.cancelled) console.error(`[table-projection] 반영 실패(datasetId=${this.datasetId}): ${causeForLog(err)}`);
      this.finish({ state: 'failed', message: failureMessage(err) });
    }
  }
}

/** 요약에서 api 가 작업을 어떻게 닫을지 정한다 — 실패는 물러났다 다시, RETRY 는 곧 다시 돈다. 채팅 투영의 임대 끝내기도 같은 규칙을 쓴다. */
export function judgeProjection({ cleanup, reconciled }: ProjectionSummary): { outcome: ProjectionOutcome; reason?: string } {
  if (cleanup.failed) return { outcome: 'FAILED', reason: '사라진 노드·관계나 비운 칸의 옛 값을 정리하지 못했습니다.' };
  if (reconciled.failed) return { outcome: 'FAILED', reason: '바뀐 지식 모델에 그래프를 맞추지 못했습니다.' };
  if (cleanup.skipped === 'rows_changed') return { outcome: 'RETRY', reason: '반영하는 동안 표가 바뀌었습니다.' };
  if (cleanup.skipped === 'mapping_changed') return { outcome: 'RETRY', reason: '반영하는 동안 매핑이 바뀌었습니다.' };
  if (cleanup.skipped === 'ontology_changed') return { outcome: 'RETRY', reason: '반영하는 동안 지식 모델이 바뀌었습니다.' };
  if (cleanup.mergeSkipped) return { outcome: 'RETRY', reason: '정리하는 동안 다른 이름이 합쳐졌습니다.' };
  return { outcome: 'SUCCESS' };
}

const GRAPH_STORE_FAILURE = '그래프 저장소 오류로 반영하지 못했습니다.';

/** 그래프 저장소 밖의 오류 문구 — 예외 원문에는 행 값·내부 주소가 섞일 수 있어 싣지 않는다. */
export const PROJECTION_FAILURE = '그래프에 반영하지 못했습니다.';

/** 화면에 남는 실패 문구(채팅 투영도 쓴다) — 정해 둔 문구만 쓴다. 원인은 서버 로그(causeForLog)에 남는다. */
export function failureMessage(err: unknown): string {
  return err instanceof Neo4jError ? GRAPH_STORE_FAILURE : PROJECTION_FAILURE;
}

/**
 * 로그에 남길 원인 — 오류 메시지에는 행 값이 섞일 수 있어(예: Neo4j 제약 위반) 싣지 않고, 종류·오류 코드·HTTP 상태·호출 위치만 남긴다.
 * 감싼 오류(예: PropertyPruneError)는 안쪽 cause 도 같은 방식으로 잇는다 — 바깥만 남기면 Neo4j 오류 코드를 알 수 없다. depth 는 순환을 끊는다.
 */
export function causeForLog(err: unknown, depth = 0): string {
  if (!(err instanceof Error)) return typeof err;
  const { code, status } = err as { code?: unknown; status?: unknown };
  const frames = (err.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line));
  return [
    `${err.constructor.name}${code ? ` code=${String(code)}` : ''}${status ? ` status=${String(status)}` : ''}`,
    ...frames,
    ...(err.cause !== undefined && depth < 3 ? [`cause: ${causeForLog(err.cause, depth + 1)}`] : []),
  ].join('\n');
}

/** 메모리에서 데이터셋을 가리키는 키 — 데이터셋 번호만으로는 테넌트가 섞인다. */
export const datasetKey = (tenantId: number, datasetId: number): string => `${tenantId}:${datasetId}`;

/** 메모리의 실행 목록. 같은 (테넌트, 데이터셋)의 실행은 한 번에 하나만 돈다. */
export class TableProjectionRuns {
  /** api 가 읽을 수 있는 실행(끝난 것 포함). */
  private readonly runs = new Map<string, ProjectionRun>();
  /** 데이터셋별 가장 최근 실행 — 버린 뒤에도 완전히 멈출 때까지 남겨, 다음 실행이 기다리게 한다. */
  private readonly latest = new Map<string, ProjectionRun>();

  /** 읽을 수 있는 실행 수. */
  get size(): number { return this.runs.size; }
  /** 아직 멈추지 않은 실행이 있는 데이터셋 수. */
  get activeDatasets(): number { return this.latest.size; }

  /** 새 실행을 시작하고 첫 답을 돌려준다. 문서 id 가 매핑과 다르면 SystemOntologyRejectedError. */
  async start(tenantId: number, input: ProjectionInput): Promise<{ runId: string; reply: ProjectionReply }> {
    const { datasetId, mapping } = input;
    const { ontology, ontologyId } = ontologyFromSystemRun(input.ontology, mapping.ontologyId);
    const key = datasetKey(tenantId, datasetId);
    const previous = this.latest.get(key);
    previous?.cancel();
    const run = new ProjectionRun(tenantId, datasetId, ontologyId, input.graphOntologyIds);
    this.runs.set(run.id, run);
    this.latest.set(key, run);
    // 옛 실행이 (쓰던 묶음까지) 완전히 멈춘 뒤에 시작한다.
    run.done = (async () => {
      await previous?.done;
      await run.execute(ontology, mapping);
      if (this.latest.get(key) === run) this.latest.delete(key);
    })();
    return { runId: run.id, reply: await this.replyOf(run) };
  }

  /** 답을 넘기고(있으면) 다음 요청·결과를 돌려준다. */
  async next(tenantId: number, runId: string, answer?: ProjectionAnswer): Promise<ProjectionReply> {
    const run = this.find(tenantId, runId);
    if (!run) throw new RunNotFoundError('없는 표 투영 실행입니다.');
    this.touch(run);
    if (answer) run.answer(answer);
    return this.replyOf(run);
  }

  /** 취소하고 버린다. 없거나 남의 것이면 아무것도 하지 않는다. */
  cancel(tenantId: number, runId: string): void {
    const run = this.find(tenantId, runId);
    if (run) this.drop(run);
  }

  /**
   * 이 데이터셋의 자동 실행을 취소하고 (쓰던 묶음까지) 멈출 때까지 기다린다. 없으면 바로 끝난다.
   * 채팅 투영이 임대를 얻은 뒤 부른다 — 임대를 잃은 옛 실행이 Neo4j 쓰기에 걸려 있다가 뒤늦게 옛 값으로 덮지 않게.
   */
  async stopDataset(tenantId: number, datasetId: number): Promise<void> {
    const run = this.latest.get(datasetKey(tenantId, datasetId));
    run?.cancel();
    await run?.done;
  }

  private find(tenantId: number, runId: string): ProjectionRun | undefined {
    const run = this.runs.get(runId);
    return run?.tenantId === tenantId ? run : undefined;
  }

  // 기다리는 시간은 유휴로 치지 않게 앞뒤에서 유휴 시계를 다시 잰다.
  private async replyOf(run: ProjectionRun): Promise<ProjectionReply> {
    this.touch(run);
    const reply = await run.reply(WAIT_MS);
    this.touch(run);
    return reply;
  }

  private touch(run: ProjectionRun): void {
    if (!this.runs.has(run.id)) return;
    clearTimeout(run.idleTimer);
    run.idleTimer = setTimeout(() => this.drop(run), IDLE_MS);
    run.idleTimer.unref?.();
  }

  private drop(run: ProjectionRun): void {
    clearTimeout(run.idleTimer);
    this.runs.delete(run.id);
    run.cancel();
  }
}

/** 끝점이 쓰는 프로세스 단일 목록. */
export const tableProjectionRuns = new TableProjectionRuns();

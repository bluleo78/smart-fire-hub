// 채팅 투영의 그래프 반영 임대(WD-1833) — api 의 자동 반영과 같은 데이터셋을 동시에 쓰지 않게, 도는 동안 임대를 쥔다.
// 심장박동으로 임대를 유지하고, 잃었거나 진행이 멎었으면 투영이 다음 쓰기 직전에 스스로 멈추게 한다.
import type { FireHubApiClient } from '../mcp/api-client.js';
import { RunStoppedError } from './table-projection.js';
import { PROJECTION_FAILURE, type ProjectionOutcome } from './table-projection-run.js';

/** 다른 실행이 돌고 있을 때 다시 얻어 보는 간격과 기다리는 한도. */
const RETRY_EVERY_MS = 3_000;
const WAIT_LIMIT_MS = 60_000;
const HEARTBEAT_MS = 20_000;
/** api 의 임대 만료(3분) — 이만큼 심장박동이 성공하지 못하면 api 가 작업을 워커에 넘겼을 수 있다. */
const LEASE_MS = 180_000;
/** 진행(쪽 쓰기·확인 읽기·정리 묶음)이 이만큼 없으면 멈춘다. */
const STALL_MS = 300_000;

export type LeaseApi = Pick<FireHubApiClient,
  'acquireGraphSyncLease' | 'heartbeatGraphSyncLease' | 'finishGraphSyncLease'>;

/** 중단 까닭 — message 는 도구 결과(모델)에, userMessage 는 api 에 남아 화면에 보인다. */
interface StopReason { message: string; userMessage: string }

const LOST: StopReason = {
  message: '그래프 반영 임대를 잃어 투영을 멈췄습니다. 자동 반영이 이어서 처리합니다.',
  userMessage: PROJECTION_FAILURE,
};
/**
 * 임대를 잃은 것으로 확정하는 심장박동 응답과 까닭 — 409 다른 실행, 403 도중에 정책이 막음, 404 데이터셋·매핑 없음.
 * 403·404 는 자동 반영도 이어 갈 수 없어 그렇게 말하지 않는다.
 */
const LOST_BY_STATUS = new Map<number, StopReason>([
  [409, LOST],
  [403, { ...LOST, message: '데이터셋 정책이 AI 사용이나 공유를 막아 투영을 멈췄습니다.' }],
  [404, { ...LOST, message: '데이터셋이나 매핑이 없어져 투영을 멈췄습니다.' }],
]);
const STALLED: StopReason = {
  message: '반영이 5분 동안 진행되지 않아 투영을 멈췄습니다. 잠시 뒤 자동 반영이 다시 시도합니다.',
  userMessage: '그래프 반영이 오랫동안 진행되지 않아 중단했습니다.',
};

const statusOf = (err: unknown): number | undefined => (err as { status?: number } | undefined)?.status;

export class ProjectionLease {
  private rowsDone = 0;
  private lastProgressAt = Date.now();
  private stopped?: StopReason;
  private inFlight?: Promise<boolean>;
  /** 임대가 멈추면 부른다 — waitFor 가 기다림을 끝낸다. */
  private onStop?: () => void;
  private readonly timer: ReturnType<typeof setInterval>;

  private constructor(
    private readonly api: LeaseApi,
    private readonly datasetId: number,
    private readonly token: string,
    /** 마지막으로 성공한 심장박동을 「보낸」 시각 — api 가 받은 시각보다 늦지 않아 안전한 쪽이다. */
    private lastBeatAt: number,
    /** 임대 응답의 온톨로지 목록(WD-1880, 지금 것 포함) — tableProjectionDeps 가 지금 것을 빼고 쓴다. */
    readonly graphOntologyIds: readonly number[] | undefined,
  ) {
    this.timer = setInterval(() => this.tick(), HEARTBEAT_MS);
    this.timer.unref?.();
  }

  /** 임대를 얻는다. 다른 실행이 60초 넘게 돌고 있으면 null. 409 밖의 오류는 그대로 던진다. */
  static async acquire(api: LeaseApi, datasetId: number): Promise<ProjectionLease | null> {
    const deadline = Date.now() + WAIT_LIMIT_MS;
    for (;;) {
      const sentAt = Date.now();
      try {
        const { token, graphOntologyIds } = await api.acquireGraphSyncLease(datasetId);
        return new ProjectionLease(api, datasetId, token, sentAt, graphOntologyIds);
      } catch (err) {
        if (statusOf(err) !== 409) throw err;
        if (Date.now() >= deadline) return null;
        await new Promise((resolve) => setTimeout(resolve, RETRY_EVERY_MS));
      }
    }
  }

  /** 멈췄다면 api 에 남길 문구. */
  get stoppedMessage(): string | undefined { return this.stopped?.userMessage; }

  /** 진행을 알린다 — rows 는 그래프에 반영을 마친 행 수. */
  progressed(rows = 0): void {
    this.rowsDone += rows;
    this.lastProgressAt = Date.now();
  }

  /** 쓰기 직전 확인 — 임대를 잃었거나 진행이 멎었으면 던진다. */
  assertHeld(): void {
    this.check();
    if (this.stopped) throw new RunStoppedError(this.stopped.message);
  }

  /** 지우기 직전 확인 — 심장박동을 새로 보내 성공해야 넘어간다(일시 오류여도 지우지 않는다). */
  async confirm(): Promise<void> {
    await this.inFlight;
    this.assertHeld();
    const confirmed = await this.beat();
    this.assertHeld();
    if (!confirmed) throw new Error('그래프 반영 임대를 확인하지 못해 정리하지 않았습니다.');
  }

  /** 임대를 쥔 채 work 가 끝나기를 기다린다. 그사이 임대를 잃거나 진행 없음 한계에 닿으면 기다림을 그만두고 던진다. */
  async waitFor(work: Promise<void>): Promise<void> {
    this.assertHeld();
    await Promise.race([work, new Promise<void>((resolve) => { this.onStop = resolve; })]);
    this.onStop = undefined;
    this.assertHeld();
    this.progressed();
  }

  /** 타이머를 멈추고 임대를 닫는다. 실패해도 던지지 않는다 — 남은 임대는 api 가 만료시켜 다시 돌린다. */
  async finish(outcome: ProjectionOutcome, error?: string): Promise<void> {
    clearInterval(this.timer);
    try {
      await this.api.finishGraphSyncLease(this.datasetId, this.token, { outcome, ...(error ? { error } : {}) });
    } catch (e) {
      console.warn('[table-projection-lease] 임대 끝내기 실패(무시):', e);
    }
  }

  private check(): void {
    if (this.stopped) return;
    const now = Date.now();
    if (now - this.lastBeatAt > LEASE_MS) this.stop(LOST);
    else if (now - this.lastProgressAt > STALL_MS) this.stop(STALLED);
  }

  // 멈춘 실행은 심장박동도 그만둔다 — 어딘가에 걸려 있어도 api 가 임대를 만료시켜 가져갈 수 있다.
  private stop(reason: StopReason): void {
    this.stopped ??= reason;
    clearInterval(this.timer);
    this.onStop?.();
  }

  private tick(): void {
    this.check();
    if (!this.stopped && !this.inFlight) void this.beat();
  }

  /** 심장박동 한 번 — 성공하면 true. 잃었다는 응답이면 멈춤 표시를 남긴다. 던지지 않는다. */
  private beat(): Promise<boolean> {
    const sentAt = Date.now();
    const sending = this.api.heartbeatGraphSyncLease(this.datasetId, this.token, this.rowsDone)
      .then(() => {
        this.lastBeatAt = sentAt;
        return true;
      }, (err: unknown) => {
        const lost = LOST_BY_STATUS.get(statusOf(err) ?? 0);
        if (lost) this.stop(lost);
        else console.warn('[table-projection-lease] 심장박동 실패(다음에 다시):', err);
        return false;
      })
      .finally(() => { this.inFlight = undefined; });
    this.inFlight = sending;
    return sending;
  }
}

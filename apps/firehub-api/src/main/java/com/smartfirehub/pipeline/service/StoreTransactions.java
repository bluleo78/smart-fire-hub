package com.smartfirehub.pipeline.service;

import java.util.function.Function;
import java.util.function.Supplier;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * "조회 → 실행(→ 후처리)" 서비스 메서드의 트랜잭션 구간을 테넌트 저장소 백엔드에 따라 나누는 단일 지점(WD-231).
 *
 * <p>왜 필요한가: PG 테넌트는 RLS GUC 가 필요한 조회와 데이터 질의가 같은 트랜잭션 하나에서 도는 것이 맞다. 그러나 Tibero 질의는 네트워크 너머에서 최대
 * 35초까지 걸릴 수 있어, 그 동안 PG 커넥션을 쥐지 않도록 실행 구간만 트랜잭션 밖으로 빼야 한다(WD-207). 이 분기를 서비스 여섯 곳(호출처 일곱 곳)이
 * {@code isTibero()} 로 각자 손으로 썼고, 한 곳만 어긋나면 PG 에서는 보이지 않고 Tibero 에서만 커넥션이 샌다. 그래서 한 곳에 모은다.
 *
 * <p>정적 도우미이며 스프링 빈이 아니다 — 기존 서비스 테스트가 서비스를 {@code new XService(...)} 로 직접 만들므로 생성자를 바꾸지 않으려는 선택이다.
 * 각 서비스가 이미 가진 {@link PipelineDataSchema} 를 첫 인자로 받아 여기서만 {@code isTibero()} 를 본다.
 *
 * <p><b>두 갈래(WD-1513).</b> 같은 구간 분리를 두 판정으로 부른다. 기존 메서드({@link #loadThenExecute} 등)는 {@code
 * isTibero()} 로 갈라 파이프라인· 트리거 호출처가 쓴다 — MySQL 파이프라인은 범위 밖(WD-1515·1516)이라 MySQL 테넌트에서 그 동작이 바뀌면 안
 * 된다. 사용자 질의(저장 쿼리·차트·대시보드·데이터셋 /query)를 실행하는 호출처는 {@code ...OnExternalStore} 변형을 쓴다 — Tibero·MySQL
 * 모두 실행을 PG 트랜잭션 밖으로 뺀다.
 *
 * <p>람다(supplier·function)가 던지는 예외는 가공 없이 그대로 올라간다. PG 에서는 그 예외가 트랜잭션 전체를 롤백시킨다.
 */
public final class StoreTransactions {

  private StoreTransactions() {}

  /**
   * 조회 후 실행한다.
   *
   * <ul>
   *   <li>PG: {@code pgTx} 안에서 {@code execute(load())} 전체를 한 트랜잭션으로 실행한다.
   *   <li>Tibero: {@code load} 는 {@code tiberoLoadTx} 안에서(null 이면 트랜잭션 없이) 부르고, {@code execute} 는
   *       트랜잭션 밖에서 부른다.
   * </ul>
   *
   * @param tiberoLoadTx Tibero 에서 조회를 감쌀 템플릿. null 이면 조회도 트랜잭션 없이 돈다(리포지토리가 자체 트랜잭션을 쓰는 경우).
   */
  public static <L, R> R loadThenExecute(
      PipelineDataSchema schema,
      TransactionTemplate pgTx,
      TransactionTemplate tiberoLoadTx,
      Supplier<L> load,
      Function<L, R> execute) {
    return loadThenExecute(schema.isTibero(), pgTx, tiberoLoadTx, load, execute);
  }

  /**
   * {@link #loadThenExecute} 의 외부 저장소 변형(WD-1513) — Tibero 뿐 아니라 MySQL 테넌트도 실행을 트랜잭션 밖에서 부른다. 사용자
   * 질의를 실행하는 호출처(저장 쿼리·홈 대시보드 등)가 쓰고, 파이프라인 호출처는 {@link #loadThenExecute} 를 그대로 쓴다.
   *
   * @param externalLoadTx 외부 저장소에서 조회를 감쌀 템플릿. null 이면 조회도 트랜잭션 없이 돈다.
   */
  public static <L, R> R loadThenExecuteOnExternalStore(
      PipelineDataSchema schema,
      TransactionTemplate pgTx,
      TransactionTemplate externalLoadTx,
      Supplier<L> load,
      Function<L, R> execute) {
    return loadThenExecute(schema.isExternalStore(), pgTx, externalLoadTx, load, execute);
  }

  private static <L, R> R loadThenExecute(
      boolean outsidePgTx,
      TransactionTemplate pgTx,
      TransactionTemplate tiberoLoadTx,
      Supplier<L> load,
      Function<L, R> execute) {
    if (!outsidePgTx) {
      return pgTx.execute(status -> execute.apply(load.get()));
    }
    return execute.apply(loadTibero(tiberoLoadTx, load));
  }

  /**
   * 조회 → 실행 → 후처리. {@link #loadThenExecute} 와 같되 후처리까지 포함한다.
   *
   * <ul>
   *   <li>PG: {@code pgTx} 하나 안에서 세 단계를 모두 실행한다.
   *   <li>Tibero: 조회는 {@code tiberoLoadTx}(null 이면 트랜잭션 없이), 실행은 트랜잭션 밖, 후처리는 {@code afterTx} 로 따로
   *       감싼다. 실행이 예외면 후처리는 돌지 않는다.
   * </ul>
   */
  public static <L, R, A> A loadExecuteThen(
      PipelineDataSchema schema,
      TransactionTemplate pgTx,
      TransactionTemplate tiberoLoadTx,
      Supplier<L> load,
      Function<L, R> execute,
      TransactionTemplate afterTx,
      Function<R, A> after) {
    return loadExecuteThen(schema.isTibero(), pgTx, tiberoLoadTx, load, execute, afterTx, after);
  }

  /**
   * {@link #loadExecuteThen} 의 외부 저장소 변형(WD-1513) — MySQL 테넌트도 Tibero 와 같이 구간을 나눈다. 데이터셋 /query 가
   * 쓴다.
   */
  public static <L, R, A> A loadExecuteThenOnExternalStore(
      PipelineDataSchema schema,
      TransactionTemplate pgTx,
      TransactionTemplate externalLoadTx,
      Supplier<L> load,
      Function<L, R> execute,
      TransactionTemplate afterTx,
      Function<R, A> after) {
    return loadExecuteThen(
        schema.isExternalStore(), pgTx, externalLoadTx, load, execute, afterTx, after);
  }

  private static <L, R, A> A loadExecuteThen(
      boolean outsidePgTx,
      TransactionTemplate pgTx,
      TransactionTemplate tiberoLoadTx,
      Supplier<L> load,
      Function<L, R> execute,
      TransactionTemplate afterTx,
      Function<R, A> after) {
    if (!outsidePgTx) {
      return pgTx.execute(status -> after.apply(execute.apply(load.get())));
    }
    R executed = execute.apply(loadTibero(tiberoLoadTx, load));
    return afterTx.execute(status -> after.apply(executed));
  }

  /**
   * 실행 구간만 따로 연다 — 조회 트랜잭션을 이미 닫은 호출자가 그 사이에 트랜잭션 밖 일(동시 실행 허가 대기 등)을 끼울 때 쓴다({@code
   * InteractiveQueryConcurrencyGate.runGated}).
   *
   * <ul>
   *   <li>PG: {@code pgTx} 로 새 트랜잭션을 열어 그 안에서 실행한다(readOnly 템플릿이면 readOnly 커넥션, 트랜잭션 시작 때 주입되는 테넌트
   *       RLS GUC).
   *   <li>Tibero: 트랜잭션 없이 부른다 — 실행(최대 35초) 동안 PG 커넥션을 쥐지 않는다(WD-207, {@link #loadThenExecute} 와
   *       같다).
   * </ul>
   */
  public static <R> R executeOnly(
      PipelineDataSchema schema, TransactionTemplate pgTx, Supplier<R> execute) {
    return executeOnly(schema.isTibero(), pgTx, execute);
  }

  /**
   * {@link #executeOnly} 의 외부 저장소 변형(WD-1513) — MySQL 테넌트도 Tibero 와 같이 트랜잭션 없이 실행한다(실행 동안 PG 커넥션을
   * 쥐지 않는다). 화면 쿼리 게이트({@code runGated})가 쓴다.
   */
  public static <R> R executeOnlyOnExternalStore(
      PipelineDataSchema schema, TransactionTemplate pgTx, Supplier<R> execute) {
    return executeOnly(schema.isExternalStore(), pgTx, execute);
  }

  private static <R> R executeOnly(
      boolean outsidePgTx, TransactionTemplate pgTx, Supplier<R> execute) {
    if (!outsidePgTx) {
      return pgTx.execute(status -> execute.get());
    }
    return execute.get();
  }

  /** Tibero 조회 구간 — 템플릿이 있으면 그 안에서, 없으면 트랜잭션 없이 부른다. */
  private static <L> L loadTibero(TransactionTemplate tiberoLoadTx, Supplier<L> load) {
    return tiberoLoadTx == null ? load.get() : tiberoLoadTx.execute(status -> load.get());
  }
}

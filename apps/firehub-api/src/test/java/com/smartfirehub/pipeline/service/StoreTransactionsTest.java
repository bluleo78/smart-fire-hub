package com.smartfirehub.pipeline.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * {@link StoreTransactions} 단위 테스트(WD-231) — DB 없이 가짜 트랜잭션 관리자로 "호출 순간 트랜잭션이 열려 있었는가"와 트랜잭션이 몇 번 열려
 * 어떻게 끝났는지를 기록해, PG 는 한 트랜잭션·Tibero 는 실행이 트랜잭션 밖이라는 약속을 확인한다.
 *
 * <p>세 템플릿(pgTx·tiberoLoadTx·afterTx)은 이름과 readOnly 가 서로 달라서, 각 단계가 <b>기대한 템플릿</b>으로 감싸졌는지(템플릿이 바뀌어
 * 끼워졌는지)까지 기록으로 검증한다.
 */
class StoreTransactionsTest {

  /** 열기·커밋·롤백 횟수를 세는 가짜 관리자. 동기화는 부모 클래스가 켜 주므로 isActualTransactionActive 가 실제로 동작한다. */
  static class RecordingTxManager extends AbstractPlatformTransactionManager {
    int begun;
    int committed;
    int rolledBack;

    @Override
    protected Object doGetTransaction() {
      return new Object();
    }

    @Override
    protected void doBegin(Object transaction, TransactionDefinition definition) {
      begun++;
    }

    @Override
    protected void doCommit(DefaultTransactionStatus status) {
      committed++;
    }

    @Override
    protected void doRollback(DefaultTransactionStatus status) {
      rolledBack++;
    }
  }

  private RecordingTxManager manager;
  private TransactionTemplate pgTx;
  private TransactionTemplate tiberoLoadTx;
  private TransactionTemplate afterTx;
  private PipelineDataSchema pgSchema;
  private PipelineDataSchema tiberoSchema;
  private PipelineDataSchema mysqlSchema;

  /** 호출 단계별 "트랜잭션 이름(없으면 none)·readOnly·begin 누적 횟수"를 순서대로 담는다. */
  private final List<String> log = new ArrayList<>();

  @BeforeEach
  void setUp() {
    manager = new RecordingTxManager();
    // 템플릿마다 이름과 readOnly 를 다르게 해서, 단계가 어느 템플릿으로 감싸졌는지 구별한다.
    pgTx = new TransactionTemplate(manager);
    pgTx.setName("pg");
    tiberoLoadTx = new TransactionTemplate(manager);
    tiberoLoadTx.setName("load");
    tiberoLoadTx.setReadOnly(true);
    afterTx = new TransactionTemplate(manager);
    afterTx.setName("after");
    pgSchema = mock(PipelineDataSchema.class);
    when(pgSchema.isTibero()).thenReturn(false);
    tiberoSchema = mock(PipelineDataSchema.class);
    when(tiberoSchema.isTibero()).thenReturn(true);
    when(tiberoSchema.isExternalStore()).thenReturn(true);
    // MySQL(WD-1513): isTibero() 는 false 지만 외부 저장소다 — 파이프라인 갈래는 PG 와 같고 사용자 질의 갈래만 Tibero 와 같다.
    mysqlSchema = mock(PipelineDataSchema.class);
    when(mysqlSchema.isTibero()).thenReturn(false);
    when(mysqlSchema.isExternalStore()).thenReturn(true);
  }

  /** 지금 열린 트랜잭션의 이름·readOnly·begin 횟수를 "단계:이름/ro|rw@begun=n" 형태로 남긴다. 트랜잭션이 없으면 이름은 none. */
  private void record(String stage) {
    boolean active = TransactionSynchronizationManager.isActualTransactionActive();
    String name = active ? TransactionSynchronizationManager.getCurrentTransactionName() : "none";
    String mode =
        active
            ? (TransactionSynchronizationManager.isCurrentTransactionReadOnly() ? "ro" : "rw")
            : "-";
    log.add(stage + ":" + name + "/" + mode + "@begun=" + manager.begun);
  }

  @Test
  void pg_runsLoadExecuteAfter_inOneTransaction() {
    String result =
        StoreTransactions.loadExecuteThen(
            pgSchema,
            pgTx,
            tiberoLoadTx,
            () -> {
              record("load");
              return 1;
            },
            l -> {
              record("execute");
              return l + 1;
            },
            afterTx,
            r -> {
              record("after");
              return "r" + r;
            });

    assertThat(result).isEqualTo("r2");
    // 세 단계 모두 pgTx 로 연 같은 트랜잭션(begin 1 회) 안이다 — tiberoLoadTx·afterTx 는 쓰이지 않는다.
    assertThat(log)
        .containsExactly("load:pg/rw@begun=1", "execute:pg/rw@begun=1", "after:pg/rw@begun=1");
    assertThat(manager.begun).isEqualTo(1);
    assertThat(manager.committed).isEqualTo(1);
  }

  @Test
  void tibero_loadInTx_executeOutside_afterInSeparateTx() {
    String result =
        StoreTransactions.loadExecuteThen(
            tiberoSchema,
            pgTx,
            tiberoLoadTx,
            () -> {
              record("load");
              return 1;
            },
            l -> {
              record("execute");
              return l + 1;
            },
            afterTx,
            r -> {
              record("after");
              return "r" + r;
            });

    assertThat(result).isEqualTo("r2");
    // load 는 tiberoLoadTx(readOnly) 안, execute 는 트랜잭션 밖, after 는 afterTx 로 연 새 트랜잭션 안이다. pgTx 는 쓰이지
    // 않는다.
    assertThat(log)
        .containsExactly(
            "load:load/ro@begun=1", "execute:none/-@begun=1", "after:after/rw@begun=2");
    assertThat(manager.committed).isEqualTo(2);

    // loadThenExecute 도 같은 모양: 적재만 tiberoLoadTx, 실행은 밖.
    log.clear();
    manager.begun = 0;
    Integer r2 =
        StoreTransactions.loadThenExecute(
            tiberoSchema,
            pgTx,
            tiberoLoadTx,
            () -> {
              record("load");
              return 5;
            },
            l -> {
              record("execute");
              return l * 2;
            });
    assertThat(r2).isEqualTo(10);
    assertThat(log).containsExactly("load:load/ro@begun=1", "execute:none/-@begun=1");
  }

  @Test
  void tibero_nullLoadTx_loadsWithoutTransaction() {
    Integer result =
        StoreTransactions.loadThenExecute(
            tiberoSchema,
            pgTx,
            null,
            () -> {
              record("load");
              return 3;
            },
            l -> {
              record("execute");
              return l + 1;
            });

    assertThat(result).isEqualTo(4);
    // tiberoLoadTx 가 null 이면 적재도 트랜잭션 없이 돈다 — 트랜잭션은 한 번도 열리지 않는다.
    assertThat(log).containsExactly("load:none/-@begun=0", "execute:none/-@begun=0");
    assertThat(manager.begun).isZero();
  }

  @Test
  void tibero_loadExecuteThen_nullLoadTx_loadAndExecuteOutside_afterInAfterTx() {
    // DatasetDataService 의 조합: 조회 템플릿 없음 + 후처리만 쓰기 트랜잭션.
    String result =
        StoreTransactions.loadExecuteThen(
            tiberoSchema,
            pgTx,
            null,
            () -> {
              record("load");
              return 1;
            },
            l -> {
              record("execute");
              return l + 1;
            },
            afterTx,
            r -> {
              record("after");
              return "r" + r;
            });

    assertThat(result).isEqualTo("r2");
    // load·execute 는 트랜잭션 밖, after 만 afterTx 로 연 트랜잭션 하나(begin 1 회) 안이다.
    assertThat(log)
        .containsExactly("load:none/-@begun=0", "execute:none/-@begun=0", "after:after/rw@begun=1");
    assertThat(manager.begun).isEqualTo(1);
    assertThat(manager.committed).isEqualTo(1);
  }

  @Test
  void tibero_exceptionInExecute_afterNotRun_exceptionPropagates() {
    assertThatThrownBy(
            () ->
                StoreTransactions.loadExecuteThen(
                    tiberoSchema,
                    pgTx,
                    tiberoLoadTx,
                    () -> {
                      record("load");
                      return 1;
                    },
                    l -> {
                      record("execute");
                      throw new IllegalStateException("execute 실패");
                    },
                    afterTx,
                    r -> {
                      record("after");
                      return r;
                    }))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("execute 실패");

    // 조회 트랜잭션은 이미 커밋됐고, 실행은 밖에서 던졌으며, 후처리 트랜잭션은 열리지 않는다.
    assertThat(log).containsExactly("load:load/ro@begun=1", "execute:none/-@begun=1");
    assertThat(manager.begun).isEqualTo(1);
    assertThat(manager.committed).isEqualTo(1);
    assertThat(manager.rolledBack).isZero();
  }

  @Test
  void pg_exceptionInExecute_rollsBackWholeUnit() {
    assertThatThrownBy(
            () ->
                StoreTransactions.loadExecuteThen(
                    pgSchema,
                    pgTx,
                    tiberoLoadTx,
                    () -> {
                      record("load");
                      return 1;
                    },
                    l -> {
                      throw new IllegalStateException("execute 실패");
                    },
                    afterTx,
                    r -> {
                      record("after");
                      return r;
                    }))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("execute 실패");

    // 한 단위가 통째로 롤백되고 after 는 돌지 않는다.
    assertThat(manager.begun).isEqualTo(1);
    assertThat(manager.rolledBack).isEqualTo(1);
    assertThat(manager.committed).isZero();
    assertThat(log).containsExactly("load:pg/rw@begun=1");
  }

  /** WD-625 실행 구간만: PG 는 주어진 템플릿으로 새 트랜잭션(readOnly 템플릿이면 readOnly)을 열어 그 안에서 실행한다. */
  @Test
  void executeOnly_pg_runsInsideGivenTemplate() {
    String result =
        StoreTransactions.executeOnly(
            pgSchema,
            tiberoLoadTx,
            () -> {
              record("execute");
              return "r";
            });

    assertThat(result).isEqualTo("r");
    assertThat(log).containsExactly("execute:load/ro@begun=1");
    assertThat(manager.committed).isEqualTo(1);
  }

  /** WD-625 실행 구간만: Tibero 는 트랜잭션 없이 실행한다(PG 커넥션을 쥐지 않는다). */
  @Test
  void executeOnly_tibero_runsOutsideTransaction() {
    String result =
        StoreTransactions.executeOnly(
            tiberoSchema,
            pgTx,
            () -> {
              record("execute");
              return "r";
            });

    assertThat(result).isEqualTo("r");
    assertThat(log).containsExactly("execute:none/-@begun=0");
    assertThat(manager.begun).isZero();
  }

  // =========================================================================
  // MySQL 테넌트(WD-1513) — 사용자 질의용 외부 저장소 변형과 파이프라인용 기존 메서드의 갈림
  // =========================================================================

  /** 외부 저장소 변형: MySQL 은 조회는 externalLoadTx 안, 실행은 트랜잭션 밖, 후처리는 afterTx — Tibero 와 같다. */
  @Test
  void mysql_externalVariant_loadExecuteThen_executesOutsidePgTx() {
    String result =
        StoreTransactions.loadExecuteThenOnExternalStore(
            mysqlSchema,
            pgTx,
            tiberoLoadTx,
            () -> {
              record("load");
              return 1;
            },
            l -> {
              record("execute");
              return l + 1;
            },
            afterTx,
            r -> {
              record("after");
              return "r" + r;
            });

    assertThat(result).isEqualTo("r2");
    assertThat(log)
        .containsExactly(
            "load:load/ro@begun=1", "execute:none/-@begun=1", "after:after/rw@begun=2");
    assertThat(manager.committed).isEqualTo(2);
  }

  /** 외부 저장소 변형: 조회 템플릿이 null 이면 조회도 트랜잭션 밖(저장 쿼리가 아닌 데이터셋 /query 조합). */
  @Test
  void mysql_externalVariant_loadThenExecute_executesOutsidePgTx() {
    Integer result =
        StoreTransactions.loadThenExecuteOnExternalStore(
            mysqlSchema,
            pgTx,
            tiberoLoadTx,
            () -> {
              record("load");
              return 5;
            },
            l -> {
              record("execute");
              return l * 2;
            });

    assertThat(result).isEqualTo(10);
    assertThat(log).containsExactly("load:load/ro@begun=1", "execute:none/-@begun=1");
  }

  /** 외부 저장소 변형: 실행 구간만 — MySQL 은 트랜잭션 없이 실행한다(PG 커넥션을 쥐지 않는다). */
  @Test
  void mysql_externalVariant_executeOnly_runsOutsideTransaction() {
    String result =
        StoreTransactions.executeOnlyOnExternalStore(
            mysqlSchema,
            pgTx,
            () -> {
              record("execute");
              return "r";
            });

    assertThat(result).isEqualTo("r");
    assertThat(log).containsExactly("execute:none/-@begun=0");
    assertThat(manager.begun).isZero();
  }

  /** 외부 저장소 변형이 PG 테넌트의 동작을 바꾸지 않는다 — 여전히 pgTx 한 트랜잭션이다. */
  @Test
  void pg_externalVariants_keepOneTransaction() {
    StoreTransactions.loadExecuteThenOnExternalStore(
        pgSchema,
        pgTx,
        tiberoLoadTx,
        () -> {
          record("load");
          return 1;
        },
        l -> {
          record("execute");
          return l;
        },
        afterTx,
        r -> {
          record("after");
          return r;
        });
    StoreTransactions.executeOnlyOnExternalStore(
        pgSchema,
        tiberoLoadTx,
        () -> {
          record("only");
          return 1;
        });

    assertThat(log)
        .containsExactly(
            "load:pg/rw@begun=1",
            "execute:pg/rw@begun=1",
            "after:pg/rw@begun=1",
            "only:load/ro@begun=2");
  }

  /**
   * 파이프라인·트리거 호출처가 쓰는 기존 메서드는 MySQL 테넌트에서 바뀌지 않는다(MySQL 파이프라인은 범위 밖, WD-1515·1516) — {@code
   * isTibero()} 만 보므로 MySQL 은 PG 처럼 한 트랜잭션 안이다. 이 시험이 깨지면 {@code TriggerEventService} 같은 호출처의 MySQL
   * 동작이 바뀐 것이다.
   */
  @Test
  void mysql_legacyMethods_stillTreatMysqlLikePg() {
    StoreTransactions.loadThenExecute(
        mysqlSchema,
        pgTx,
        tiberoLoadTx,
        () -> {
          record("load");
          return 1;
        },
        l -> {
          record("execute");
          return l;
        });
    StoreTransactions.loadExecuteThen(
        mysqlSchema,
        pgTx,
        tiberoLoadTx,
        () -> {
          record("load2");
          return 1;
        },
        l -> {
          record("execute2");
          return l;
        },
        afterTx,
        r -> {
          record("after2");
          return r;
        });
    StoreTransactions.executeOnly(
        mysqlSchema,
        pgTx,
        () -> {
          record("only");
          return 1;
        });

    assertThat(log)
        .containsExactly(
            "load:pg/rw@begun=1",
            "execute:pg/rw@begun=1",
            "load2:pg/rw@begun=2",
            "execute2:pg/rw@begun=2",
            "after2:pg/rw@begun=2",
            "only:pg/rw@begun=3");
  }
}

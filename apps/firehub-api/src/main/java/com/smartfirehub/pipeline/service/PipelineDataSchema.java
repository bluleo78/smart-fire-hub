package com.smartfirehub.pipeline.service;

import com.smartfirehub.dataset.storage.DataStoreAccountRole;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreResolver;
import com.smartfirehub.dataset.storage.mysql.MysqlNames;
import com.smartfirehub.dataset.storage.tibero.TiberoNames;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.pipeline.service.validator.SqlValidator;
import org.springframework.stereotype.Component;

/**
 * 현재 테넌트의 "파이프라인 SQL 이 쓰는 데이터 스키마"를 테넌트 백엔드에 따라 고르는 단일 지점(WD-77, 스펙 §5.0).
 *
 * <p>왜 한 곳인가: 사용자 SQL 은 테넌트의 <b>실제</b> 스키마를 붙여 쓴다(PG 는 {@code data}/{@code data_t{id}}, Tibero 는
 * {@code GENIA_T{id}}). 그 스키마를 검증기({@code SqlValidator})·보안 게이트({@code DatasetAccessGuard})·{@code
 * {{#N}}} 치환({@code PipelineAsyncRunner})·저장 시점 검증({@code PipelineService})이 각자 고르면 한쪽만 PG 값을 쓰는 순간
 * 판정한 스키마와 실행하는 스키마가 갈린다. 그래서 넷이 이 빈 하나를 함께 쓴다.
 *
 * <p>PG 테넌트의 값은 기존 {@link DataSchema} 와 바이트 단위로 같다 — PG 동작은 바뀌지 않는다. 백엔드는 {@link
 * DataStoreResolver#currentBackend()}(테넌트별 캐시, 테넌트 생성 때 고정)로 정하므로 테넌트 컨텍스트 안에서만 부른다.
 */
@Component
public class PipelineDataSchema {

  private final DataStoreResolver dataStoreResolver;

  /** PG 테넌트용 기본 검증기(스프링 빈) — 허용 스키마를 검증 시점에 {@link DataSchema#current()} 로 해석한다. */
  private final SqlValidator pgValidator;

  public PipelineDataSchema(DataStoreResolver dataStoreResolver, SqlValidator pgValidator) {
    this.dataStoreResolver = dataStoreResolver;
    this.pgValidator = pgValidator;
  }

  /** 현재 테넌트의 저장소가 Tibero 인가. */
  public boolean isTibero() {
    return dataStoreResolver.currentBackend() == DataStoreBackend.TIBERO;
  }

  /** 현재 테넌트의 저장소가 MySQL 인가(WD-1513). */
  public boolean isMysql() {
    return dataStoreResolver.currentBackend() == DataStoreBackend.MYSQL;
  }

  /**
   * 현재 테넌트가 외부 저장소(Tibero·MySQL)를 쓰는가(WD-1513) — 사용자 질의를 PG 트랜잭션 밖에서 외부 저장소로 실행해야 하는 호출처가 쓴다.
   * {@link #isTibero()} 의 뜻(파이프라인 경로의 Tibero/db-executor 갈래)은 바꾸지 않는다.
   */
  public boolean isExternalStore() {
    DataStoreBackend backend = dataStoreResolver.currentBackend();
    return backend == DataStoreBackend.TIBERO || backend == DataStoreBackend.MYSQL;
  }

  /**
   * 대화형 질의 검증기(WD-1513) — Tibero 는 {@link #validator()} 와 같은 Tibero 검증기, MySQL 은 테넌트
   * database({@code GENIA_T{id}}, {@link MysqlNames#tenantDatabase})를 허용 스키마로 한 {@link
   * SqlValidator#forMysqlSchema}, 그 밖은 PG {@link #validator()}. {@link #validator()} 는 파이프라인 경로용이라
   * MySQL 에서도 예전처럼 PG 검증기다.
   */
  public SqlValidator queryValidator() {
    if (isMysql()) {
      return SqlValidator.forMysqlSchema(queryDataSchema());
    }
    return validator();
  }

  /**
   * 대화형 질의가 실행되는 데이터 스키마 이름(WD-1513) — MySQL 은 테넌트 database({@code GENIA_T{id}}, {@link
   * MysqlNames#tenantDatabase}), 그 밖은 {@link #current()}. {@link #queryValidator()} 의 허용 스키마와 같은
   * 값이라 보안 게이트·사용처 대조가 검증기와 같은 이름으로 비교한다. {@link #current()} 는 파이프라인 경로용이라 MySQL 에서도 PG 스키마다.
   */
  public String queryDataSchema() {
    if (isMysql()) {
      return MysqlNames.tenantDatabase(TenantContext.require("MySQL 데이터 스키마 해석"));
    }
    return current();
  }

  /**
   * 파이프라인 SQL 방언으로 본 현재 테넌트의 백엔드 — Tibero 면 {@code TIBERO}, 그 밖(PG 등)은 모두 {@code POSTGRESQL}.
   * 플레이스홀더 치환 등 방언을 받는 호출부가 {@code isTibero() ? TIBERO : POSTGRESQL} 을 저마다 쓰지 않게 한 곳에 둔다(아직 구현이 없는
   * 백엔드도 예전처럼 PG 방언으로 간다).
   */
  public DataStoreBackend backend() {
    return isTibero() ? DataStoreBackend.TIBERO : DataStoreBackend.POSTGRESQL;
  }

  /**
   * 현재 테넌트의 데이터 스키마 이름. PG 는 {@link DataSchema#current()}, Tibero 는 테넌트 OWNER 계정 스키마 {@code
   * GENIA_T{id}}({@link DataStoreAccountRole#usernameFor} 규칙)다.
   */
  public String current() {
    if (!isTibero()) {
      return DataSchema.current();
    }
    return DataStoreAccountRole.OWNER.usernameFor(TenantContext.require("Tibero 데이터 스키마 해석"));
  }

  /**
   * 메타데이터 테이블 이름을 현재 테넌트 스키마로 한정한다. PG 는 {@link DataSchema#qualify}(예: {@code data_t5."orders"})
   * 그대로, Tibero 는 스키마·테이블 둘 다 인용한 대문자 물리 이름({@code "GENIA_T5"."ORDERS"}, {@link
   * TiberoNames#table})이다.
   */
  public String qualify(String metadataTableName) {
    if (!isTibero()) {
      return DataSchema.qualify(metadataTableName);
    }
    return TiberoNames.table(current(), metadataTableName);
  }

  /**
   * 현재 테넌트의 파이프라인 SQL 검증기. PG 는 주입된 기본 빈 그대로, Tibero 는 {@link SqlValidator#forTiberoSchema}(테넌트
   * 스키마·대문자 접기·DUAL 예외·Tibero 가드).
   */
  public SqlValidator validator() {
    if (!isTibero()) {
      return pgValidator;
    }
    return SqlValidator.forTiberoSchema(current());
  }
}

package com.smartfirehub.securitylevel.sql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import com.smartfirehub.global.exception.CryptoException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.pipeline.service.PipelineDataSchema;
import com.smartfirehub.pipeline.service.validator.SqlValidator;
import java.sql.SQLException;
import java.sql.SQLTransientConnectionException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.jdbc.UncategorizedSQLException;

/**
 * {@link MysqlQueryService} 의 연결 단계 실패 문구 매핑을 고정한다(WD-1513). 서버 없이 {@link
 * ExternalStoreConnections} 를 목으로 두고 예외가 문구로 바뀌는 경로만 본다 — 실행·결과 변환은 실서버 시험이 맡는다.
 */
class MysqlQueryServiceTest {

  private ExternalStoreConnections connections;
  private MysqlQueryService service;

  @BeforeEach
  void setUp() {
    connections = mock(ExternalStoreConnections.class);
    PipelineDataSchema schema = mock(PipelineDataSchema.class);
    when(schema.queryValidator()).thenReturn(SqlValidator.forMysqlSchema("GENIA_T5"));
    service = new MysqlQueryService(schema, connections);
    TenantContext.set(5L);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  void run_poolWaitTimeoutWrappedInDataAccessException_mapsToBusyMessage() {
    // Hikari 의 커넥션 대기 초과는 연결 계층이 DataAccessException 으로 감싸 올린다 — 원인 사슬에서 찾아야 한다.
    SQLException timeout = new SQLTransientConnectionException("Connection is not available");
    SQLException wrapper = new SQLException("wrapper", timeout);
    when(connections.withReadOnlyQuery(anyLong(), any()))
        .thenThrow(new UncategorizedSQLException("MySQL", null, wrapper));

    ExternalQueryOutcome out = service.run("SELECT a FROM GENIA_T5.t", 100);

    assertThat(out.error()).isEqualTo(MysqlQueryService.POOL_BUSY_MESSAGE);
    assertThat(out.error()).isNotEqualTo(MysqlQueryService.CONNECTION_FAILED_MESSAGE);
  }

  @Test
  void run_otherConnectionFailure_staysConnectionFailedMessage() {
    when(connections.withReadOnlyQuery(anyLong(), any()))
        .thenThrow(new DataAccessResourceFailureException("refused"));

    ExternalQueryOutcome out = service.run("SELECT a FROM GENIA_T5.t", 100);

    assertThat(out.error()).isEqualTo(MysqlQueryService.CONNECTION_FAILED_MESSAGE);
  }

  @Test
  void run_decryptFailure_returnsReadOnlyAccountNotReadyInsteadOfThrowing() {
    when(connections.withReadOnlyQuery(anyLong(), any()))
        .thenThrow(new CryptoException("복호화 실패"));

    ExternalQueryOutcome out = service.run("SELECT a FROM GENIA_T5.t", 100);

    assertThat(out.error()).isEqualTo(MysqlQueryService.READ_ONLY_ACCOUNT_NOT_READY_MESSAGE);
    assertThat(out.error()).contains("읽기 전용 계정이 준비되지 않았습니다");
  }
}

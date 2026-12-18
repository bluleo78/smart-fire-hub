package com.smartfirehub.pipeline.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.pipeline.exception.ScriptExecutionException;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

/**
 * MySQL 테넌트의 로컬(실행기 끔) PYTHON 자식 프로세스 환경(WD-1516, WD-78 계승).
 *
 * <p>MySQL 도 Tibero 와 같은 원격 저장소 실행이라 {@link PythonScriptExecutor#runRemoteStore} 를 쓴다. 자식(사용자
 * 코드)에게는 db-executor 주소·스크립트 토큰·도우미 경로만 주고, MySQL 호스트·포트·OWNER/RO/슬롯 계정·비밀번호와 PG 접속은 어떤 키로도 주지 않는다.
 */
class PythonScriptExecutorMysqlEnvTest {

  private static final String TOKEN = "v1.5.4.9.1999999999.c2lnbmF0dXJlLWZvci1teXNxbC10ZXN0";
  private static final String DBX = "http://localhost:8090";
  private static final String HELPER_DIR = "../firehub-executor/sandbox";

  private PythonScriptExecutor executor;

  @BeforeEach
  void setUp() {
    executor = new PythonScriptExecutor();
    ReflectionTestUtils.setField(executor, "dbExecutorBaseUrl", DBX);
    ReflectionTestUtils.setField(executor, "pythonHelperDir", HELPER_DIR);
    // PG 파이프라인 접속 설정이 서버에 있어도 원격 저장소 자식은 받지 않는다.
    ReflectionTestUtils.setField(
        executor, "pipelineDbUrl", "jdbc:postgresql://pg-host:5432/firehub");
  }

  /**
   * 자식 환경은 GENIA_* 도우미 설정과 PYTHONPATH·PATH·HOME 다섯 항목뿐이다. 맵 전체를 값까지 정확히 비교해 MySQL
   * 호스트·포트·OWNER/RO/슬롯 계정·비밀번호와 PG 접속이 어떤 키·값으로도 섞이지 않음을 구조로 고정한다(항목이 하나 늘면 이 시험이 깨진다). 서버에 PG 접속
   * 설정이 있어도 그 주소는 들어오지 않는다.
   */
  @Test
  void childEnv_onlyGeniaVars_noMysqlCredentials() {
    Map<String, String> env = executor.buildRemoteStoreEnvironment(TOKEN);

    assertThat(env)
        .containsExactlyInAnyOrderEntriesOf(
            Map.of(
                "GENIA_DB_URL",
                DBX,
                "GENIA_DB_TOKEN",
                TOKEN,
                "PYTHONPATH",
                Path.of(HELPER_DIR).toAbsolutePath().normalize().toString(),
                "PATH",
                "/usr/bin:/usr/local/bin",
                "HOME",
                "/tmp"));
  }

  /** 설정 누락은 MySQL 이라는 말 없이 중립 문구로 막고, 자식을 띄우지 않는다. */
  @Test
  void missingSetup_failsBeforeLaunch_withNeutralMessage() {
    ReflectionTestUtils.setField(executor, "pythonHelperDir", " ");
    assertThatThrownBy(() -> executor.runRemoteStore("print(1)", TOKEN))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessage(PythonScriptExecutor.TIBERO_SETUP_MISSING)
        .hasMessageNotContaining("Tibero")
        .hasMessageNotContaining("MySQL");
  }

  /** 토큰이 비면 중립 문구로 막는다 — 특정 저장소 이름을 사용자에게 보이지 않는다. */
  @Test
  void missingToken_failsBeforeLaunch_withNeutralMessage() {
    assertThatThrownBy(() -> executor.runRemoteStore("print(1)", " "))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessageContaining("스크립트 토큰")
        .hasMessageNotContaining("Tibero");
  }
}

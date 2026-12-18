package com.smartfirehub.dbexecutor.sql;

import com.smartfirehub.dbexecutor.support.ApiCopyParity;
import java.io.IOException;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;

/**
 * {@link MysqlSqlLexer} 는 api 복사본({@code com.smartfirehub.dataset.storage.mysql.MysqlSqlLexer})과
 * 패키지 줄만 다르고 나머지는 글자까지 같아야 한다 — 두 쪽이 같은 SQL 을 다르게 판정하면 api 검증을 통과한 문장을 실행기가 다르게 해석한다. api 소스를 모듈 기준
 * 상대 경로로 직접 읽어 대조한다(사본을 두지 않는다 — 한쪽만 바뀌면 여기서 깨진다). Tibero 가드와 달리 의도한 갈라짐이 없다.
 */
class MysqlSqlLexerCopyParityTest {

  private static final Path API_COPY =
      Path.of(
          "../firehub-api/src/main/java/com/smartfirehub/dataset/storage/mysql/MysqlSqlLexer.java");
  private static final Path EXECUTOR_COPY =
      Path.of("src/main/java/com/smartfirehub/dbexecutor/sql/MysqlSqlLexer.java");

  @Test
  void copyIsIdenticalToApiCopyExceptPackageLine() throws IOException {
    ApiCopyParity.assertCopyOfApi(API_COPY, EXECUTOR_COPY);
  }
}

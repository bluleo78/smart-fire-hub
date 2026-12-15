package com.smartfirehub.dataset.storage.external;

import com.smartfirehub.dataset.storage.DataStoreBackend;

/**
 * 접속할 외부 DB 의 위치(WD-73). 호스트·포트·SID 만 담고 자격 증명은 담지 않는다.
 *
 * <p>호스트·SID 는 JDBC URL 에 그대로 들어가므로 호출자(요청 검증)가 정규식으로 미리 걸러야 한다.
 */
public record ExternalDbTarget(DataStoreBackend backend, String host, int port, String database) {

  /**
   * JDBC URL 을 만든다. 형식은 백엔드 방언({@link ExternalBackendDialect#jdbcUrl})이 정한다.
   *
   * @throws IllegalArgumentException 외부 저장소가 아니거나 방언이 연결되지 않은 백엔드
   */
  public String jdbcUrl() {
    return ExternalBackendDialects.of(backend).jdbcUrl(host, port, database);
  }

  /**
   * DBA 접속(계정 생성·연결 테스트)에 쓸 대상. 접속할 database 는 백엔드 방언({@link
   * ExternalBackendDialect#adminDatabase})이 정한다 — MySQL 은 서버에만 붙고(빈 database), Tibero 는 접속
   * 식별자(SID)가 필요해 그대로다. 아직 권한이 없는 계정(MySQL 의 RO·슬롯)의 접속 확인에도 같은 대상을 쓴다.
   */
  public ExternalDbTarget forDba() {
    return withDatabase(ExternalBackendDialects.of(backend).adminDatabase(database));
  }

  /**
   * 백엔드·호스트·포트는 그대로 두고 접속 database 만 바꾼 사본. 소유 계정 접속처럼 방언이 정한 database({@link
   * ExternalBackendDialect#ownerConnectDatabase})로 붙을 대상을 한 곳에서 만들기 위해 쓴다.
   */
  public ExternalDbTarget withDatabase(String newDatabase) {
    return new ExternalDbTarget(backend, host, port, newDatabase);
  }
}

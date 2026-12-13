package com.smartfirehub.dataset.storage.external;

import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.mysql.MysqlBackendDialect;
import com.smartfirehub.dataset.storage.tibero.TiberoBackendDialect;

/** 백엔드 → {@link ExternalBackendDialect} 조회(WD-1510). */
public final class ExternalBackendDialects {

  /**
   * 외부 DB 에 거는 조회·확인 문장 하나의 실행 시간 제한(초). 응답 없는 서버가 호출 스레드를 붙잡지 않게 하며, 방언·연결 테스트·계정 생성이 같은 값을 쓴다.
   */
  public static final int QUERY_TIMEOUT_SECONDS = 10;

  private ExternalBackendDialects() {}

  /**
   * 외부 저장소 백엔드의 방언을 돌려준다.
   *
   * @throws IllegalArgumentException PostgreSQL(외부 저장소가 아님)
   */
  public static ExternalBackendDialect of(DataStoreBackend backend) {
    return switch (backend) {
      case TIBERO -> TiberoBackendDialect.INSTANCE;
      case POSTGRESQL -> throw new IllegalArgumentException("외부 저장소 백엔드가 아닙니다: " + backend);
      case MYSQL -> MysqlBackendDialect.INSTANCE;
    };
  }

  /**
   * 드라이버 클래스를 불러온다(초기화 포함 — 드라이버가 {@code DriverManager} 에 스스로 등록된다). 드라이버 jar 는 선택 사항이라 없을 수 있어, 기동
   * 점검과 외부 DB 접속이 같은 판정을 쓴다.
   *
   * @param driverClassName 드라이버 클래스명(운영은 방언의 값, 테스트는 없는 이름으로 누락을 재현)
   * @return 불러왔으면 null, 못 불러왔으면 그 오류(없는 클래스·링크 오류)
   */
  public static Throwable loadDriver(String driverClassName) {
    try {
      Class.forName(driverClassName);
      return null;
    } catch (ClassNotFoundException | LinkageError e) {
      return e;
    }
  }
}

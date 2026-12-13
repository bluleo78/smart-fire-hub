package com.smartfirehub.dataset.storage.external;

import com.smartfirehub.dataset.storage.tibero.PlannedAccount;
import com.smartfirehub.dataset.storage.tibero.ProvisioningStep;
import java.util.List;

/**
 * 테넌트 한 개의 외부 DB 계정(소유·읽기 전용·Python 슬롯) 생성 계획(WD-1510).
 *
 * <p>DB 접속 없이 비밀번호·프로비저닝 SQL·DBA 실행용 스크립트만 만드는 순수 객체다. 백엔드마다 구현이 다르고, 실행기({@link
 * ExternalAccountProvisioner})와 설정 서비스는 이 인터페이스만 본다. 비밀번호가 들어 있어 로그·저장은 호출자가 하지 않는다.
 */
public interface ExternalAccountPlan {

  /** 계획한 계정 전체(역할 순서 — OWNER, RO, 슬롯). */
  List<PlannedAccount> accounts();

  /** 실행 순서대로의 프로비저닝 단계. */
  List<ProvisioningStep> provisioningSteps();

  /**
   * 계정 하나를 지우는 보상 문장들. 한 계정을 지우는 데 문장이 여럿 필요한 백엔드(계정 + 스키마)를 위해 목록이다. 여러 계정을 지울 때 순서(나중에 만든 것부터)는
   * 호출자가 정한다.
   */
  List<String> dropStatements(String username);

  /** 데이터 스키마 이름. */
  String schemaName();

  /** 저장해 둘 테이블스페이스 이름(없는 백엔드는 null). */
  String tablespace();

  /** DBA 가 직접 실행할 전체 스크립트(비밀번호 포함). */
  String script();
}

package com.smartfirehub.dataset.storage.executor;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.dataset.repository.TenantDataStoreRepository;
import com.smartfirehub.dataset.storage.DataStoreAccountRole;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.StoredAccount;
import com.smartfirehub.dataset.storage.TenantDataStoreRow;
import com.smartfirehub.dataset.storage.TenantDataStoreStatus;
import com.smartfirehub.dataset.storage.external.ExternalBackendDialects;
import com.smartfirehub.global.exception.CodedApiException;
import java.util.Comparator;
import java.util.List;
import java.util.Objects;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * 테넌트의 저장소 기술자를 만든다(WD-75).
 *
 * <p>백엔드 판정의 단일 출처다 — executor 는 요청 페이로드가 아니라 이 결과만 믿는다. 행이 없으면 기본 PostgreSQL 이다. Tibero·MySQL 은
 * READY 일 때만 OWNER 계정 하나를 복호화해 낸다(RO 는 {@code includeReadOnly}, 슬롯 S1..S10 은 {@code includeSlots} 요청
 * 시에만 복호화해 평문 노출을 최소화한다 — 둘 다 db-executor 토큰 경로에서만 요청된다).
 */
@Slf4j
@Service
public class ExecutorDataStoreDescriptorService {

  private final TenantDataStoreRepository repository;
  private final EncryptionService encryption;

  public ExecutorDataStoreDescriptorService(
      TenantDataStoreRepository repository, EncryptionService encryption) {
    this.repository = repository;
    this.encryption = encryption;
  }

  /** 스크립트 자격 검사용 세대만 읽는다. 계정 행 조회와 비밀번호 복호화는 이 경로에 필요하지 않다. */
  public long scriptTokenEpoch(long tenantId) {
    return repository
        .findScriptTokenEpoch(tenantId)
        .orElseThrow(
            () ->
                new CodedApiException(
                    HttpStatus.NOT_FOUND, "DATA_STORE_NOT_FOUND", "데이터셋 저장소를 찾지 못했습니다"));
  }

  /**
   * 백엔드 종류와 테넌트만 담은 기술자를 낸다 — Python 실행기용(스펙 §3.4). Tibero 여도 계정을 읽거나 복호화하지 않으므로 비밀·접속 정보가 담기지 않는다.
   * READY 여부는 보지 않는다: Python 실행기는 Tibero 테넌트를 어차피 종류만으로 거부하고, 준비 상태 안내는 db-executor 몫이다.
   *
   * @throws CodedApiException 409 — 지원하지 않는 백엔드(DATA_STORE_BACKEND_UNSUPPORTED)
   */
  public ExecutorDataStoreDescriptor describeBackendOnly(long tenantId) {
    TenantDataStoreRow row = repository.find(tenantId).orElse(null);
    if (row == null || row.backend() == DataStoreBackend.POSTGRESQL) {
      return ExecutorDataStoreDescriptor.postgres(tenantId);
    }
    if (row.backend() != DataStoreBackend.TIBERO) {
      throw new CodedApiException(
          HttpStatus.CONFLICT, "DATA_STORE_BACKEND_UNSUPPORTED", "MySQL 저장소는 아직 실행기에서 지원하지 않습니다");
    }
    return new ExecutorDataStoreDescriptor(
        tenantId, DataStoreBackend.TIBERO, null, null, null, null, null, null, null, null);
  }

  /** {@link #describe(long, boolean, boolean, boolean)} 의 슬롯 없는 판(기존 호출자 호환). */
  public ExecutorDataStoreDescriptor describe(
      long tenantId, boolean secretsAllowed, boolean includeReadOnly) {
    return describe(tenantId, secretsAllowed, includeReadOnly, false);
  }

  /**
   * @param includeReadOnly true 면 Tibero 기술자에 읽기 전용(RO) 계정을 복호화해 싣는다(db-executor 분석 조회용, WD-76). RO
   *     행이 없으면 {@code ro} 없이 응답한다(실패 안내는 소비자 몫). PostgreSQL 테넌트는 이 값과 무관하게 PG 기술자 그대로다.
   * @param includeSlots true 면 Tibero 기술자에 슬롯 계정 S1..S10 을 복호화해 슬롯 번호 순으로 싣는다(db-executor 슬롯 스트리밍
   *     조회용, WD-78). 복호화에 실패한 슬롯은 빼고 경고만 남긴다. false 면 슬롯 암호문을 복호화하지 않는다
   * @param secretsAllowed 평문 비밀번호를 내도 되는가(내부 토큰이 안전하게 설정됨). false 면 비밀번호가 담길 TIBERO 기술자는 복호화 전에 503
   *     으로 거부하고, 비밀이 없는 POSTGRESQL 기술자는 그대로 낸다.
   * @throws CodedApiException 503 — 비밀번호를 낼 수 없는 토큰 설정(EXECUTOR_TOKEN_NOT_CONFIGURED), 409 —
   *     Tibero·MySQL 이 아직 READY 가 아님(DATA_STORE_NOT_READY)
   */
  public ExecutorDataStoreDescriptor describe(
      long tenantId, boolean secretsAllowed, boolean includeReadOnly, boolean includeSlots) {
    TenantDataStoreRow row = repository.find(tenantId).orElse(null);
    if (row == null || row.backend() == DataStoreBackend.POSTGRESQL) {
      return ExecutorDataStoreDescriptor.postgres(tenantId);
    }
    // POSTGRESQL 은 위에서 반환했으므로 여기 오는 백엔드는 TIBERO·MYSQL 뿐이다(MySQL 은 WD-1515 부터 db-executor 가 소비한다).
    if (row.status() != TenantDataStoreStatus.READY) {
      throw new CodedApiException(
          HttpStatus.CONFLICT, "DATA_STORE_NOT_READY", "데이터셋 저장소 계정 확인이 끝나지 않았습니다");
    }
    // 비밀이 담길 백엔드(TIBERO·MYSQL)로 확정된 뒤, 복호화 전에 거부한다 — 기본 토큰 환경에서도 PG 테넌트 조회는 계속 돼야 하기 때문이다.
    if (!secretsAllowed) {
      throw new CodedApiException(
          HttpStatus.SERVICE_UNAVAILABLE,
          ExecutorDataStoreController.TOKEN_NOT_CONFIGURED_CODE,
          "executor 내부 토큰이 설정되지 않았거나 기본값이라 저장소 접속 정보를 제공할 수 없습니다");
    }
    // READY 인데 소유 계정 행이 없는 것은 데이터 불일치 — 코드 없는 오류 대신 NOT_READY 로 알린다.
    List<StoredAccount> accounts = repository.findAccounts(tenantId);
    StoredAccount owner =
        accounts.stream()
            .filter(a -> a.role() == DataStoreAccountRole.OWNER)
            .findFirst()
            .orElseThrow(
                () ->
                    new CodedApiException(
                        HttpStatus.CONFLICT,
                        "DATA_STORE_NOT_READY",
                        "데이터셋 저장소 소유 계정 정보를 찾지 못했습니다"));
    // RO 는 요청 시에만 복호화한다 — 쓰지 않는 호출자에게 평문을 만들지 않기 위해서다.
    ExecutorDataStoreDescriptor.Account ro =
        includeReadOnly
            ? accounts.stream()
                .filter(a -> a.role() == DataStoreAccountRole.RO)
                .findFirst()
                .map(a -> decryptReadOnly(tenantId, a))
                .orElse(null)
            : null;
    // 슬롯도 요청 시에만 복호화한다. 저장 순서와 무관하게 슬롯 번호 순으로 낸다.
    List<ExecutorDataStoreDescriptor.SlotAccount> slots =
        includeSlots
            ? accounts.stream()
                .map(a -> decryptSlot(tenantId, a))
                .filter(Objects::nonNull)
                .sorted(Comparator.comparingInt(ExecutorDataStoreDescriptor.SlotAccount::slot))
                .toList()
            : null;
    // 접속 database 는 백엔드 방언이 정한다 — MySQL 은 database 가 곧 스키마(테넌트 전용 database)라 schemaName 을 내고
    // (행의 database_name 은 저장 경로에 따라 값이 다를 수 있어 믿지 않는다), Tibero 는 행의 database 그대로(SID 등)다.
    String database =
        ExternalBackendDialects.of(row.backend())
            .ownerConnectDatabase(row.database(), row.schemaName());
    return new ExecutorDataStoreDescriptor(
        tenantId,
        row.backend(),
        row.host(),
        row.port(),
        database,
        row.schemaName(),
        new ExecutorDataStoreDescriptor.Account(
            owner.username(), encryption.decrypt(owner.encryptedPassword())),
        ro,
        slots,
        // 스크립트 토큰 세대 번호(Task 13 이 토큰에 싣고 db-executor 가 비교). 컬럼 기본값이 0 이라 행이 있으면 항상 값이 있다.
        repository.findScriptTokenEpoch(tenantId).orElse(0L));
  }

  /**
   * RO 계정을 복호화한다. 실패하면(손상·키 교체된 암호문) 경고만 남기고 null — 기술자에서 {@code ro} 를 뺀다.
   *
   * <p>왜 삼키는가: db-executor 는 OWNER 만 쓰는 파이프라인 경로까지 모든 기술자를 {@code ?include=ro} 로 받는다. RO 복호화 실패로
   * describe 가 던지면 분석 조회와 무관한 파이프라인까지 멈춘다. {@code ro} 가 빠지면 분석 조회만 「Tibero 읽기 전용 계정이 준비되지 않았습니다.」로
   * 실패한다. OWNER 복호화 실패는 그대로 던진다(실행 자체가 불가능하다).
   *
   * <p>로그에는 테넌트·예외 종류만 남긴다 — 예외 메시지·원인에 암호문이나 키 정보가 섞이지 않게 예외 객체를 넘기지 않는다.
   */
  private ExecutorDataStoreDescriptor.Account decryptReadOnly(long tenantId, StoredAccount a) {
    try {
      return new ExecutorDataStoreDescriptor.Account(
          a.username(), encryption.decrypt(a.encryptedPassword()));
    } catch (RuntimeException e) {
      log.warn(
          "Tibero 읽기 전용 계정 비밀번호 복호화 실패 — 기술자에서 ro 를 뺀다 tenant={} 종류={}",
          tenantId,
          e.getClass().getName());
      return null;
    }
  }

  /**
   * 슬롯 계정(S1..S10)이면 복호화해 돌려주고, 슬롯이 아니면 null. 복호화에 실패하면 그 슬롯만 빼고 경고한다 — RO 와 같은 이유로, db-executor 는
   * 모든 경로에서 {@code include=ro,slots} 로 받으므로 슬롯 하나의 손상이 파이프라인 전체를 멈추게 하지 않는다(그 슬롯의 스크립트 조회만 「슬롯 계정이
   * 준비되지 않았습니다」로 실패한다). 로그에는 테넌트·슬롯·예외 종류만 남긴다.
   */
  private ExecutorDataStoreDescriptor.SlotAccount decryptSlot(long tenantId, StoredAccount a) {
    if (a.role() == null || !a.role().isReadSlot()) {
      return null;
    }
    try {
      // 슬롯 번호도 try 안에서 얻는다 — 어떤 이유로든 실패하면 그 슬롯만 빠지고 기술자 전체는 계속 나간다.
      return new ExecutorDataStoreDescriptor.SlotAccount(
          a.role().readSlot(), a.username(), encryption.decrypt(a.encryptedPassword()));
    } catch (RuntimeException e) {
      log.warn(
          "Tibero 슬롯 계정 비밀번호 복호화 실패 — 기술자에서 그 슬롯을 뺀다 tenant={} 슬롯={} 종류={}",
          tenantId,
          a.role(),
          e.getClass().getName());
      return null;
    }
  }
}

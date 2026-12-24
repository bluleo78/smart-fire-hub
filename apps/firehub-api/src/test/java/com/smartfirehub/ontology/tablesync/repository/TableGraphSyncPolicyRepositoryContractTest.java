package com.smartfirehub.ontology.tablesync.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.securitylevel.access.ProviderHosting;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 표 그래프 반영의 정책 조회(WD-1833) 계약 — 구현(jOOQ·MyBatis PG)마다 하위 클래스로 실행한다. 등급의 ai_policy 와 share_policy 를
 * <b>모두</b> 통과해야 허용이다. 스크래치 테넌트에 조합별 등급을 만들어 행렬을 고정한다.
 */
public abstract class TableGraphSyncPolicyRepositoryContractTest extends IntegrationTestBase {

  protected abstract TableGraphSyncPolicyRepository repository();

  @Autowired private DSLContext dsl;

  private long tenantId;
  private long userId;
  private int sequence;

  @BeforeEach
  void createScratchTenant() {
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, "tg-policy");
    userId = TenantRlsTestSupport.insertUser(dsl, "tgpolicy");
    TenantContext.set(tenantId);
  }

  @AfterEach
  void cleanupScratchTenant() {
    inTenantFixture(
        tenantId, () -> dsl.execute("delete from dataset where tenant_id = ?", tenantId));
    TenantRlsTestSupport.deleteTenants(dsl, tenantId);
    TenantRlsTestSupport.deleteUser(dsl, userId);
  }

  private long dataset(String aiPolicy, String sharePolicy) {
    int n = sequence++;
    String name = "tgp_" + tenantId + "_" + n;
    return inTenantFixture(
        tenantId,
        () -> {
          Long level =
              (Long)
                  dsl.fetchValue(
                      "insert into security_level (tenant_id, rank, name, is_default,"
                          + " allowlist_required, admin_bypass, export_policy, ai_policy,"
                          + " share_policy, audit_access)"
                          + " values (?, ?, ?, false, false, false, 'ALLOW', ?, ?, false)"
                          + " returning id",
                      tenantId,
                      50 + n,
                      name,
                      aiPolicy,
                      sharePolicy);
          return (Long)
              dsl.fetchValue(
                  "insert into dataset (name, table_name, storage_type, origin_type, created_by,"
                      + " security_level_id) values (?, ?, 'TABLE', 'SOURCE', ?, ?) returning id",
                  name,
                  name,
                  userId,
                  level);
        });
  }

  private boolean allowed(long datasetId, long tenant, ProviderHosting hosting) {
    return inTenantFixture(
        tenantId, () -> repository().aiAndShareAllowed(datasetId, tenant, hosting));
  }

  @Test
  void ai_와_share_를_모두_통과해야_허용이다() {
    record Case(String ai, String share, ProviderHosting hosting, boolean expected) {}
    var cases =
        new Case[] {
          new Case("ALL", "ALLOW", ProviderHosting.EXTERNAL, true),
          new Case("ALL", "ALLOW", ProviderHosting.SELF_HOSTED, true),
          new Case("ALL", "DENY", ProviderHosting.SELF_HOSTED, false),
          new Case("SELF_HOSTED_ONLY", "ALLOW", ProviderHosting.EXTERNAL, false),
          new Case("SELF_HOSTED_ONLY", "ALLOW", ProviderHosting.SELF_HOSTED, true),
          new Case("SELF_HOSTED_ONLY", "DENY", ProviderHosting.SELF_HOSTED, false),
          new Case("DENY", "ALLOW", ProviderHosting.SELF_HOSTED, false),
          new Case("DENY", "DENY", ProviderHosting.EXTERNAL, false),
          new Case("ALL", "ALLOW", null, true),
          new Case("SELF_HOSTED_ONLY", "ALLOW", null, false),
        };
    for (Case c : cases) {
      long id = dataset(c.ai(), c.share());
      assertThat(allowed(id, tenantId, c.hosting())).as(c.toString()).isEqualTo(c.expected());
    }
  }

  @Test
  void 없는_데이터셋과_다른_테넌트_인자는_불허다() {
    long id = dataset("ALL", "ALLOW");

    assertThat(allowed(-1L, tenantId, ProviderHosting.EXTERNAL)).isFalse();
    assertThat(allowed(id, tenantId + 100_000, ProviderHosting.EXTERNAL)).isFalse();
  }
}

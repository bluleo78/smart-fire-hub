package com.smartfirehub.securitylevel.repository.mybatis;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import javax.xml.parsers.DocumentBuilderFactory;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

/**
 * 보안 등급 매퍼 XML 의 잠금 질의 설정 검사(WD-1410 리뷰 후속).
 *
 * <p>MyBatis 세션 1차 캐시는 같은 트랜잭션 안에서 같은 질의·인자를 다시 부르면 DB 에 가지 않고 앞 결과를 돌려준다. 잠금 질의(FOR UPDATE)가 캐시로
 * 응답되면 잠금이 걸리지 않아 동시 쓰기와 직렬화되지 않는다 — Tibero 경로에서만 MyBatis 를 쓰므로 PG 통합 테스트로는 잡히지 않아, 이 매퍼들의 모든 FOR
 * UPDATE select 가 캐시를 끄는지 설정 자체를 고정한다(새 잠금 질의를 더할 때도 걸린다).
 */
class SecurityLevelMapperLockCacheTest {

  @ParameterizedTest
  @ValueSource(
      strings = {
        "/mybatis/securitylevel/DatasetAccessGrantMapper.xml",
        "/mybatis/securitylevel/SecurityLevelMapper.xml"
      })
  void forUpdateSelects_bypassLocalCache(String resource) throws Exception {
    DocumentBuilderFactory f = DocumentBuilderFactory.newInstance();
    // 매퍼 XML 의 DOCTYPE 이 외부 DTD 를 가리키므로 읽지 않게 한다(테스트가 네트워크·클래스패스 DTD 에 기대지 않게).
    f.setFeature("http://apache.org/xml/features/nonvalidating/load-external-dtd", false);
    try (InputStream in = getClass().getResourceAsStream(resource)) {
      assertThat(in).isNotNull();
      NodeList selects = f.newDocumentBuilder().parse(in).getElementsByTagName("select");
      List<String> locks = new ArrayList<>();
      for (int i = 0; i < selects.getLength(); i++) {
        Element e = (Element) selects.item(i);
        if (!e.getTextContent().toUpperCase().contains("FOR UPDATE")) {
          continue;
        }
        locks.add(e.getAttribute("id"));
        assertThat(e.getAttribute("flushCache")).as(e.getAttribute("id")).isEqualTo("true");
        assertThat(e.getAttribute("useCache")).as(e.getAttribute("id")).isEqualTo("false");
      }
      assertThat(locks).isNotEmpty(); // 잠금 질의를 못 찾으면 검사가 아무것도 안 한 것이다.
    }
  }
}

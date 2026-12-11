package com.smartfirehub.apiconnection.service;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

/** URL 결합 유틸 테스트. baseUrl 끝 슬래시 제거, path 앞 슬래시 정규화, null/blank path 처리를 검증한다. 쿼리·프래그먼트가 있는 baseUrl 과 path 자체 쿼리의 결합 규칙(WD-1416)도 함께 검증한다. */
class UrlUtilsTest {

  @Test
  void joinUrl_noTrailingSlash_noLeadingSlash() {
    assertEquals("https://a.com/b", UrlUtils.joinUrl("https://a.com", "/b"));
    assertEquals("https://a.com/b", UrlUtils.joinUrl("https://a.com/", "/b"));
    assertEquals("https://a.com/b", UrlUtils.joinUrl("https://a.com", "b"));
    assertEquals("https://a.com/b", UrlUtils.joinUrl("https://a.com/", "b"));
  }

  @Test
  void joinUrl_nullOrBlankPath_returnsBaseUrl() {
    assertEquals("https://a.com", UrlUtils.joinUrl("https://a.com", null));
    assertEquals("https://a.com", UrlUtils.joinUrl("https://a.com", ""));
    assertEquals("https://a.com", UrlUtils.joinUrl("https://a.com/", null));
  }

  /** (#114) "/" 단독은 의미 없는 trailing slash 를 만들지 않도록 빈 path 와 동일하게 처리한다. */
  @Test
  void joinUrl_rootSlashPath_returnsBaseUrlWithoutTrailingSlash() {
    assertEquals(
        "https://apis.data.go.kr/1360000/AsosDalyInfoService/getWthrDataList",
        UrlUtils.joinUrl(
            "https://apis.data.go.kr/1360000/AsosDalyInfoService/getWthrDataList", "/"));
    assertEquals("https://a.com", UrlUtils.joinUrl("https://a.com", "/"));
    assertEquals("https://a.com", UrlUtils.joinUrl("https://a.com/", "/"));
  }

  @Test
  void normalizeBaseUrl_removesTrailingSlash() {
    assertEquals("https://a.com", UrlUtils.normalizeBaseUrl("https://a.com/"));
    assertEquals("https://a.com", UrlUtils.normalizeBaseUrl("https://a.com"));
    assertEquals("https://a.com/v1", UrlUtils.normalizeBaseUrl("https://a.com/v1/"));
  }

  /** (WD-1416) baseUrl 에 쿼리가 있어도 path 는 쿼리 앞에 붙는다 — RFC 3986 path?query 순서. */
  @Test
  void joinUrl_queryInBaseUrl_pathBeforeQuery() {
    assertEquals(
        "https://example.com/health?existing=1",
        UrlUtils.joinUrl("https://example.com/?existing=1", "/health"));
    assertEquals("https://a.com/b?a=1", UrlUtils.joinUrl("https://a.com/?a=1", "b"));
    assertEquals(
        "https://a.com/v1/b?a=1", UrlUtils.joinUrl("https://a.com/v1/?a=1", "b"));
  }

  /** path 가 자기 쿼리를 가지면 두 쿼리를 & 로 잇는다 — ? 를 두 번 쓰지 않는다. */
  @Test
  void joinUrl_queryInBoth_mergedWithAmpersand() {
    assertEquals(
        "https://a.com/h?x=2&a=1", UrlUtils.joinUrl("https://a.com/?a=1", "/h?x=2"));
  }

  /** 프래그먼트는 맨 뒤에 남는다 — path 를 쿼리·프래그먼트 앞에 붙인다. */
  @Test
  void joinUrl_fragmentInBaseUrl_staysLast() {
    assertEquals(
        "https://a.com/p/h?a=1#f", UrlUtils.joinUrl("https://a.com/p?a=1#f", "/h"));
    assertEquals("https://a.com/p/h#f", UrlUtils.joinUrl("https://a.com/p#f", "/h"));
  }

  /** path 를 무시하는 분기(null/blank/"/")는 쿼리가 있어도 기존과 같은 값을 돌려준다. */
  @Test
  void joinUrl_rootSlashPathWithQuery_returnsBaseUrlUnchanged() {
    assertEquals("https://a.com/?a=1", UrlUtils.joinUrl("https://a.com/?a=1", "/"));
    assertEquals("https://a.com/?a=1", UrlUtils.joinUrl("https://a.com/?a=1", null));
    assertEquals("https://a.com/?a=1", UrlUtils.joinUrl("https://a.com/?a=1", ""));
  }
}

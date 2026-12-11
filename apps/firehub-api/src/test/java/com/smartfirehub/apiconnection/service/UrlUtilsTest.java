package com.smartfirehub.apiconnection.service;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

/**
 * URL 결합 유틸 테스트. baseUrl 끝 슬래시 제거, path 앞 슬래시 정규화, null/blank path 처리를 검증한다. 쿼리·프래그먼트가 있는 baseUrl 과
 * path 자체 쿼리의 결합 규칙(WD-1416)도 함께 검증한다. path 쪽 쿼리·프래그먼트를 나눠 결합하고(WD-1418) 프래그먼트는 결과에서 빠진다.
 */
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

  /** (WD-1416·WD-1418) 프래그먼트는 뒤에 남지 않고 요청 URL 에서 빠진다 — 쿼리는 그대로 뒤에 남는다. */
  @Test
  void joinUrl_fragmentInBaseUrl_dropped() {
    assertEquals("https://a.com/p/h?a=1", UrlUtils.joinUrl("https://a.com/p?a=1#f", "/h"));
    assertEquals("https://a.com/p/h", UrlUtils.joinUrl("https://a.com/p#f", "/h"));
  }

  /** path 를 무시하는 분기(null/blank/"/")는 쿼리가 있어도 기존과 같은 값을 돌려준다. */
  @Test
  void joinUrl_rootSlashPathWithQuery_returnsBaseUrlUnchanged() {
    assertEquals("https://a.com/?a=1", UrlUtils.joinUrl("https://a.com/?a=1", "/"));
    assertEquals("https://a.com/?a=1", UrlUtils.joinUrl("https://a.com/?a=1", null));
    assertEquals("https://a.com/?a=1", UrlUtils.joinUrl("https://a.com/?a=1", ""));
  }

  /** (WD-1418) 쿼리만 있는 path 는 경로 자리에 붙는다 — 끝 슬래시를 만들지 않는다. */
  @Test
  void joinUrl_queryOnlyPath_noLeadingSlash() {
    assertEquals(
        "https://h/getWthrDataList?pageNo=1&serviceKey=K",
        UrlUtils.joinUrl("https://h/getWthrDataList?serviceKey=K", "?pageNo=1"));
    assertEquals(
        "https://h/getWthrDataList?pageNo=1",
        UrlUtils.joinUrl("https://h/getWthrDataList", "?pageNo=1"));
    assertEquals("https://a.com?x=1&a=1", UrlUtils.joinUrl("https://a.com/?a=1", "?x=1"));
    assertEquals("https://a.com?x=1", UrlUtils.joinUrl("https://a.com", "?x=1"));
  }

  /** (WD-1418 리뷰 후속) 슬래시로 시작하는 쿼리 path(예: "/?pageNo=1") 도 끝 슬래시를 만들지 않는다. */
  @Test
  void joinUrl_slashPrefixedQueryPath_noTrailingSlash() {
    assertEquals(
        "https://h/getWthrDataList?pageNo=1&serviceKey=K",
        UrlUtils.joinUrl("https://h/getWthrDataList?serviceKey=K", "/?pageNo=1"));
    assertEquals(
        "https://h/getWthrDataList?pageNo=1",
        UrlUtils.joinUrl("https://h/getWthrDataList", "/?pageNo=1"));
    assertEquals("https://a.com?x=1&a=1", UrlUtils.joinUrl("https://a.com/?a=1", "/?x=1"));
    // 프래그먼트는 pathSegment 판정 전에 잘리므로 ("/" + 쿼리)와 같은 결과가 나와야 한다.
    assertEquals(
        "https://h/getWthrDataList?pageNo=1&serviceKey=K",
        UrlUtils.joinUrl("https://h/getWthrDataList?serviceKey=K", "/?pageNo=1#top"));
  }

  /** (WD-1418) path 의 프래그먼트 뒤로 base 쿼리가 밀리지 않는다 — 쿼리는 프래그먼트 앞, 프래그먼트는 버린다. */
  @Test
  void joinUrl_fragmentInPath_queryBeforeFragmentAndFragmentDropped() {
    assertEquals(
        "https://api.x.com/v1/items?serviceKey=K",
        UrlUtils.joinUrl("https://api.x.com/v1?serviceKey=K", "/items#top"));
    assertEquals(
        "https://api.x.com/v1/items", UrlUtils.joinUrl("https://api.x.com/v1", "/items#top"));
    assertEquals("https://a.com/h?x=1", UrlUtils.joinUrl("https://a.com", "/h?x=1#top"));
  }

  /** (WD-1418) 프래그먼트는 요청에 전송되지 않으므로 어느 쪽에 있어도 결과에서 빠진다. */
  @Test
  void joinUrl_fragmentDropped_inBaseUrlAndPathAndEarlyReturn() {
    assertEquals("https://a.com/p/h?a=1", UrlUtils.joinUrl("https://a.com/p?a=1#f", "/h"));
    assertEquals("https://a.com/p/h", UrlUtils.joinUrl("https://a.com/p#f", "/h"));
    assertEquals("https://a.com/p", UrlUtils.joinUrl("https://a.com/p#f", "/"));
    assertEquals("https://a.com/p", UrlUtils.joinUrl("https://a.com/p#f", null));
  }

  /** (WD-1418) path 에 프래그먼트만 있으면 경로·쿼리가 없으므로 "/" 분기와 같은 값을 준다. */
  @Test
  void joinUrl_pathFragmentOnly_returnsBaseWithoutFragment() {
    assertEquals("https://a.com/p?a=1", UrlUtils.joinUrl("https://a.com/p?a=1#f", "#top"));
    assertEquals("https://a.com/p", UrlUtils.joinUrl("https://a.com/p#f", "#top"));
  }
}

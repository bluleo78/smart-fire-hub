package com.smartfirehub.apiconnection.service;

/**
 * API 연결 Base URL과 Path 결합을 담당하는 유틸. baseUrl의 끝 슬래시 / path의 앞 슬래시를 정규화하여 중복 슬래시를 막고, baseUrl 에 이미
 * 붙어 있던 쿼리는 path 뒤로 옮겨 RFC 3986 순서({@code path?query})를 지킨다. 프래그먼트는 요청에 전송되지 않으므로 결합 결과에서
 * 뺀다(WD-1416·WD-1418).
 */
public final class UrlUtils {

  private UrlUtils() {}

  /**
   * baseUrl과 path를 결합한다. - baseUrl 끝 슬래시 제거, path 앞 슬래시 보장 - path가 null/blank/"/"(루트 단독)이면 프래그먼트를 뺀
   * baseUrl 을 반환한다. - baseUrl 에 쿼리가 있으면 path 를 그 앞(경로 자리)에 붙이고, 남는 쿼리는 path 가 자기 {@code ?} 를 가지면
   * {@code &} 로, 아니면 {@code ?} 로 이어 붙인다 — 두 번째 {@code ?} 를 쓰지 않기 위함 (WD-1416). - path 쪽 쿼리·프래그먼트도
   * 같은 규칙으로 나눈다(WD-1418): path 를 (경로·쿼리·프래그먼트) 로 쪼개 경로 조각만 붙이고, 쿼리는 path 것 → base 것 순으로 {@code
   * ?}/{@code &} 로 합친다. - 프래그먼트는 요청에 전송되지 않으므로 어느 쪽에 있어도 결과에서 뺀다.
   *
   * <p>"/" 단독은 의미가 없는데 그대로 결합하면 baseUrl 이 이미 endpoint 인 경우(예: .../getWthrDataList/) trailing slash
   * 로 인해 외부 서버가 404 를 반환할 수 있다. (#114)
   */
  public static String joinUrl(String baseUrl, String path) {
    // 프래그먼트는 HTTP 요청에 전송되지 않으므로 '#' 를 가장 먼저 잘라 결합 전에 버린다 — 남기면 쿼리·경로가 프래그먼트
    // 뒤로 밀려(예: …/items#top?serviceKey=K) 쿼리 자체가 서버에 도착하지 않는다.
    String base = stripFragment(normalizeBaseUrl(baseUrl));
    path = stripFragment(path);
    // 프래그먼트를 뺀 path 가 null/blank/"/" 이면 결합할 경로·쿼리가 없다(WD-1416 "/" 분기) — 프래그먼트만 남은
    // path(#top) 도 같은 값이 되므로 프래그먼트를 뺀 base 를 그대로 돌려준다.
    if (path == null || path.isBlank() || "/".equals(path.trim())) return base;
    // 쿼리만 있는 path(예: "?pageNo=1") 에는 '/' 를 붙이지 않는다 — 경로 조각이 없는데 슬래시를 붙이면 끝 슬래시
    // URL(…/getWthrDataList/?pageNo=1)이 돼 외부 서버가 404 를 반환할 수 있다. (#114 와 같은 이유)
    int pathQueryAt = path.indexOf('?');
    String pathSegment = pathQueryAt >= 0 ? path.substring(0, pathQueryAt) : path;
    String pathQuery = pathQueryAt >= 0 ? path.substring(pathQueryAt + 1) : "";
    // 슬래시로만 이루어진 pathSegment(예: "/?pageNo=1") 도 경로 조각이 없다 — 위 "?pageNo=1" 분기와 같은
    // 끝 슬래시 404 를 막으려면 슬래시를 붙이지 않고 빈 경로처럼 다뤄야 한다(WD-1418 리뷰 후속).
    if (pathSegment.trim().equals("/")) pathSegment = "";
    int baseQueryAt = base.indexOf('?');
    String head = baseQueryAt >= 0 ? base.substring(0, baseQueryAt) : base;
    String baseQuery = baseQueryAt >= 0 ? base.substring(baseQueryAt + 1) : "";
    if (head.endsWith("/")) head = head.substring(0, head.length() - 1);
    String joined = head;
    if (!pathSegment.isEmpty()) {
      joined += pathSegment.startsWith("/") ? pathSegment : "/" + pathSegment;
    }
    // 쿼리는 path 쿼리가 앞, base 쿼리가 뒤 — path 요청 파라미터가 우선하는 기존 규칙(?x=2&a=1, WD-1416)을 유지한다.
    if (!pathQuery.isEmpty() && !baseQuery.isEmpty()) joined += "?" + pathQuery + "&" + baseQuery;
    else if (!pathQuery.isEmpty()) joined += "?" + pathQuery;
    else if (!baseQuery.isEmpty()) joined += "?" + baseQuery;
    return joined;
  }

  /** baseUrl 끝 슬래시를 제거하여 정규화한다. null 입력은 null 반환. */
  public static String normalizeBaseUrl(String raw) {
    if (raw == null) return null;
    return raw.endsWith("/") ? raw.substring(0, raw.length() - 1) : raw;
  }

  /** '#' 이후 프래그먼트를 제거한다 — 프래그먼트는 요청에 전송되지 않으므로. null 입력은 null 반환. */
  private static String stripFragment(String url) {
    if (url == null) return null;
    int at = url.indexOf('#');
    return at >= 0 ? url.substring(0, at) : url;
  }
}

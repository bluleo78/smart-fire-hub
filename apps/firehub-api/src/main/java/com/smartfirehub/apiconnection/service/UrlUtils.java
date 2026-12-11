package com.smartfirehub.apiconnection.service;

/**
 * API 연결 Base URL과 Path 결합을 담당하는 유틸. baseUrl의 끝 슬래시 / path의 앞 슬래시를 정규화하여 중복 슬래시를 막고, baseUrl 에
 * 이미 붙어 있던 쿼리·프래그먼트는 path 뒤로 옮겨 RFC 3986 순서({@code path?query#fragment})를 지킨다.
 */
public final class UrlUtils {

  private UrlUtils() {}

  /**
   * baseUrl과 path를 결합한다. - baseUrl 끝 슬래시 제거, path 앞 슬래시 보장 - path가 null/blank/"/"(루트 단독)이면 baseUrl만
   * 반환. - baseUrl 에 쿼리·프래그먼트가 있으면 path 를 그 앞(경로 자리)에 붙이고, 남는 쿼리는 path 가 자기 {@code ?} 를
   * 가지면 {@code &} 로, 아니면 {@code ?} 로 이어 붙인다 — 두 번째 {@code ?} 를 쓰지 않기 위함 (WD-1416).
   *
   * <p>"/" 단독은 의미가 없는데 그대로 결합하면 baseUrl 이 이미 endpoint 인 경우(예: .../getWthrDataList/) trailing slash
   * 로 인해 외부 서버가 404 를 반환할 수 있다. (#114)
   */
  public static String joinUrl(String baseUrl, String path) {
    String base = normalizeBaseUrl(baseUrl);
    if (path == null || path.isBlank() || "/".equals(path.trim())) return base;
    // (WD-1416) baseUrl 에 쿼리·프래그먼트가 있으면 path 를 경로 자리(그 앞)에 붙이고 뒤에 다시 이어 붙인다 —
    // 그대로 이어 붙이면 https://host/?a=1/health 처럼 경로가 쿼리 뒤에 와 RFC 3986 순서를 어긴다.
    int fragAt = base.indexOf('#');
    String fragment = fragAt >= 0 ? base.substring(fragAt) : "";
    String noFragment = fragAt >= 0 ? base.substring(0, fragAt) : base;
    int queryAt = noFragment.indexOf('?');
    String head = queryAt >= 0 ? noFragment.substring(0, queryAt) : noFragment;
    String query = queryAt >= 0 ? noFragment.substring(queryAt + 1) : "";
    if (head.endsWith("/")) head = head.substring(0, head.length() - 1);
    String p = path.startsWith("/") ? path : "/" + path;
    String joined = head + p;
    if (!query.isEmpty()) joined += (p.indexOf('?') >= 0 ? "&" : "?") + query;
    return joined + fragment;
  }

  /** baseUrl 끝 슬래시를 제거하여 정규화한다. null 입력은 null 반환. */
  public static String normalizeBaseUrl(String raw) {
    if (raw == null) return null;
    return raw.endsWith("/") ? raw.substring(0, raw.length() - 1) : raw;
  }
}

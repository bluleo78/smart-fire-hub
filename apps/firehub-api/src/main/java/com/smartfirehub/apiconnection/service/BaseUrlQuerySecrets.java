package com.smartfirehub.apiconnection.service;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * Base URL 쿼리·프래그먼트에 직접 적은 비밀 값(토큰·키)을 가리고 되살리는 규칙 한 곳(WD-1999).
 *
 * <p><b>왜 필요한가.</b> API 연결의 baseUrl 에 {@code ?access_token=…} 처럼 넣은 토큰이 일반 사용자 응답·표시 URL·실행 기록에
 * 원문으로 나갔다. 응답에서는 비밀 이름의 값만 {@code ****} 로 바꾸고, 화면이 그 가린 값을 되돌려 저장하면 저장된 값으로 되살린다. 실제 호출 URL 과 DB
 * 저장값은 바꾸지 않는다. 비밀이 아닌 파라미터·순서·인코딩·경로는 글자 그대로 둔다.
 *
 * <p><b>해석 방식.</b> 첫 {@code #} 앞의 첫 {@code ?} 뒤가 쿼리, 첫 {@code #} 뒤가 프래그먼트다. 각각 {@code &} 로 나누고 첫
 * {@code =} 에서 이름·값을 나눈다. {@code =} 가 없는 조각은 건드리지 않는다. 판정은 퍼센트 디코딩한 값으로 하고 디코딩할 수 없으면 원문으로 한다.
 * Python 실행기와 같은 규칙인지는 공용 사례 표({@code fixtures/base-url-query-secret-vectors.json})로 본다.
 *
 * <p>사용자 정보({@code 아이디:비밀번호@})는 {@link BaseUrlUserInfo} 가 맡는다.
 */
public final class BaseUrlQuerySecrets {

  /** 이름(디코딩·소문자)에 이 말이 들어 있으면 비밀 — 놓치는 것보다 더 가리는 쪽이 낫다. */
  private static final List<String> SECRET_NAME_PARTS =
      List.of(
          "key",
          "token",
          "secret",
          "password",
          "passwd",
          "pwd",
          "credential",
          "signature",
          "authorization");

  /** 응답에서 값만으로 지우는 최소 길이 — 이보다 짧은 값(code=1234, sortKey=createdAt)은 응답의 평범한 숫자·필드 이름과 겹친다. */
  private static final int MIN_BARE_ECHO_LENGTH = 16;

  /** 짧아서 포함으로 보면 {@code author} 같은 이름까지 걸리므로 이름 전체가 같을 때만 비밀이다. */
  private static final Set<String> SECRET_NAMES =
      Set.of("auth", "sig", "pass", "pw", "jwt", "code");

  private BaseUrlQuerySecrets() {}

  /**
   * 쿼리·프래그먼트의 {@code 이름=값} 한 조각(인코딩된 글자 그대로).
   *
   * @param rawName 첫 {@code =} 앞. {@code =} 가 없으면 조각 전체
   * @param rawValue 첫 {@code =} 뒤. {@code =} 가 없으면 null
   */
  private record Param(String rawName, String rawValue) {

    /** 조각 하나를 첫 {@code =} 에서 이름·값으로 나눈다. */
    static Param of(String piece) {
      int eq = piece.indexOf('=');
      return eq < 0
          ? new Param(piece, null)
          : new Param(piece.substring(0, eq), piece.substring(eq + 1));
    }

    /** 판정·짝짓기에 쓰는 퍼센트 디코딩한 이름. */
    String name() {
      return BaseUrlUserInfo.decode(rawName);
    }

    /** 가려야 할 비밀인지 — 비밀 이름이고 값이 비어 있지 않다. */
    boolean isSecret() {
      if (rawValue == null || rawValue.isEmpty()) return false;
      String name = name().toLowerCase(Locale.ROOT);
      // 「keyword」 는 key 가 들었어도 검색어라 지우고 본다(WD-1999) — searchKeyword 는 평범하고 api_key 는 그대로 비밀이다.
      String parts = name.replace("keyword", "");
      return SECRET_NAMES.contains(name) || SECRET_NAME_PARTS.stream().anyMatch(parts::contains);
    }

    /** 값이 정확히 가린 값인지(이름 무관) — 인코딩된 {@code %2A%2A%2A%2A} 도 같다. */
    boolean isExactMask() {
      return rawValue != null
          && AuthQueryMasker.PASSWORD_MASK.equals(BaseUrlUserInfo.decode(rawValue));
    }

    /** 화면에서 온 가린 값인지 — 정확히 {@code ****} 이거나, 비밀 이름의 값이 {@code ****} 로 시작한다(일부만 고친 값). */
    boolean isMasked() {
      return isExactMask()
          || (isSecret() && AuthQueryMasker.isMasked(BaseUrlUserInfo.decode(rawValue)));
    }

    /** 이름은 그대로 두고 값(인코딩된 글자 그대로)만 바꾼 조각. */
    Param withValue(String raw) {
      return new Param(rawName, raw);
    }

    /** 되울린 응답에서 지울 것 — {@code 이름=값} 은 길이와 무관하게, 값만 나온 것은 긴 값일 때만. 디코딩한 모양도 함께 준다. */
    Stream<EchoedSecret> echoes() {
      return Stream.of(this, new Param(name(), BaseUrlUserInfo.decode(rawValue)))
          .flatMap(
              p -> {
                EchoedSecret named =
                    new EchoedSecret(p.text(), p.withValue(AuthQueryMasker.PASSWORD_MASK).text());
                return p.rawValue().length() < MIN_BARE_ECHO_LENGTH
                    ? Stream.of(named)
                    : Stream.of(
                        named, new EchoedSecret(p.rawValue(), AuthQueryMasker.PASSWORD_MASK));
              });
    }

    /** 조각을 원래 글자 모양으로 되돌린다. */
    String text() {
      return rawValue == null ? rawName : rawName + "=" + rawValue;
    }
  }

  /**
   * URL 을 나눈 조각.
   *
   * @param base 쿼리·프래그먼트 앞부분(글자 그대로)
   * @param query 쿼리 조각. {@code ?} 가 없으면 null
   * @param fragment 프래그먼트 조각. {@code #} 가 없으면 null
   */
  private record Url(String base, List<Param> query, List<Param> fragment) {

    /** URL 을 앞부분·쿼리·프래그먼트로 나눈다. */
    static Url of(String url) {
      int hash = url.indexOf('#');
      String head = hash < 0 ? url : url.substring(0, hash);
      int question = head.indexOf('?');
      return new Url(
          question < 0 ? head : head.substring(0, question),
          question < 0 ? null : params(head.substring(question + 1)),
          hash < 0 ? null : params(url.substring(hash + 1)));
    }

    /** {@code &} 로 나눈다 — 빈 조각도 남겨야({@code -1}) 다시 이었을 때 글자가 같다. */
    private static List<Param> params(String section) {
      return Arrays.stream(section.split("&", -1)).map(Param::of).toList();
    }

    /** 가린 값이 하나라도 있는지. */
    boolean hasMasked() {
      return hasMasked(query) || hasMasked(fragment);
    }

    /** 쿼리 또는 프래그먼트 한 자리에 가린 값이 있는지. */
    private static boolean hasMasked(List<Param> params) {
      return params != null && params.stream().anyMatch(Param::isMasked);
    }

    /** 나눈 조각을 다시 이어 URL 을 만든다. */
    String text() {
      return base
          + (query == null ? "" : "?" + join(query))
          + (fragment == null ? "" : "#" + join(fragment));
    }

    /** 조각들을 {@code &} 로 잇는다. */
    private static String join(List<Param> params) {
      return params.stream().map(Param::text).collect(Collectors.joining("&"));
    }
  }

  /** 쿼리·프래그먼트의 비밀 값만 {@code ****} 로 가린다. null 이면 null. */
  public static String mask(String url) {
    if (url == null) return null;
    Url u = Url.of(url);
    return new Url(u.base(), maskParams(u.query()), maskParams(u.fragment())).text();
  }

  /** 한 자리(쿼리·프래그먼트)의 비밀 값만 {@code ****} 로 바꾼다. 그 자리가 없으면 null. */
  private static List<Param> maskParams(List<Param> params) {
    if (params == null) return null;
    return params.stream()
        .map(p -> p.isSecret() ? p.withValue(AuthQueryMasker.PASSWORD_MASK) : p)
        .toList();
  }

  /**
   * 대상이 응답에 되울릴 수 있는 글자와 그 자리에 보일 글자.
   *
   * @param text 찾아 지울 글자({@code 이름=값} 또는 긴 값)
   * @param mask 대신 보일 글자 — 끝 4자를 남기지 않는다(짧은 값은 끝 4자가 비밀 전부다)
   */
  public record EchoedSecret(String text, String mask) {}

  /**
   * 쿼리·프래그먼트의 비밀들 — 대상이 요청 URL 을 응답에 되울릴 때(「next」 링크·Location) 화면용 가림에 더한다(WD-1999). URL 에 적힌 글자와
   * 퍼센트 디코딩한 글자를 모두 주며, 겹쳐도 긴 것부터 지워지게 긴 순서다. 짧은 값은 응답의 평범한 글자까지 바꾸지 않게 {@code 이름=값} 모양만 준다. 이미 가린
   * 값({@code ****})은 뺀다. null 이면 빈 목록.
   */
  public static List<EchoedSecret> echoedSecrets(String url) {
    if (url == null) return List.of();
    Url u = Url.of(url);
    return Stream.of(u.query(), u.fragment())
        .filter(params -> params != null)
        .flatMap(List::stream)
        .filter(p -> p.isSecret() && !p.isExactMask())
        .flatMap(Param::echoes)
        .distinct()
        .sorted(Comparator.comparingInt((EchoedSecret e) -> e.text().length()).reversed())
        .toList();
  }

  /** 응답·화면·기록에 내보낼 표시용 URL — 사용자 정보 비밀번호와 쿼리·프래그먼트 비밀을 모두 가린다. */
  public static String maskAll(String url) {
    return mask(BaseUrlUserInfo.mask(url));
  }

  /** 쿼리·프래그먼트에 가린 값이 있는지 — 가린 값이 실제 값으로 저장되지 않게 거절하는 데 쓴다. */
  public static boolean hasMaskedValue(String url) {
    return url != null && Url.of(url).hasMasked();
  }

  /**
   * 요청 URL 의 가린 값을 저장된 값(인코딩 그대로)으로 되살린 URL. 가린 값이 없으면 요청 그대로이고, 하나라도 되살릴 수 없으면 빈 값이다(요청이 null 이어도
   * 빈 값).
   *
   * <p><b>왜 조건이 있나.</b> 저장된 비밀이 다른 서버로 가지 않게 {@link BaseUrlUserInfo#sameAddress 같은 주소} 일 때만 되살린다.
   * 같은 이름이 여러 번 나오면 순번으로 짝을 짓기 때문에 쿼리(또는 프래그먼트) 안의 그 이름 개수가 요청·저장에서 같아야 한다. 값이 정확히 {@code ****} 가
   * 아니면 ({@code ****abc}) 어느 값인지 알 수 없어 되살리지 않는다.
   *
   * @param requested 요청 baseUrl
   * @param stored 저장된 원래 baseUrl
   */
  public static Optional<String> restoreStored(String requested, String stored) {
    if (!hasMaskedValue(requested)) return Optional.ofNullable(requested);
    if (!BaseUrlUserInfo.sameAddress(requested, stored)) return Optional.empty();
    Url rq = Url.of(requested);
    Url st = Url.of(stored);
    List<Param> query = restoreParams(rq.query(), st.query());
    List<Param> fragment = restoreParams(rq.fragment(), st.fragment());
    Url restored = new Url(rq.base(), query, fragment);
    // 되살리지 못한 자리는 가린 값이 그대로 남아 있다.
    return restored.hasMasked() ? Optional.empty() : Optional.of(restored.text());
  }

  /** 쿼리 또는 프래그먼트 한 자리를 되살린다. 조건이 안 맞는 조각은 가린 채로 둔다. */
  private static List<Param> restoreParams(List<Param> requested, List<Param> stored) {
    if (requested == null || stored == null) return requested;
    List<Param> out = new ArrayList<>(requested.size());
    for (int i = 0; i < requested.size(); i++) {
      Param p = requested.get(i);
      if (p.isExactMask()) {
        List<Param> sameRequested = named(requested, p.name());
        List<Param> sameStored = named(stored, p.name());
        if (sameRequested.size() == sameStored.size()) {
          int order = named(requested.subList(0, i), p.name()).size();
          String raw = sameStored.get(order).rawValue();
          if (!raw.isEmpty()) p = p.withValue(raw);
        }
      }
      out.add(p);
    }
    return out;
  }

  /** 디코딩한 이름이 같은 {@code 이름=값} 조각들(순서 유지). */
  private static List<Param> named(List<Param> params, String name) {
    return params.stream().filter(p -> p.rawValue() != null && p.name().equals(name)).toList();
  }
}

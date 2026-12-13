package com.smartfirehub.dataset.storage;

import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.springframework.stereotype.Component;

/**
 * 외부 저장소 계정 비밀번호 생성기(WD-73).
 *
 * <p>24자, 영문 대소문자+숫자만, 첫 글자는 영문이다. 특수문자를 빼는 이유는 SQL 에서 {@code IDENTIFIED BY "…"} 로 큰따옴표 인용해 넣을 때
 * 이스케이프 문제가 생기지 않게 하기 위함이고, 첫 글자를 영문으로 고정하는 이유는 일부 DB 가 숫자로 시작하는 비밀번호를 거부하기 때문이다.
 */
@Component
public class DataStorePasswordGenerator {

  private static final String UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  private static final String LOWER = "abcdefghijklmnopqrstuvwxyz";
  private static final String LETTERS = UPPER + LOWER;
  private static final String DIGITS = "0123456789";
  private static final String ALNUM = LETTERS + DIGITS;

  /**
   * MySQL 비밀번호에 쓰는 특수문자. 따옴표·백슬래시·백틱·{@code %}·공백은 SQL 문자열 리터럴이나 URL 에서 이스케이프가 필요하므로 뺀 안전
   * 집합이다. 계정 계획의 비밀번호 검증이 같은 집합을 쓴다.
   */
  public static final String MYSQL_SPECIALS = "_-.";

  private static final String MYSQL_ALPHABET = ALNUM + MYSQL_SPECIALS;
  private static final int LENGTH = 24;

  private final SecureRandom random;

  /** 운영용: 암호학적으로 안전한 난수원을 쓴다. */
  public DataStorePasswordGenerator() {
    this(new SecureRandom());
  }

  /** 테스트용: 난수원을 주입한다. */
  DataStorePasswordGenerator(SecureRandom random) {
    this.random = random;
  }

  /** 규칙에 맞는 비밀번호 한 개를 만든다. */
  public String generate() {
    StringBuilder sb = new StringBuilder(LENGTH);
    sb.append(LETTERS.charAt(random.nextInt(LETTERS.length())));
    for (int i = 1; i < LENGTH; i++) {
      sb.append(ALNUM.charAt(random.nextInt(ALNUM.length())));
    }
    return sb.toString();
  }

  /**
   * MySQL 계정용 비밀번호 한 개를 만든다. 24자이고 대문자·소문자·숫자·특수문자({@value #MYSQL_SPECIALS}) 를 각 1개 이상 반드시
   * 포함한다. MySQL 기본 설치의 {@code validate_password}(MEDIUM)가 이 네 종류를 모두 요구하기 때문이다.
   * {@link #generate()} 의 출력은 바꾸지 않는다(Tibero 용).
   */
  public String generateForMysql() {
    // 네 종류를 한 글자씩 먼저 뽑고, 나머지는 전체 문자 집합에서 채운 뒤 섞어 위치를 무작위로 만든다.
    List<Character> chars = new ArrayList<>(LENGTH);
    for (String characterClass : List.of(UPPER, LOWER, DIGITS, MYSQL_SPECIALS)) {
      chars.add(characterClass.charAt(random.nextInt(characterClass.length())));
    }
    while (chars.size() < LENGTH) {
      chars.add(MYSQL_ALPHABET.charAt(random.nextInt(MYSQL_ALPHABET.length())));
    }
    Collections.shuffle(chars, random);
    StringBuilder sb = new StringBuilder(LENGTH);
    chars.forEach(sb::append);
    return sb.toString();
  }
}

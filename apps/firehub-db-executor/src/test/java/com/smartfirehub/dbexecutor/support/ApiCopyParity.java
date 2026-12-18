package com.smartfirehub.dbexecutor.support;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * api 클래스를 복사해 쓰는 db-executor 클래스의 복사본 대조 도우미. 복사본은 첫 줄(package 선언)만 달라야 한다 — 두 쪽이 같은 SQL 을 다르게
 * 판정하면 api 검증을 통과한 문장을 실행기가 다르게 해석하기 때문이다. api 소스를 모듈 기준 상대 경로로 직접 읽어 대조한다(사본을 두지 않는다 — 한쪽만 바뀌면 시험이
 * 깨진다).
 */
public final class ApiCopyParity {

  private ApiCopyParity() {}

  /**
   * 실행기 복사본이 api 원본과 package 줄만 다르고 글자까지 같은지 확인한다.
   *
   * @param api api 원본 소스 경로
   * @param executor db-executor 복사본 소스 경로
   */
  public static void assertCopyOfApi(Path api, Path executor) throws IOException {
    String name = executor.getFileName().toString().replaceFirst("\\.java$", "");
    assertThat(withoutPackageLine(executor))
        .as("db-executor " + name + " 가 api 복사본과 갈라졌다 — 두 곳을 같이 고친다")
        .isEqualTo(withoutPackageLine(api));
  }

  /** 첫 줄(package 선언)을 뺀 본문. 줄 끝 문자는 LF 로 맞춘다. */
  private static String withoutPackageLine(Path p) throws IOException {
    String text = Files.readString(p, StandardCharsets.UTF_8).replace("\r\n", "\n");
    assertThat(text).as(p + " 첫 줄").startsWith("package ");
    return text.substring(text.indexOf('\n') + 1);
  }
}

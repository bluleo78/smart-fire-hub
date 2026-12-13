package com.smartfirehub.dataset.storage;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** 생성 비밀번호 규칙(24자, 영문+숫자, 첫 글자 영문) 검증. */
class DataStorePasswordGeneratorTest {

  private final DataStorePasswordGenerator generator = new DataStorePasswordGenerator();

  @Test
  void generate_is24AlphanumericStartingWithLetter() {
    for (int i = 0; i < 1000; i++) {
      assertThat(generator.generate()).matches("^[A-Za-z][A-Za-z0-9]{23}$");
    }
  }

  /** MySQL 용은 validate_password(MEDIUM) 를 만족하도록 네 종류를 항상 포함하고, 허용 문자 밖은 쓰지 않는다. */
  @Test
  void generateForMysql_hasAllFourClassesAndSafeAlphabet() {
    for (int i = 0; i < 5000; i++) {
      String pw = generator.generateForMysql();
      assertThat(pw).hasSize(24).matches("^[A-Za-z0-9_.-]{24}$");
      assertThat(pw).containsPattern("[A-Z]").containsPattern("[a-z]");
      assertThat(pw).containsPattern("[0-9]").containsPattern("[_.-]");
    }
  }

  @Test
  void generateForMysql_differsAcrossCalls() {
    assertThat(generator.generateForMysql()).isNotEqualTo(generator.generateForMysql());
  }

  @Test
  void generate_differsAcrossCalls() {
    assertThat(generator.generate()).isNotEqualTo(generator.generate());
  }
}

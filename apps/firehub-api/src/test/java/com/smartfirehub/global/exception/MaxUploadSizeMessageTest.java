package com.smartfirehub.global.exception;

import static org.assertj.core.api.Assertions.assertThat;

import org.apache.tomcat.util.http.InvalidParameterException;
import org.apache.tomcat.util.http.fileupload.impl.FileCountLimitExceededException;
import org.apache.tomcat.util.http.fileupload.impl.FileSizeLimitExceededException;
import org.apache.tomcat.util.http.fileupload.impl.FileUploadIOException;
import org.apache.tomcat.util.http.fileupload.impl.SizeLimitExceededException;
import org.junit.jupiter.api.Test;
import org.springframework.web.multipart.MaxUploadSizeExceededException;

/**
 * 업로드 거절 문구 단위 시험(WD-1930). 파일 이름이 길어 파트 헤더 한도에 걸린 요청도 「파일이 너무 크다」고 답하던 문제 때문에, 거절 까닭과 실제 한도에 맞는
 * 문구를 고정한다. 실제 Tomcat 이 내는 사슬은 LongFileNameUploadHttpTest 가 확인한다.
 */
class MaxUploadSizeMessageTest {

  private static final long MB_512 = 512L * 1024 * 1024;

  private static final String SIZE_512 = "업로드 크기가 허용 한도(512MB)를 초과했습니다. 파일을 줄이거나 나누어 업로드해주세요.";

  /** Tomcat 예외를 컨테이너(InvalidParameterException, 413)와 Spring 예외로 감싼 뒤 문구를 구한다. */
  private static String messageFor(Exception tomcat) {
    return GlobalExceptionHandler.maxUploadExceededMessage(
        new MaxUploadSizeExceededException(-1, new InvalidParameterException(tomcat, 413)));
  }

  @Test
  void partHeaderOverflow_saysNameTooLong() {
    // 원인이 한 겹 더 감싸여 와도 사슬을 따라가 찾는다.
    Exception header =
        new FileUploadIOException(
            new SizeLimitExceededException(
                "Header section has more than 512 bytes (maybe it is not properly terminated)",
                513,
                512));

    assertThat(messageFor(header)).isEqualTo("파일 이름이 너무 깁니다. 이름을 줄여 다시 업로드해주세요.");
  }

  @Test
  void tooManyParts_saysCount() {
    assertThat(messageFor(new FileCountLimitExceededException("attachment", 50)))
        .isEqualTo("한 번에 올릴 수 있는 항목 수를 초과했습니다. 나누어 업로드해주세요.");
  }

  @Test
  void fileTooLarge_usesPermittedSize() {
    assertThat(messageFor(new FileSizeLimitExceededException("file too large", 1, MB_512)))
        .isEqualTo(SIZE_512);
  }

  @Test
  void requestTooLarge_usesPermittedSize() {
    Exception tooLarge =
        new SizeLimitExceededException(
            "the request was rejected because its size (1) exceeds the configured maximum"
                + " (536870912)",
            1,
            MB_512);

    assertThat(messageFor(tooLarge)).isEqualTo(SIZE_512);
  }

  @Test
  void noTomcatCause_usesSpringLimit() {
    assertThat(
            GlobalExceptionHandler.maxUploadExceededMessage(
                new MaxUploadSizeExceededException(50L * 1024 * 1024)))
        .isEqualTo("업로드 크기가 허용 한도(50MB)를 초과했습니다. 파일을 줄이거나 나누어 업로드해주세요.");
  }

  @Test
  void unknownLimit_hasNoNumber() {
    assertThat(
            GlobalExceptionHandler.maxUploadExceededMessage(new MaxUploadSizeExceededException(-1)))
        .isEqualTo("업로드 요청이 허용 한도를 초과했습니다.");
  }
}

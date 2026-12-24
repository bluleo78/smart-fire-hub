package com.smartfirehub.file.controller;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.SecurityFixture;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.text.Normalizer;
import java.util.Collections;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.security.crypto.password.PasswordEncoder;
import tools.jackson.databind.ObjectMapper;

/**
 * WD-1930: 실제 Tomcat 을 거치는 업로드 시험. 파트 헤더·파트 수·요청 크기 한도는 Tomcat 의 multipart 파서가 판정하므로 MockMvc 로는 지나지
 * 않는다. 거절 문구를 가르는 「Header section」 머리말도 실제 파서가 붙이는 것이라 여기서만 확인된다. 인증 없이 보내면 401 만 확인하게 되므로 모든 요청은
 * 인증한다.
 */
class LongFileNameUploadHttpTest extends IntegrationTestBase {

  private static final String BOUNDARY = "wd1930boundary";

  private static final String NAME_TOO_LONG = "파일 이름이 너무 깁니다. 이름을 줄여 다시 업로드해주세요.";

  @LocalServerPort private int port;

  @Autowired private DSLContext dsl;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private PasswordEncoder passwordEncoder;

  private SecurityFixture fx;
  private long user;

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, passwordEncoder);
    user = fx.createUser("wd1930-");
    TestUsers.grantRole(dsl, fixtureTransactionTemplate, user, DEFAULT_TEST_TENANT_ID, "ADMIN");
  }

  @AfterEach
  void tearDown() {
    // uploaded_files 는 RLS 대상이라 테넌트 트랜잭션 안에서 디스크 파일과 행을 함께 지운 뒤 사용자를 지운다(FK 순서).
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () -> {
          List<String> paths =
              dsl.fetch("select storage_path from uploaded_files where uploaded_by = ?", user)
                  .getValues(0, String.class);
          for (String p : paths) {
            try {
              Files.deleteIfExists(Path.of(p));
            } catch (Exception ignored) {
              // 정리 실패는 테스트 판정과 무관하다.
            }
          }
          dsl.execute("delete from uploaded_files where uploaded_by = ?", user);
        });
    fx.deleteUser(user);
  }

  /** 한글 251자 + 확장자(255자, UTF-8 757바이트) 이름은 Tomcat 기본 파트 헤더 한도 512바이트를 넘지만 올라가야 한다. */
  @Test
  void koreanName255_uploads() throws Exception {
    String name = "가".repeat(251) + ".txt";

    assertThat(uploadedName(name)).isEqualTo(name);
  }

  /** macOS 처럼 자모로 풀린(NFD) 이름은 음절당 9바이트다. 올라간 뒤 255 코드포인트로 잘리고 확장자는 남는다(WD-610). */
  @Test
  void decomposedKoreanName255_uploads() throws Exception {
    String base = Normalizer.normalize("각".repeat(251), Normalizer.Form.NFD);

    String stored = uploadedName(base + ".txt");

    assertThat(stored.codePointCount(0, stored.length())).isEqualTo(255);
    assertThat(stored).isEqualTo(base.substring(0, base.offsetByCodePoints(0, 251)) + ".txt");
  }

  /** 한도를 늘렸을 뿐 무제한이 아니다. 넘으면 크기가 아니라 이름 탓이라고 알린다. */
  @Test
  void nameOverHeaderLimit_saysNameTooLong() throws Exception {
    HttpResponse<String> res = post(List.of("a".repeat(9000) + ".txt"));

    assertRejected(res, NAME_TOO_LONG);
  }

  /** 파트 수 한도(Tomcat 기본 50)를 넘으면 항목 수 탓이라고 알린다. */
  @Test
  void tooManyParts_saysCount() throws Exception {
    HttpResponse<String> res = post(Collections.nCopies(60, "a.txt"));

    assertRejected(res, "한 번에 올릴 수 있는 항목 수를 초과했습니다. 나누어 업로드해주세요.");
  }

  /**
   * 요청이 512MB 를 1바이트 넘으면 실제 한도를 알린다. Tomcat 은 Content-Length 만 보고 거절하므로 큰 데이터를 보내지 않고, 원시 소켓으로 길이만
   * 크게 선언한다(HttpClient 는 본문과 다른 길이를 보낼 수 없다).
   */
  @Test
  void requestOver512MB_saysActualLimit() throws Exception {
    String head =
        "POST /api/v1/files HTTP/1.1\r\n"
            + "Host: localhost:"
            + port
            + "\r\nAuthorization: "
            + token()
            + "\r\nContent-Type: multipart/form-data; boundary="
            + BOUNDARY
            + "\r\nContent-Length: 536870913\r\nConnection: close\r\n\r\n"
            + "--"
            + BOUNDARY
            + "\r\n";

    String response;
    try (Socket socket = new Socket("localhost", port)) {
      socket.setSoTimeout(30_000);
      OutputStream out = socket.getOutputStream();
      out.write(head.getBytes(StandardCharsets.UTF_8));
      out.flush();
      response = readChunkedResponse(socket.getInputStream());
    }

    assertThat(response).startsWith("HTTP/1.1 400");
    // 본문이 chunked 로 올 수 있어 JSON 파싱 대신 문구 전체가 message 값으로 들어 있는지 본다.
    assertThat(response).contains("\"message\":\"업로드 크기가 허용 한도(512MB)를 초과했습니다. 파일을 줄이거나 나누어 업로드해주세요.\"");
  }

  /**
   * 마지막 청크까지만 읽는다. Tomcat 은 응답을 바로 보낸 뒤에도 선언된 본문의 나머지를 비우려고 연결을 열어 두므로, EOF 까지 읽으면 읽기 시간 초과가 난다.
   */
  private static String readChunkedResponse(InputStream in) throws IOException {
    ByteArrayOutputStream got = new ByteArrayOutputStream();
    byte[] buf = new byte[4096];
    for (int n; (n = in.read(buf)) != -1; ) {
      got.write(buf, 0, n);
      if (got.toString(StandardCharsets.UTF_8).endsWith("\r\n0\r\n\r\n")) {
        break;
      }
    }
    return got.toString(StandardCharsets.UTF_8);
  }

  /** 파일 하나를 올려 200 을 확인하고 응답의 originalName 을 돌려준다. */
  private String uploadedName(String fileName) throws Exception {
    HttpResponse<String> res = post(List.of(fileName));

    assertThat(res.statusCode()).as(res.body()).isEqualTo(200);
    return objectMapper.readTree(res.body()).get(0).get("originalName").asText();
  }

  private void assertRejected(HttpResponse<String> res, String message) {
    assertThat(res.statusCode()).as(res.body()).isEqualTo(400);
    assertThat(objectMapper.readTree(res.body()).get("message").asText()).isEqualTo(message);
  }

  /** 브라우저처럼 filename 에 원시 UTF-8 을 담은 multipart 본문을 직접 만들어 보낸다. 파트마다 1바이트 text/plain 이다. */
  private HttpResponse<String> post(List<String> fileNames) throws Exception {
    ByteArrayOutputStream body = new ByteArrayOutputStream();
    for (String fileName : fileNames) {
      String part =
          "--"
              + BOUNDARY
              + "\r\nContent-Disposition: form-data; name=\"files\"; filename=\""
              + fileName
              + "\"\r\nContent-Type: text/plain\r\n\r\nx\r\n";
      body.write(part.getBytes(StandardCharsets.UTF_8));
    }
    body.write(("--" + BOUNDARY + "--\r\n").getBytes(StandardCharsets.UTF_8));

    HttpRequest req =
        HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/v1/files"))
            .header("Authorization", token())
            .header("Content-Type", "multipart/form-data; boundary=" + BOUNDARY)
            .POST(HttpRequest.BodyPublishers.ofByteArray(body.toByteArray()))
            .build();
    try (HttpClient client = HttpClient.newHttpClient()) {
      return client.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
    }
  }

  private String token() {
    return "Bearer " + jwt.generateAccessToken(user, "u" + user, DEFAULT_TEST_TENANT_ID);
  }
}

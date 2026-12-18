plugins {
    java
    id("org.springframework.boot") version "4.1.2"
    id("io.spring.dependency-management") version "1.1.7"
    id("com.diffplug.spotless") version "6.25.0"
}

group = "com.smartfirehub"
version = "0.0.1-SNAPSHOT"

java {
    sourceCompatibility = JavaVersion.VERSION_21
    targetCompatibility = JavaVersion.VERSION_21
}

repositories {
    mavenCentral()
}

dependencies {
    // Boot 4 에서 spring-boot-starter-web 은 spring-boot-starter-webmvc 로 이름이 바뀌었다(옛 이름은 deprecated 별칭).
    implementation("org.springframework.boot:spring-boot-starter-webmvc")
    // Jackson 3(tools.jackson) — webmvc 스타터가 spring-boot-starter-jackson 을 끌어오므로 별도 의존이 필요 없다(WD-793, Jackson 2 호환 모듈 제거).
    implementation("org.springframework.boot:spring-boot-starter-actuator")
    // HikariCP 직접 사용 — spring-boot-starter-jdbc 를 쓰지 않아 DataSource 자동 구성이 끼어들지 않는다(메타 DB 없음).
    implementation("com.zaxxer:HikariCP")
    // Tibero JDBC 드라이버 — Maven Central 에 없고 라이선스상 저장소에 커밋하지 않는다(*.jar 는 gitignore).
    // apps/firehub-db-executor/libs/ 에 커밋된 Tibero JDBC(tibero*.jar)를 런타임 클래스패스에 포함한다.
    // libs 가 비어 있어도 fileTree 는 빈 집합이라 빌드·테스트는 동작한다(health 는 DOWN).
    runtimeOnly(fileTree("libs") { include("tibero*.jar") })
    // MySQL JDBC 드라이버(WD-1515) — 버전은 Spring Boot BOM 이 관리한다(api 와 같다).
    runtimeOnly("com.mysql:mysql-connector-j")

    testImplementation("org.springframework.boot:spring-boot-starter-test")
    // Boot 4 는 @AutoConfigureMockMvc 를 webmvc-test 모듈로 뺐다.
    testImplementation("org.springframework.boot:spring-boot-starter-webmvc-test")
    testRuntimeOnly(fileTree("libs") { include("tibero*.jar") })
    // MySQL 저장소 시험용 격리 컨테이너(WD-1515) — api 와 같은 Testcontainers 2(모듈 이름에 testcontainers- 접두).
    testImplementation("org.testcontainers:testcontainers-junit-jupiter")
    testImplementation("org.testcontainers:testcontainers-mysql")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

tasks.withType<Test> {
    useJUnitPlatform()
    // 로컬 OrbStack 소켓이 있으면 시험 JVM 에 Docker 연결 정보를 넘긴다(api build.gradle.kts 와 같다).
    val orbStackSocket = File(System.getProperty("user.home"), ".orbstack/run/docker.sock")
    if (System.getenv("DOCKER_HOST") == null && orbStackSocket.exists()) {
        environment("DOCKER_HOST", "unix://${orbStackSocket.absolutePath}")
        environment("TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE", "/var/run/docker.sock")
    }
    // Testcontainers 가 데몬이 받는 API 버전으로 요청하게 한다(기본 1.32 는 최신 데몬이 거절, WD-762). api 와 같은 값.
    systemProperty("api.version", "1.44")
    // Jackson 골든 시험(WD-793)이 골든 파일을 다시 쓰게 하는 스위치만 Gradle 속성(-PjacksonGoldenWrite=true)에서 시험 JVM 으로 넘긴다.
    // 평소(속성 없음)에는 비교만 한다.
    providers.gradleProperty("jacksonGoldenWrite").orNull?.let { systemProperty("jackson.golden.write", it) }
}

spotless {
    java {
        target("src/main/java/**/*.java", "src/test/java/**/*.java")
        // api 원본을 패키지 줄만 바꿔 복사한 파일 — 서식을 맞추면 글자 패리티 시험(MysqlSqlGuardCopyParityTest)이 깨진다.
        // api 원본이 서식 규칙(javadoc 줄바꿈)에 어긋나 있어 이 파일만 spotless 에서 뺀다. 원본을 고치면 이 제외도 지운다.
        targetExclude("src/main/java/com/smartfirehub/dbexecutor/sql/MysqlSqlGuard.java")
        googleJavaFormat("1.34.1")
    }
}

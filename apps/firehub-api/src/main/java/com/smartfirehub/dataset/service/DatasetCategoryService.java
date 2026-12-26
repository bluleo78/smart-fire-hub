package com.smartfirehub.dataset.service;

import com.smartfirehub.dataset.dto.CategoryRequest;
import com.smartfirehub.dataset.dto.CategoryResponse;
import com.smartfirehub.dataset.dto.DatasetResponse;
import com.smartfirehub.dataset.exception.CategoryInUseException;
import com.smartfirehub.dataset.exception.CategoryNotFoundException;
import com.smartfirehub.dataset.exception.DuplicateDatasetNameException;
import com.smartfirehub.dataset.repository.DatasetCategoryRepository;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.dataset.repository.DatasetSort;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.validation.TextRules;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.function.Supplier;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@RequiredArgsConstructor
public class DatasetCategoryService {

  private final DatasetCategoryRepository categoryRepository;

  /** 카테고리 생성·수정·삭제 감사(WD-464). */
  private final DatasetCategoryAuditRecorder auditRecorder;

  /** 삭제를 막는 데이터셋의 건수·이름을 조회자 가시성 기준으로 읽는다(WD-1569). */
  private final DatasetRepository datasetRepository;

  /** 현재 조회자가 볼 수 있는 데이터셋 범위(WD-155) — 숨긴 데이터셋의 이름·건수를 문구에 싣지 않기 위함. */
  private final DatasetAccessGuard datasetAccessGuard;

  // RLS 가 걸린 dataset_category 를 읽는다 — 트랜잭션이 없으면 GUC 미설정으로 조용히 0행이 된다.
  @Transactional(readOnly = true)
  public List<CategoryResponse> getAllCategories() {
    return categoryRepository.findAll();
  }

  // RLS 가 걸린 dataset_category 를 읽는다 — 트랜잭션이 없으면 GUC 미설정으로 조용히 0행이 된다.
  @Transactional(readOnly = true)
  public CategoryResponse getCategoryById(Long id) {
    return categoryRepository.findById(id).orElseThrow(() -> new CategoryNotFoundException());
  }

  /** 이름에 제어 문자(줄바꿈·탭 등)가 들었을 때의 400 문구(WD-241). */
  static final String CONTROL_CHAR_NAME_MESSAGE = "카테고리 이름에 줄바꿈·탭 같은 제어 문자를 쓸 수 없습니다.";

  /** 보이는 글자가 없는 이름일 때의 400 문구 — CategoryRequest 의 필수 문구와 같다(WD-2067). */
  static final String BLANK_NAME_MESSAGE = CategoryRequest.NAME_REQUIRED_MESSAGE;

  /** 이름 길이 초과 400 문구 — CategoryRequest 의 @Size 문구와 같다. */
  static final String NAME_TOO_LONG_MESSAGE = "카테고리 이름은 50자 이하여야 합니다.";

  /** 카테고리 이름 최대 길이(dataset_category.name VARCHAR(50)) — CategoryRequest 의 @Size 와 같다. */
  private static final int NAME_MAX_LENGTH = 50;

  /**
   * 카테고리를 만든다.
   *
   * @param userId 행위자 — 감사 기록용(WD-464)
   */
  @Transactional
  public CategoryResponse createCategory(String name, String description, Long userId) {
    String normalized = normalizeName(name);
    // 중복은 앞뒤 공백·대소문자를 무시하고 본다(WD-241) — 「 행정 」·「Admin」/「admin」이 별개로 쌓이지 않게.
    if (categoryRepository.existsByName(normalized)) {
      throw DuplicateDatasetNameException.categoryName();
    }
    CategoryResponse created =
        translateNameRace(() -> categoryRepository.save(normalized, description));
    // 감사(WD-464) — 저장이 끝난 뒤 같은 트랜잭션에서 남긴다(이름 충돌 409 면 남지 않는다).
    auditRecorder.created(userId, created.id(), created.name());
    return created;
  }

  /**
   * 카테고리 이름·설명을 고친다.
   *
   * @param userId 행위자 — 감사 기록용(WD-464)
   */
  @Transactional
  public void updateCategory(Long id, String name, String description, Long userId) {
    updateCategory(id, name, description, null, userId);
  }

  /**
   * 카테고리 이름·설명을 고친다 — 편집 기준이 있으면 그사이 바뀐 값을 덮지 않는다(WD-1953).
   *
   * @param expected 수정 창이 본 값. null 이면 비교하지 않는다
   * @param userId 행위자 — 감사 기록용(WD-464)
   */
  @Transactional
  public void updateCategory(
      Long id, String name, String description, CategoryRequest.Expected expected, Long userId) {
    // WD-1953: 행 잠금(없으면 404)을 먼저 잡고 저장 전 값을 읽는다 — 같은 기준의 동시 저장 둘이 모두 통과하지 못한다. 잠금 전에는 읽지
    // 않는다(MyBatis 로컬 캐시가 잠금 전 값을 다시 돌려준다).
    if (!categoryRepository.lockById(id)) {
      throw new CategoryNotFoundException();
    }
    CategoryResponse before =
        categoryRepository.findById(id).orElseThrow(() -> new CategoryNotFoundException());
    // 이름 형식·중복 검증보다 앞 — 옛 화면의 저장은 검증 오류가 아니라 충돌로 알린다
    requireExpected(expected, name, description, before);
    String normalized = normalizeName(name);

    // 자기 자신을 제외한 다른 카테고리에 같은 이름(앞뒤 공백·대소문자 무시)이 있는지 확인한다. 자기 자신은 빼므로, 공백 든 옛 이름을
    // 가진 카테고리를 웹 편집창(이름을 trim 해 보냄)에서 설명만 고쳐 저장해도 통과하고, 이름은 trim 된 값으로 바뀐다(WD-241).
    if (categoryRepository.existsByNameExcludingId(normalized, id)) {
      throw DuplicateDatasetNameException.categoryName();
    }

    translateNameRace(
        () -> {
          categoryRepository.update(id, normalized, description);
          return null;
        });

    // 감사(WD-464) — 저장 전후 DB 값을 비교해 바뀐 항목 이름만 남긴다. 같은 값을 다시 저장하면 남기지 않는다(앞뒤 공백만 다른 옛 이름을 정리한 저장은
    // 이름이 실제로 바뀌었으므로 남긴다).
    CategoryResponse after =
        categoryRepository.findById(id).orElseThrow(() -> new CategoryNotFoundException());
    List<String> changed = new ArrayList<>();
    if (!Objects.equals(before.name(), after.name())) changed.add("name");
    if (!Objects.equals(before.description(), after.description())) changed.add("description");
    auditRecorder.updated(userId, id, after.name(), changed);
  }

  /** 편집 충돌 문구(WD-1953). */
  private static final String CONFLICT_MESSAGE =
      "이 카테고리는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.";

  /** 저장이 바꾸려는 칸을 화면이 본 뒤 남도 바꿨으면 409(WD-1953). PUT 이 전체 교체라 두 칸을 모두 본다. 기준이 없으면 비교하지 않는다. */
  private static void requireExpected(
      CategoryRequest.Expected expected,
      String name,
      String description,
      CategoryResponse current) {
    if (expected == null) {
      return;
    }
    String requestedName = name == null ? null : name.strip();
    if (overwritesOthersChange(requestedName, expected.name(), current.name())
        || overwritesOthersChange(description, expected.description(), current.description())) {
      throw new EditConflictException(CONFLICT_MESSAGE);
    }
  }

  /** 요청 값도 화면이 본 값도 지금 값과 다른가 — 요청이 지금 값과 같으면 잃을 것이 없다. null 과 빈 글은 같다. */
  private static boolean overwritesOthersChange(String requested, String seen, String current) {
    String now = Objects.toString(current, "");
    return !Objects.toString(requested, "").equals(now) && !Objects.toString(seen, "").equals(now);
  }

  /**
   * 카테고리 이름을 저장할 모양으로 정규화한다(WD-241). API·AI 도구가 보낸 이름도 웹과 같은 규칙을 거치게 서비스에서 한다.
   *
   * <ul>
   *   <li>제어 문자(줄바꿈·탭·NUL 등)가 어디든 들면 400 — 앞뒤에 붙은 것도 조용히 잘라 내지 않고 거부한다(목록·선택 상자에서 보이지 않는 차이가 생기지
   *       않게). 제어 문자뿐인 이름은 보이는 글자가 없어 요청 검증이 먼저 「필수」 문구로 거절한다(WD-2067).
   *   <li>앞뒤 공백(전각 공백 포함)을 걷어 낸다.
   *   <li>보이는 글자가 없거나 50자를 넘으면 요청 검증(@NotBlank·@Pattern·@Size)과 같은 문구로 400.
   * </ul>
   */
  static String normalizeName(String name) {
    if (name == null) {
      throw new IllegalArgumentException(BLANK_NAME_MESSAGE);
    }
    if (name.codePoints().anyMatch(Character::isISOControl)) {
      throw new IllegalArgumentException(CONTROL_CHAR_NAME_MESSAGE);
    }
    String stripped = name.strip();
    // WD-2067: isEmpty() 는 strip() 이 걷지 못하는 폭 없는 공백·NBSP 를 글자로 본다 — 요청 검증과 같은 판정을 쓴다.
    if (!TextRules.hasText(stripped)) {
      throw new IllegalArgumentException(BLANK_NAME_MESSAGE);
    }
    if (stripped.length() > NAME_MAX_LENGTH) {
      throw new IllegalArgumentException(NAME_TOO_LONG_MESSAGE);
    }
    return stripped;
  }

  /**
   * 사전 중복 검사와 쓰기 사이에 같은 이름이 동시에 저장된 경우를 사전 검사와 같은 409 한국어 문구로 바꾼다(WD-241).
   *
   * <p>dataset_category 의 유일 제약은 PK(id, 시퀀스)와 (tenant_id, name) 인덱스(V87), 그리고 (tenant_id,
   * lower(name)) 유일 인덱스(V174, WD-1314)뿐이라, 이 테이블 쓰기의 중복 키 위반은 이름 충돌이다. V174 인덱스가 대소문자만 다른 동시 생성·개명도
   * 막아 여기서 409 가 된다. 예외로 트랜잭션은 롤백된다.
   */
  private static <T> T translateNameRace(Supplier<T> write) {
    try {
      return write.get();
    } catch (DuplicateKeyException e) {
      throw DuplicateDatasetNameException.categoryName();
    }
  }

  /** 카테고리 삭제 거부 문구 — 조회자가 볼 수 있는 막는 데이터셋이 하나도 없을 때(숨긴 데이터셋만일 때) 쓴다(WD-155, WD-1569). */
  static final String CATEGORY_IN_USE_MESSAGE =
      "이 카테고리를 사용 중인 데이터셋이 있어 삭제할 수 없습니다. 목록에 보이지 않는 데이터셋이 연결되어 있을 수 있으니 관리자에게 문의하세요.";

  /** 문구에 이름을 싣는 최대 개수 — 넘는 건수는 「외 n개」로 줄인다(WD-1569). */
  private static final int BLOCKER_NAME_LIMIT = 3;

  /** 볼 수 있는 막는 데이터셋을 정리해도 숨긴 데이터셋이 남아 있을 때 덧붙이는 안내 — 숨긴 것의 건수·이름은 싣지 않는다(WD-155, WD-1569). */
  static final String HIDDEN_ALSO_SUFFIX =
      " 목록에 보이지 않는 데이터셋도 연결되어 있을 수 있으니, 정리한 뒤에도 막히면 관리자에게 문의하세요.";

  /**
   * 막는 데이터셋 중 조회자가 볼 수 있는 것의 건수와 이름 앞 3개(이름 오름차순)를 읽어 거부 문구를 만든다(WD-1569). 임시(TEMP) 데이터셋도 삭제를 막으므로
   * includeTemp=true 로 센다. 즐겨찾기 표시는 쓰지 않아 currentUserId 는 null.
   *
   * <p>가시성은 목록과 같은 {@code visibility()} 다 — AI 호출 중이면 AI 정책도 걸려, 모델이 볼 수 없는 데이터셋 이름이 응답에 실리지
   * 않는다(의도). 전체 건수(테넌트 안, 등급 무관)가 보이는 건수보다 많으면 숨긴 데이터셋도 막고 있다는 뜻이라, 보이는 것만 정리하면 다시 막히지 않게 숨김 안내를
   * 덧붙인다(건수는 싣지 않는다).
   */
  private String blockingMessage(Long categoryId) {
    DatasetVisibility access = datasetAccessGuard.visibility();
    long visibleCount = countBlockers(categoryId, access);
    if (visibleCount == 0) {
      return CATEGORY_IN_USE_MESSAGE;
    }
    long totalCount = countBlockers(categoryId, DatasetVisibility.UNRESTRICTED);
    List<String> names =
        datasetRepository
            .findAll(
                categoryId,
                null,
                null,
                true,
                null,
                0,
                BLOCKER_NAME_LIMIT,
                null,
                null,
                false,
                null,
                access,
                new DatasetSort(DatasetSort.Field.NAME, false))
            .stream()
            .map(DatasetResponse::name)
            .toList();
    return categoryInUseMessage(visibleCount, names, totalCount > visibleCount);
  }

  /** 카테고리를 쓰는 데이터셋(임시 포함) 수를 주어진 가시성으로 센다 — 목록과 같은 필터 규칙을 쓴다(WD-1569). */
  private long countBlockers(Long categoryId, DatasetVisibility visibility) {
    return datasetRepository.count(
        categoryId, null, null, true, null, null, null, false, null, visibility);
  }

  /**
   * 막는 데이터셋 문구를 조립한다(WD-1569). 0 이면 기존 상수 문구. 이름은 토스트 텍스트라 「」·쉼표가 들어도 이스케이프 없이 그대로 싣는다.
   *
   * @param visibleCount 조회자가 볼 수 있는 막는 데이터셋 건수
   * @param firstNames 이름 오름차순 앞쪽 이름들(최대 3개)
   * @param hiddenAlso 숨긴 데이터셋도 막고 있는가 — 참이면 숨김 안내를 덧붙인다
   */
  static String categoryInUseMessage(
      long visibleCount, List<String> firstNames, boolean hiddenAlso) {
    if (visibleCount <= 0 || firstNames.isEmpty()) {
      return CATEGORY_IN_USE_MESSAGE;
    }
    // 건수와 이름은 따로 읽어 그 사이 데이터셋이 늘면 어긋날 수 있다 — 건수가 이름 수보다 작게 보이지 않게 맞춘다.
    long shownCount = Math.max(visibleCount, firstNames.size());
    // 「」 로 감싸 쉼표로 잇는 모양은 MappingReferenceService.inUseMessage 와 같다
    String names = String.join(", ", firstNames.stream().map(n -> "「" + n + "」").toList());
    if (shownCount > firstNames.size()) {
      names += " 외 " + (shownCount - firstNames.size()) + "개";
    }
    return "이 카테고리를 사용 중인 데이터셋 "
        + shownCount
        + "개가 있어 삭제할 수 없습니다: "
        + names
        + ". 데이터셋의 카테고리를 바꾸거나 데이터셋을 삭제한 뒤 다시 시도하세요."
        + (hiddenAlso ? HIDDEN_ALSO_SUFFIX : "");
  }

  /**
   * 카테고리를 지운다 — 데이터셋이 연결돼 있으면 409.
   *
   * @param userId 행위자 — 감사 기록용(WD-464)
   */
  @Transactional
  public void deleteCategory(Long id, Long userId) {
    CategoryResponse target =
        categoryRepository.findById(id).orElseThrow(() -> new CategoryNotFoundException());

    // Check if any datasets reference this category
    boolean hasDatasets = categoryRepository.existsDatasetUsing(id);

    if (hasDatasets) {
      // 다른 "사용 중이라 삭제 불가" 케이스(DatasetInUseException)와 동일하게 한국어 메시지 +
      // 409 Conflict로 응답한다 (#518 — 영어 원문 노출 및 상태 코드 불일치 수정)
      // 연결 여부는 볼 수 없는 데이터셋까지 센다 — 숨긴 데이터셋만 든 카테고리는 목록에서 비어 보이는데도 막힌다(WD-155, 알려진
      // 한계). 볼 수 있는 막는 데이터셋이 있으면 건수·이름(앞 3개)을 문구에 싣고(WD-1569), 숨긴 것도 함께 막으면 건수 없이 숨김 안내를
      // 덧붙인다. 숨긴 것만 막을 때는 「비어 보이는데 왜 막히나」를 이해하도록 숨김 안내 문구로 답한다. 숨긴 것의 이름·건수는 싣지 않는다(WD-155).
      throw new CategoryInUseException(blockingMessage(id));
    }

    // 동시 삭제(WD-584) — 위 존재 확인은 먼저 지운 쪽이 커밋하기 전이면 통과한다. 진 쪽 DELETE 는 그 커밋을 기다린 뒤 0 행이므로, 순차 두 번째
    // 삭제와 같은 404 로 끝내고 감사를 남기지 않는다.
    if (categoryRepository.deleteById(id) == 0) {
      throw new CategoryNotFoundException();
    }
    // 감사(WD-464) — 이름은 지우기 전에 읽은 값을 쓴다. 실제로 지운 요청만 남긴다(WD-584).
    auditRecorder.deleted(userId, id, target.name());
  }
}

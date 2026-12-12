package com.smartfirehub.proactive.service.delivery;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.user.dto.UserResponse;
import com.smartfirehub.user.repository.UserRepository;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.Function;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * 스마트 작업 리포트 수신자 해석(WD-172) — 설정에 저장된 사용자 id 가운데 <b>지금 받을 수 있는 사람</b>만 남긴다: 실행 중인 워크스페이스의 ACTIVE
 * 멤버이면서 계정도 활성인 사용자.
 *
 * <p>예전에는 채널이 저장된 id 를 그대로 쓰고(채팅) 전역 {@code user} 조회로 메일 주소를 찾아(이메일), 정지·제거된 멤버에게도 리포트가 메일·앱 알림으로
 * 계속 갔다. 저장된 id 는 건드리지 않는다 — 정지를 풀거나 다시 합류하면 다시 받는다. 거르는 것은 전달 시점뿐이다.
 */
@Component
@RequiredArgsConstructor
public class ActiveRecipientResolver {

  private final UserRepository userRepository;

  /** 지정 순서를 지키며(중복 제거) 받을 수 있는 사용자만 돌려준다. 실행 테넌트 컨텍스트 안에서 부른다. */
  public List<UserResponse> activeUsers(List<Long> userIds) {
    if (userIds == null || userIds.isEmpty()) {
      return List.of();
    }
    long tenantId = TenantContext.require("리포트 수신자 해석");
    // findByIds 는 이 테넌트의 ACTIVE 멤버만 돌려준다(정지·제거 제외) — 전역 계정 비활성은 여기서 한 번 더 거른다.
    Map<Long, UserResponse> receivable =
        userRepository.findByIds(tenantId, userIds).stream()
            .filter(UserResponse::isActive)
            .collect(Collectors.toMap(UserResponse::id, Function.identity()));
    return userIds.stream().distinct().map(receivable::get).filter(Objects::nonNull).toList();
  }

  /** 주소 검색 한 번에 읽는 구성원 수 — 부분 일치라 같은 글자를 포함한 다른 주소도 섞여 오므로 페이지를 넘기며 끝까지 읽는다. */
  private static final int EMAIL_LOOKUP_PAGE_SIZE = 100;

  /**
   * 메일 주소가 같은 <b>테넌트 구성원</b>을 찾는다(WD-1459) — 외부 메일 칸에 적힌 주소가 등록 사용자의 것인지 가려 그 사용자의 열람 등급을 따르게 한다.
   *
   * <p>수신자로 고르지 않았거나 정지·비활성이어도 포함한다: 그 주소로 메일이 나가는 한 같은 사람이므로 판정에서 빠지면 안 되고, 더 넓게 찾는 쪽이 더 많이 가리는
   * 쪽(안전한 쪽)이다. 비교는 {@link EmailDeliveryChannel#addressKey} 와 같은 규칙(공백 제거·대소문자 무시)이다.
   *
   * @return 주소 키 → 그 주소를 쓰는 구성원 id(일치하는 구성원이 없는 주소는 키가 없다)
   */
  public Map<String, List<Long>> membersByEmail(Collection<String> addresses) {
    if (addresses == null || addresses.isEmpty()) {
      return Map.of();
    }
    long tenantId = TenantContext.require("리포트 수신자 해석");
    Map<String, List<Long>> result = new HashMap<>();
    for (String address : addresses) {
      if (address == null || address.isBlank()) continue;
      String key = EmailDeliveryChannel.addressKey(address);
      if (result.containsKey(key)) continue;
      List<Long> ids = new ArrayList<>();
      for (int page = 0; ; page++) {
        List<UserResponse> found =
            userRepository.findAllPaginated(tenantId, key, page, EMAIL_LOOKUP_PAGE_SIZE);
        for (UserResponse user : found) {
          if (user.email() != null && key.equals(EmailDeliveryChannel.addressKey(user.email()))) {
            ids.add(user.id());
          }
        }
        if (found.size() < EMAIL_LOOKUP_PAGE_SIZE) break;
      }
      if (!ids.isEmpty()) result.put(key, ids);
    }
    return result;
  }
}

/**
 * 실패하면 새 lazy 로 갈아 끼워 다시 받을 수 있는 lazy (WD-2007).
 * React.lazy 는 한 번 실패한 결과를 붙들고 있어, 다시 시도하려면 lazy 자체를 새로 만들어야 한다.
 */
import { type ComponentType, lazy, type LazyExoticComponent } from 'react';

import { OfflineChunkError } from './chunk-load-error';

export interface RetryableLazy {
  /** 지금 쓸 lazy — reset() 전에는 같은 참조다 */
  readonly Component: LazyExoticComponent<ComponentType>;
  /** 코드를 받아 두었는지 */
  isLoaded(): boolean;
  /**
   * 새 lazy 로 갈고 isLoaded 를 false 로 — 다음에 그릴 때 load 를 다시 부른다.
   * 경계의 onChunkError(componentDidCatch) 안에서만 부른다 — 렌더 중이나 load 실패 처리에서 부르면
   * React 가 오류 뒤 같은 렌더를 다시 시도할 때 새 lazy 를 만나 끝없이 다시 받는다.
   */
  reset(): void;
}

/** 만든 것 전부 — E2E 이어 쓰기 리셋이 한 번에 되돌린다 */
const instances = new Set<RetryableLazy>();

export function retryableLazy(load: () => Promise<{ default: ComponentType }>): RetryableLazy {
  const create = () => {
    // 받은 여부는 그 lazy 에 붙여 둔다 — reset() 전에 시작한 받기가 늦게 끝나도 새 lazy 가 받은 것으로 되지 않게
    const entry = {
      loaded: false,
      Component: lazy(async () => {
        // 실패한 import 주소는 브라우저가 새로고침 전까지 기억하므로(Chromium 147 실측), 오프라인이면 시작하지 않는다
        if (navigator.onLine === false) throw new OfflineChunkError();
        const module = await load();
        entry.loaded = true;
        return module;
      }),
    };
    return entry;
  };
  let current = create();
  const instance: RetryableLazy = {
    get Component() {
      return current.Component;
    },
    isLoaded: () => current.loaded,
    reset() {
      current = create();
    },
  };
  instances.add(instance);
  return instance;
}

/** 모두 받기 전으로 되돌린다 — 앞 테스트가 받아 둔 여부가 다음 테스트로 새지 않게(앱 CLAUDE.md 「E2E 앱 이어 쓰기」) */
export function resetRetryableLazyForTest(): void {
  instances.forEach((instance) => instance.reset());
}

/**
 * 지연 청크를 못 받은 실패만 가두는 경계 (WD-1279 의 알림 패널 경계를 공용으로, WD-2007).
 * 경계가 없으면 오류가 AppLayout 의 PageErrorBoundary 까지 올라가 화면 전체가 오류 화면으로 바뀐다.
 * 청크 실패면 아무것도 그리지 않고 onChunkError 를 한 번 부른다 — 기록·안내·닫기는 부르는 쪽이 한다.
 * 청크 로드 실패가 아닌 오류(안의 버그)는 안내로 덮지 않고 다시 던져 원래 경계가 보이고 기록하게 한다.
 * 한 번 실패하면 그대로 남으므로, 다시 시도하려면 부르는 쪽이 경계를 새로 마운트한다.
 */
import { Component, type ReactNode } from 'react';

import { isChunkLoadError } from '../lib/chunk-load-error';

interface Props {
  children: ReactNode;
  onChunkError: (error: unknown) => void;
}

export class ChunkLoadBoundary extends Component<Props, { error: unknown }> {
  state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  componentDidCatch(error: unknown) {
    if (isChunkLoadError(error)) this.props.onChunkError(error);
  }
  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    // 청크 로드 실패가 아니면 위 경계로 올린다
    if (!isChunkLoadError(error)) throw error;
    return null;
  }
}

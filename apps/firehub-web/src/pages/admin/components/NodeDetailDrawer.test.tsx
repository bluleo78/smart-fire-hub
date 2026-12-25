/**
 * NodeDetailDrawer 단위 테스트 (#678)
 *
 * "구버전" 배지는 더 이상 단일 currentSchemaVersion과 비교하지 않고, 노드가 실제로 적재된
 * 온톨로지(node.ontologyId)를 schemaVersionByOntologyId 맵에서 찾아 비교한다. 다른 온톨로지의
 * 버전이 더 낮아도 이 노드에는 영향이 없어야 하고, ontologyId가 없는 레거시 노드는 판정 자체를
 * 하지 않아야 한다.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps, ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTypePalette } from '@/lib/ontology-colors';

import NodeDetailDrawer from './NodeDetailDrawer';

// (WD-372) 시험 환경의 기본 matchMedia 는 뷰포트(happy-dom 은 1024px 폭)를 따르거나 아예 없어(jsdom) 결과가 환경에 달린다. 좁은 화면(모달) 분기를 보려고 import 전에 matchMedia 를 심어 덮고,
// 테스트마다 넓은 화면 여부를 바꾼다. useMediaQuery 는 matchMedia 존재 여부를 모듈 로드 때 한 번 보므로 hoisted 로 먼저 심는다.
const media = vi.hoisted(() => {
  const state = { wide: true };
  window.matchMedia = ((query: string) => ({
    matches: state.wide,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  return state;
});

describe('NodeDetailDrawer', () => {
  const baseNode = {
    key: 'k1',
    type: 'Incident',
    name: '화재 A',
    sourceChunkCount: 1,
  };
  const palette = createTypePalette(['Incident']);

  // (WD-1668) aliases(합쳐진 다른 표기)는 이름 줄 아래에 한 줄로 보인다 — 없거나 빈 배열이면 줄 자체가 없다.
  describe('다른 표기 (WD-1668)', () => {
    const renderWith = (aliases?: string[]) =>
      render(
        <NodeDetailDrawer
          node={{ ...baseNode, schemaVersion: null, ontologyId: null, ...(aliases ? { aliases } : {}) }}
          edges={[]}
          nodesByKey={new Map()}
          onClose={() => {}}
          schemaVersionByOntologyId={new Map()}
          palette={palette}
        />,
      );

    it('aliases 가 하나면 「다른 표기 값」 을 보인다', () => {
      renderWith(['동시적재a']);
      expect(screen.getByText('다른 표기 동시적재a')).toBeInTheDocument();
    });

    it('aliases 가 여럿이면 쉼표로 이어 보인다', () => {
      renderWith(['a', 'b']);
      expect(screen.getByText('다른 표기 a, b')).toBeInTheDocument();
    });

    it('aliases 가 없거나 빈 배열이면 「다른 표기」 줄이 없다', () => {
      const { unmount } = renderWith();
      expect(screen.queryByText(/다른 표기/)).toBeNull();
      unmount();
      renderWith([]);
      expect(screen.queryByText(/다른 표기/)).toBeNull();
    });
  });

  it('노드의 ontologyId로 찾은 현재 버전보다 낮으면 구버전 배지를 표시한다', () => {
    render(
      <NodeDetailDrawer
        node={{ ...baseNode, schemaVersion: 1, ontologyId: 5 }}
        edges={[]}
        nodesByKey={new Map()}
        onClose={() => {}}
        schemaVersionByOntologyId={new Map([[5, 3]])}
        palette={palette}
      />,
    );

    expect(screen.getByTestId('node-schema-version')).toHaveTextContent('(구버전)');
  });

  it('다른 온톨로지(id=9)의 버전이 낮아도 이 노드(ontologyId=5)에는 영향이 없다', () => {
    render(
      <NodeDetailDrawer
        node={{ ...baseNode, schemaVersion: 3, ontologyId: 5 }}
        edges={[]}
        nodesByKey={new Map()}
        onClose={() => {}}
        schemaVersionByOntologyId={new Map([[5, 3], [9, 1]])}
        palette={palette}
      />,
    );

    expect(screen.getByTestId('node-schema-version')).not.toHaveTextContent('(구버전)');
  });

  it('ontologyId가 없는 레거시 노드는 구버전 판정을 하지 않는다', () => {
    render(
      <NodeDetailDrawer
        node={{ ...baseNode, schemaVersion: 1, ontologyId: null }}
        edges={[]}
        nodesByKey={new Map()}
        onClose={() => {}}
        schemaVersionByOntologyId={new Map([[5, 3]])}
        palette={palette}
      />,
    );

    expect(screen.getByTestId('node-schema-version')).not.toHaveTextContent('(구버전)');
  });

  // 대체 목록의 「관계 N개」와 서랍의 줄 수가 같아야 한다 — 자기 관계는 주어이자 목적어라 양쪽에 걸린다(WD-1998).
  it('자기 자신을 잇는 관계는 나가는 방향 한 줄로만 보인다 (WD-1998)', () => {
    render(
      <NodeDetailDrawer
        {...drawerProps({ ...baseNode, schemaVersion: null, ontologyId: null }, () => {})}
        edges={[
          { subjectKey: 'k1', type: 'SELF', objectKey: 'k1' },
          { subjectKey: 'k1', type: 'OUT', objectKey: 'k2' },
          { subjectKey: 'k2', type: 'IN', objectKey: 'k1' },
        ]}
      />,
    );

    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '→ SELF → k1',
      '→ OUT → k2',
      '← IN ← k2',
    ]);
  });

  // 초점 복원(WD-1681)·Esc 닫기(WD-1725) 두 묶음의 공통 props — node 만 다르고 나머지(간선·맵·팔레트)는 같다.
  const drawerProps = (
    node: ComponentProps<typeof NodeDetailDrawer>['node'],
    onClose: () => void,
  ): ComponentProps<typeof NodeDetailDrawer> => ({
    node,
    edges: [],
    nodesByKey: new Map(),
    onClose,
    schemaVersionByOntologyId: new Map(),
    palette,
  });

  // 열 때 쓰는 노드 — 온톨로지 버전 배지 등 부가 속성은 이 시험과 무관해 단순하다.
  const inspectorNode = { ...baseNode, schemaVersion: 1, ontologyId: 5 };

  // 인스펙터가 닫힌 상태(node=null) 렌더 — focusin 기록 리스너가 걸려 있는 상태에서 시작한다.
  // wide 로 폭 분기를 함께 정한다(닫힌 채 시작해도 docked 여부는 렌더 즉시 정해진다).
  const renderClosed = (onClose: () => void, wide = true) => {
    media.wide = wide;
    return render(<NodeDetailDrawer {...drawerProps(null, onClose)} />);
  };

  // 닫힌 상태에서 인스펙터를 연다 — 열려 있는 동안의 초점은 기록되지 않아야 한다.
  const openInspector = (rerender: (ui: Parameters<typeof render>[0]) => void, onClose: () => void) =>
    rerender(<NodeDetailDrawer {...drawerProps(inspectorNode, onClose)} />);

  // 문서에 트리거 버튼을 만들어 포커스 — 닫혀 있는 동안 focusin 으로 기억돼야 할 대상.
  const focusTrigger = () => {
    const trigger = document.createElement('button');
    trigger.id = 'trigger';
    document.body.appendChild(trigger);
    trigger.focus();
    return trigger;
  };

  const closeButtonOf = () => screen.getByRole('button', { name: '닫기' });

  // 키보드 사용자처럼 「닫기」에 초점을 둔 뒤 누른다.
  const clickClose = () => {
    const closeButton = closeButtonOf();
    closeButton.focus();
    fireEvent.click(closeButton);
  };

  // (WD-1725) 도킹 인스펙터를 Esc 로 닫는다 — 「닫기」 버튼과 같은 경로(초점 복원 포함)를 타고,
  // Esc 가 다른 곳의 몫인 상황(입력란·위 레이어·IME 조합·가려진 본문)에서는 닫지 않는다.
  describe('Esc 로 닫기 (WD-1725)', () => {
    afterEach(() => {
      media.wide = true;
      // 직접 문서에 붙인 요소는 RTL cleanup 대상 밖이라 여기서 치운다(단언이 실패해도 남지 않게).
      document.querySelectorAll('#trigger, #esc-other, #esc-input, #esc-inert').forEach((el) => el.remove());
    });

    // 트리거에 초점을 둔 뒤 인스펙터를 연 상태를 만든다.
    const openFromTrigger = () => {
      const onClose = vi.fn();
      const { rerender } = renderClosed(onClose);
      const trigger = focusTrigger();
      openInspector(rerender, onClose);
      return { onClose, trigger };
    };

    it('트리거에 초점이 있는 채 Esc 를 누르면 닫히고 초점이 트리거에 있다', () => {
      const { onClose, trigger } = openFromTrigger();

      fireEvent.keyDown(trigger, { key: 'Escape' });

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(trigger);
    });

    it('「닫기」 버튼에 초점이 있는 채 Esc 를 누르면 닫히고 초점이 트리거로 돌아간다', () => {
      const { onClose, trigger } = openFromTrigger();
      const closeButton = screen.getByRole('button', { name: '닫기' });
      closeButton.focus();

      fireEvent.keyDown(closeButton, { key: 'Escape' });

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(trigger);
    });

    it('인스펙터 밖의 다른 요소에 초점이 있으면 Esc 로 닫되 초점은 그 자리에 둔다', () => {
      // A 를 열어 둔 채 목록에서 B 로 옮겨 연 경우 — 처음 트리거(A)로 끌어가면 보던 자리를 잃는다.
      const { onClose, trigger } = openFromTrigger();
      const other = document.createElement('button');
      other.id = 'esc-other';
      document.body.appendChild(other);
      other.focus();

      fireEvent.keyDown(other, { key: 'Escape' });

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(other);
      expect(document.activeElement).not.toBe(trigger);
    });

    it('초점이 사라졌으면(body) Esc 로 닫고 트리거로 되돌린다', () => {
      const { onClose, trigger } = openFromTrigger();
      trigger.blur();
      expect(document.activeElement).toBe(document.body);

      fireEvent.keyDown(document.body, { key: 'Escape' });

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(trigger);
    });

    it('입력란에 초점이 있으면 Esc 로 닫지 않는다', () => {
      const { onClose } = openFromTrigger();
      const textarea = document.createElement('textarea');
      textarea.id = 'esc-input';
      document.body.appendChild(textarea);
      textarea.focus();

      fireEvent.keyDown(textarea, { key: 'Escape' });

      expect(onClose).not.toHaveBeenCalled();
    });

    it('이미 소비된 Esc 로는 닫지 않는다', () => {
      const { onClose, trigger } = openFromTrigger();
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      // 위에 뜬 레이어가 자기를 닫으며 소비한 Esc 를 흉내낸다.
      event.preventDefault();

      fireEvent(trigger, event);

      expect(onClose).not.toHaveBeenCalled();
    });

    it('한글 조합 중 Esc 로는 닫지 않는다', () => {
      const { onClose, trigger } = openFromTrigger();

      fireEvent.keyDown(trigger, { key: 'Escape', isComposing: true });

      expect(onClose).not.toHaveBeenCalled();
    });

    it('본문이 inert 로 가려져 있으면 Esc 로 닫지 않는다', () => {
      // 태블릿 폭에서 AI 오버레이가 본문을 덮은 상태 — Esc 는 오버레이의 몫이다.
      const container = document.createElement('div');
      container.id = 'esc-inert';
      container.setAttribute('inert', '');
      document.body.appendChild(container);
      const onClose = vi.fn();
      render(<NodeDetailDrawer {...drawerProps(inspectorNode, onClose)} />, { container });

      fireEvent.keyDown(document.body, { key: 'Escape' });

      expect(onClose).not.toHaveBeenCalled();
    });

    it('닫혀 있으면(node 없음) Esc 에 반응하지 않는다', () => {
      const onClose = vi.fn();
      renderClosed(onClose);

      fireEvent.keyDown(document.body, { key: 'Escape' });

      expect(onClose).not.toHaveBeenCalled();
    });

    it('좁은 화면 모달에서는 Esc 한 번에 onClose 가 한 번만 불린다', () => {
      media.wide = false;
      const onClose = vi.fn();
      render(<NodeDetailDrawer {...drawerProps(inspectorNode, onClose)} />);

      // Radix Dialog 가 이미 Esc 를 처리한다 — 창 리스너까지 걸리면 두 번 불린다.
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  // (WD-1796) 대체 목록 행의 aria-controls 가 가리키는 id — 넓은 화면 패널과 좁은 화면 모달 둘 다에 있어야 한다.
  describe('패널 id (WD-1796)', () => {
    afterEach(() => {
      media.wide = true;
    });

    it('좁은 화면 모달도 넘겨받은 id 를 갖는다 (WD-1796)', () => {
      const renderPanel = () => render(<NodeDetailDrawer {...drawerProps(inspectorNode, () => {})} id="panel-x" />);

      media.wide = false;
      const narrow = renderPanel();
      expect(screen.getByRole('dialog')).toHaveAttribute('id', 'panel-x');
      narrow.unmount();

      media.wide = true;
      renderPanel();
      expect(screen.getByTestId('node-detail-drawer')).toHaveAttribute('id', 'panel-x');
    });
  });

  // (WD-1681) 넓은 화면(docked) 인스펙터를 「닫기」로 닫을 때 초점이 body 로 떨어지지 않고,
  // 인스펙터를 열기 직전에 포커스했던 요소(트리거)로 돌아간다. 좁은 화면 모달은 Radix Dialog가
  // 자체 포커스 복원을 하므로 이 시험의 대상이 아니다.
  describe('닫기 초점 복원 (WD-1681)', () => {
    afterEach(() => {
      media.wide = true;
      // 트리거 버튼은 RTL cleanup 대상 밖(document.body 직접 부착)이라 여기서 직접 치운다.
      document.getElementById('trigger')?.remove();
    });

    it('닫기 버튼으로 닫으면 열기 전에 포커스했던 트리거로 초점이 돌아간다', () => {
      const onClose = vi.fn();
      const { rerender } = renderClosed(onClose);

      const trigger = focusTrigger();
      expect(document.activeElement).toBe(trigger);

      openInspector(rerender, onClose);

      // 실제 키보드 흐름: 사용자는 「닫기」 버튼에 초점을 둔 채 닫는다. 초점이 그 버튼에 남으면
      // 복원이 없는 것이므로, 이 시점에서 초점을 명시적으로 옮겨 둔다.
      const closeButton = screen.getByRole('button', { name: '닫기' });
      closeButton.focus();
      fireEvent.click(closeButton);

      expect(onClose).toHaveBeenCalled();
      expect(document.activeElement).toBe(trigger);
    });

    it('focusin 이 한 번도 없었으면(첫 열기 직전) 복원을 시도하지 않는다', () => {
      const onClose = vi.fn();
      const { rerender } = renderClosed(onClose);

      // 아무것도 포커스하지 않았다 — 기록된 트리거가 없어야 한다.
      openInspector(rerender, onClose);
      fireEvent.click(screen.getByRole('button', { name: '닫기' }));

      expect(onClose).toHaveBeenCalled();
      expect(document.activeElement).toBe(document.body);
    });

    // (리뷰 지적 반영) 탭 전환 등으로 열린 채 다시 마운트되면 ref(기록)가 사라지고 focusin 리스너도
    // 붙지 않아 복원 대상이 없다 — 원래 결함이 그대로 남는다. 마운트 시 이미 포커스돼 있던 요소
    // (방금 누른 탭 트리거)를 시드로 남겨 remount 후에도 초점이 body 로 떨어지지 않게 한다.
    it('열린 채로 처음 마운트돼도 마운트 시의 포커스 요소로 초점이 돌아간다(탭 전환 remount)', () => {
      const onClose = vi.fn();

      // remount 직후 상태: 인스펙터가 열린 채 컴포넌트가 새로 마운트되고 방금 누른 탭 트리거가
      // activeElement 로 남아 있다(그 전에 인스펙터를 연 상태라 리스너는 붙지 않는다).
      const tabTrigger = document.createElement('button');
      // afterEach 의 정리 대상(#trigger)과 같은 id 를 써서 문서에 남기지 않는다.
      tabTrigger.id = 'trigger';
      document.body.appendChild(tabTrigger);
      tabTrigger.focus();

      render(<NodeDetailDrawer {...drawerProps(inspectorNode, onClose)} />);

      const closeButton = screen.getByRole('button', { name: '닫기' });
      closeButton.focus();
      fireEvent.click(closeButton);

      expect(onClose).toHaveBeenCalled();
      expect(document.activeElement).toBe(tabTrigger);
    });

    it('기억한 트리거가 이미 DOM 에서 사라졌으면 조용히 건너뛴다', () => {
      const onClose = vi.fn();
      const { rerender } = renderClosed(onClose);

      const trigger = focusTrigger();
      // 탭 전환·목록 재렌더로 트리거가 사라진 뒤에 인스펙터를 열고 닫는다.
      trigger.remove();

      openInspector(rerender, onClose);
      // happy-dom 은 연결 끊긴 요소의 focus() 를 조용히 무시하므로, 최종 초점만으로는
      // document.contains 가드를 제거해도 이 시험이 통과한다 — 시도 자체가 없음을 스파이로 함께 고정한다.
      const focusSpy = vi.spyOn(trigger, 'focus');
      fireEvent.click(screen.getByRole('button', { name: '닫기' }));

      expect(onClose).toHaveBeenCalled();
      expect(focusSpy).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(document.body);
    });

    // (리뷰 포커스 ⑤) 「닫기」 클릭 경로(handleClose) 말고, 부모가 선택을 비워 닫는 경로
    // (캔버스 클릭 해제·온톨로지 전환 시 selected=null — 부모가 그냥 node={null} 로 재렌더하고 클릭이 없다)가
    // 복원 대상이 아니어야 한다. 이 경로에서 초점을 트리거로 끌어당기는 effect 를 node → null 에 붙이면
    // 캔버스 클릭으로 닫을 때마다(클릭 위치가 트리거였다면) 예기치 않은 초점 이동이 생긴다.
    // 그래서 「초점이 트리거로 옮겨지지 않는다」를 고정한다 — effect 를 추가하는 순간 실패해야 한다.
    it('부모가 node 를 비워 닫으면(클릭 없음) 초점은 트리거로 옮겨지지 않는다', () => {
      const onClose = vi.fn();
      const { rerender } = renderClosed(onClose);

      const trigger = focusTrigger();

      openInspector(rerender, onClose);

      // 사용자는 닫기 버튼에 초점을 둔 채 있다가(클릭 전), 부모가 선택을 비운 상황을 재현한다.
      screen.getByRole('button', { name: '닫기' }).focus();

      // 클릭 없이 부모가 node=null 로 재렌더 — handleClose 도 focusin 기록 리스너도 관여하지 않는 경로.
      rerender(<NodeDetailDrawer {...drawerProps(null, onClose)} />);

      // 오늘의 실제 값: 초점이 놓였던 닫기 버튼이 DOM 에서 사라져 body 로 내려간다(복원 없음).
      // 트리거로 옮겨졌다면(= effect 복원이 추가됐다면) 이 단언이 깨진다.
      expect(document.activeElement).toBe(document.body);
      expect(document.activeElement).not.toBe(trigger);
    });

    // (리뷰 포커스 ③) 좁은 화면 모달(!docked) 분기는 Radix Dialog 가 포커스 가두기/복원을 담당하므로
    // handleClose 는 docked 일 때만 초점을 옮긴다(docked 게이트). 이 게이트를 빼면 모달에서 닫을 때
    // 컴포넌트 복원 + Radix 복원이 겹쳐 초점이 두 번 움직인다 — 모달에서 닫아도 트리거로 옮겨지지 않음을 고정한다.
    it('좁은 화면 모달에서 닫아도 초점은 트리거로 이동하지 않는다(docked 게이트)', () => {
      const onClose = vi.fn();

      // 닫힌 상태(좁은 화면)로 시작해 초점을 트리거에 둔다 — focusin 기록 리스너는 닫혀 있는 동안에만 걸려 있다.
      const { rerender } = renderClosed(onClose, false);
      const trigger = focusTrigger();

      // 모달 분기로 인스펙터를 연다(열려 있는 동안의 focusin 은 기록되지 않는다).
      openInspector(rerender, onClose);

      const closeButton = screen.getByRole('button', { name: '닫기' });
      closeButton.focus();
      // 실측(게이트 제거 모의): handleClose 의 trigger.focus() 호출은 실제로 일어나지만 Radix FocusScope 가
      // 트리거로 간 초점을 곧바로 대화상자 안으로 되돌려(닫기 버튼) 최종 activeElement 는 오늘과 같게 남는다.
      // 그래서 최종 초점(닫기 버튼) 고정에 더해, 트리거로의 초점 이동 시도 자체가 없음도 focus 스파이로 고정한다.
      const focusSpy = vi.spyOn(trigger, 'focus');
      fireEvent.click(closeButton);

      expect(onClose).toHaveBeenCalled();
      // 오늘의 실제 값: onClose 가 아무 상태도 바꾸지 않아 모달이 그대로 남고 초점은 닫기 버튼에 머문다.
      // docked 게이트가 사라지면 handleClose 가 trigger.focus() 를 불러 focusSpy 가 채워진다.
      expect(document.activeElement).toBe(closeButton);
      expect(focusSpy).not.toHaveBeenCalled();
      expect(document.activeElement).not.toBe(trigger);
    });
  });

  // (WD-1732) 인스펙터를 연 채 다른 노드 항목을 열면 닫을 때 돌아갈 자리도 그 항목이어야 한다.
  describe('연 채 노드를 바꾼 뒤 닫기 (WD-1732)', () => {
    afterEach(() => {
      media.wide = true;
      // 직접 문서에 붙인 버튼은 RTL cleanup 대상 밖이라 여기서 치운다.
      document.querySelectorAll('#trigger, #other-item').forEach((el) => el.remove());
    });

    const otherNode = { ...inspectorNode, key: 'other-node', name: '다른 노드' };

    // 첫 항목에 초점을 둔 채 인스펙터를 열고, 둘째 항목 버튼도 문서에 만들어 둔다.
    const openFirst = () => {
      const onClose = vi.fn();
      const { rerender } = renderClosed(onClose);
      const trigger = focusTrigger();
      openInspector(rerender, onClose);
      const other = document.createElement('button');
      other.id = 'other-item';
      document.body.appendChild(other);
      // 부모가 선택 노드를 바꾼 상황 — 인스펙터는 열린 채다.
      const showOtherNode = () => rerender(<NodeDetailDrawer {...drawerProps(otherNode, onClose)} />);
      // 이미 보이는 노드를 다시 연 상황 — 노드는 그대로고 여는 순번만 오른다.
      const reopenSameNode = () => rerender(<NodeDetailDrawer {...drawerProps(inspectorNode, onClose)} openSeq={1} />);
      return { onClose, trigger, other, showOtherNode, reopenSameNode };
    };

    it('다른 항목에서 둘째 노드를 연 뒤 「닫기」로 닫으면 초점이 둘째 항목에 있다', () => {
      const { other, showOtherNode } = openFirst();
      other.focus();
      showOtherNode();

      clickClose();

      expect(document.activeElement).toBe(other);
    });

    it('같은 상황에서 「닫기」에 초점을 두고 Esc 로 닫아도 둘째 항목에 있다', () => {
      const { onClose, other, showOtherNode } = openFirst();
      other.focus();
      showOtherNode();

      const closeButton = closeButtonOf();
      closeButton.focus();
      fireEvent.keyDown(closeButton, { key: 'Escape' });

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(other);
    });

    it('이미 보이는 노드를 다른 항목에서 다시 열면 닫을 때 그 항목으로 돌아간다', () => {
      // 관계 버튼·캔버스로 먼저 옮겨 온 노드를 목록에서 여는 경우 — 노드 key 는 그대로고 openSeq 만 오른다.
      const { other, reopenSameNode } = openFirst();
      other.focus();
      reopenSameNode();

      clickClose();

      expect(document.activeElement).toBe(other);
    });

    it('노드를 바꾸지 않고 다른 요소를 지나 패널로 들어가면 처음 항목으로 돌아간다', () => {
      const { trigger, other } = openFirst();
      other.focus();

      clickClose();

      expect(document.activeElement).toBe(trigger);
    });

    it('초점이 사라진 채 여는 순번 없이 노드가 바뀌면 처음 항목을 지킨다', () => {
      const { trigger, showOtherNode } = openFirst();
      trigger.blur();
      showOtherNode();
      expect(document.activeElement).toBe(document.body);

      clickClose();

      expect(document.activeElement).toBe(trigger);
    });

    it('초점이 패널 안인 채 여는 순번 없이 노드가 바뀌면 처음 항목을 지킨다', () => {
      const { trigger, showOtherNode } = openFirst();
      closeButtonOf().focus();
      showOtherNode();

      clickClose();

      expect(document.activeElement).toBe(trigger);
    });
  });

  // (WD-1745) 돌아갈 항목이 사라졌거나 캔버스로 다른 노드를 열었으면, 사라진·옛 항목 대신 대체 자리(탭)로 보낸다.
  describe('대체 복귀 자리 (WD-1745)', () => {
    afterEach(() => {
      media.wide = true;
      // 직접 문서에 붙인 버튼은 RTL cleanup 대상 밖이라 여기서 치운다.
      document.querySelectorAll('#trigger, #fallback').forEach((el) => el.remove());
    });

    const otherNode = { ...inspectorNode, key: 'other-node', name: '다른 노드' };

    // 대체 자리 버튼을 만들어 두고 닫힌 상태에서 시작한다. show 는 부모처럼 노드·여는 순번을 바꿔 다시 렌더한다.
    const setup = (wide = true) => {
      const onClose = vi.fn();
      const fallback = document.createElement('button');
      fallback.id = 'fallback';
      document.body.appendChild(fallback);
      const fallbackFocusRef = { current: fallback };
      const ui = (node: typeof inspectorNode | null, openSeq: number) => (
        <NodeDetailDrawer {...drawerProps(node, onClose)} openSeq={openSeq} fallbackFocusRef={fallbackFocusRef} />
      );
      media.wide = wide;
      const { rerender, unmount } = render(ui(null, 0));
      const trigger = focusTrigger();
      const show = (node: typeof inspectorNode | null, openSeq: number) => rerender(ui(node, openSeq));
      return { onClose, fallback, trigger, show, unmount };
    };

    // 첫 항목에서 인스펙터를 연 상태.
    const openFirst = (wide = true) => {
      const ctx = setup(wide);
      ctx.show(inspectorNode, 1);
      return ctx;
    };

    it('돌아갈 항목이 사라졌으면 「닫기」로 닫을 때 대체 자리로 간다', () => {
      const { fallback, trigger } = openFirst();
      trigger.remove();

      clickClose();

      expect(document.activeElement).toBe(fallback);
    });

    it('돌아갈 항목이 사라졌으면 초점이 body 인 채 Esc 로 닫아도 대체 자리로 간다', () => {
      const { onClose, fallback, trigger } = openFirst();
      trigger.remove();
      expect(document.activeElement).toBe(document.body);

      fireEvent.keyDown(document.body, { key: 'Escape' });

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(fallback);
    });

    it('캔버스로 다른 노드를 연 뒤(초점 body) 닫으면 옛 항목이 아니라 대체 자리로 간다', () => {
      const { fallback, trigger, show } = openFirst();
      trigger.blur();
      show(otherNode, 2);

      clickClose();

      expect(document.activeElement).toBe(fallback);
    });

    it('캔버스로 다른 노드를 열 때 초점이 패널 안이어도 대체 자리로 간다', () => {
      const { fallback, show } = openFirst();
      closeButtonOf().focus();
      show(otherNode, 2);

      clickClose();

      expect(document.activeElement).toBe(fallback);
    });

    it('닫힌 상태에서 캔버스로 열면(초점 body) 닫을 때 대체 자리로 간다', () => {
      const { fallback, trigger, show } = setup();
      trigger.blur();
      show(inspectorNode, 1);

      clickClose();

      expect(document.activeElement).toBe(fallback);
    });

    it('같은 노드를 캔버스로 다시 열면(초점 body) 처음 항목을 지킨다', () => {
      const { trigger, show } = openFirst();
      trigger.blur();
      show(inspectorNode, 2);

      clickClose();

      expect(document.activeElement).toBe(trigger);
    });

    it('여는 순번·노드가 그대로인 채 화면 폭만 넓어지면 처음 항목을 지킨다', () => {
      const { trigger, show } = setup(false);
      show(inspectorNode, 1);
      // 모달 안에서 초점이 사라진 상황을 만든 뒤 넓힌다.
      (document.activeElement as HTMLElement | null)?.blur();

      media.wide = true;
      show(inspectorNode, 1);
      expect(document.activeElement).toBe(document.body);
      clickClose();

      expect(document.activeElement).toBe(trigger);
    });

    // (WD-1749) 좁은 화면 모달은 닫힌 다음 프레임에 초점을 되돌린다 — 넓혀서 도킹 패널로 닫는 경우도 같은 기록을 쓴다.
    describe('좁은 화면에서 닫을 때 복귀 자리 (WD-1749)', () => {
      // 모달은 부모가 선택 노드를 비워야 닫힌다.
      const closeModal = (show: ReturnType<typeof setup>['show'], openSeq = 1) => {
        clickClose();
        show(null, openSeq);
      };
      const expectFocus = (el: HTMLElement) => waitFor(() => expect(document.activeElement).toBe(el));

      // 좁은 화면에서 캔버스로 연 상태(초점 body).
      const openFromCanvas = () => {
        const ctx = setup(false);
        ctx.trigger.blur();
        ctx.show(inspectorNode, 1);
        return ctx;
      };
      // 좁은 화면에서 목록 항목으로 연 상태.
      const openFromItem = () => openFirst(false);

      it('캔버스로 연 노드를 닫으면 옛 항목이 아니라 대체 자리로 간다', async () => {
        const { fallback, show } = openFromCanvas();

        closeModal(show);

        await expectFocus(fallback);
      });

      it('캔버스로 연 뒤 화면을 넓혀 닫아도 대체 자리로 간다', () => {
        const { fallback, show } = openFromCanvas();
        media.wide = true;
        show(inspectorNode, 1);

        clickClose();

        expect(document.activeElement).toBe(fallback);
      });

      it('목록에서 연 노드를 닫으면 그 항목으로 돌아간다', async () => {
        const { trigger, show } = openFromItem();

        closeModal(show);

        await expectFocus(trigger);
      });

      it('목록에서 연 뒤 화면을 넓혀 닫아도 그 항목으로 돌아간다', () => {
        const { trigger, show } = openFromItem();
        media.wide = true;
        show(inspectorNode, 1);

        clickClose();

        expect(document.activeElement).toBe(trigger);
      });

      it('넓은 화면 목록에서 연 뒤 「닫기」에 초점을 두고 좁혀 닫으면 그 항목으로 돌아간다', async () => {
        const { trigger, show } = openFirst();
        closeButtonOf().focus();
        media.wide = false;
        show(inspectorNode, 1);

        closeModal(show);

        await expectFocus(trigger);
      });

      it('넓은 화면에서 캔버스로 다른 노드를 연 뒤 좁혀 닫으면 대체 자리로 간다', async () => {
        const { fallback, trigger, show } = openFirst();
        trigger.blur();
        show(otherNode, 2);
        media.wide = false;
        show(otherNode, 2);

        closeModal(show, 2);

        await expectFocus(fallback);
      });

      // 모달의 초점 복원은 사라진 뒤 타이머·다음 프레임에 돈다 — 「옮기지 않는다」는 그 뒤에 봐야 한다.
      const afterRestore = () => new Promise((resolve) => setTimeout(resolve, 100));

      it('탭이 바뀌어 인스펙터째 사라지면 대체 자리에 초점을 주지 않는다', async () => {
        const { fallback, trigger, unmount } = openFromItem();
        const onFocus = vi.fn();
        fallback.addEventListener('focus', onFocus);
        // 목록 항목도 탭과 함께 사라진다.
        trigger.remove();

        unmount();
        await afterRestore();

        expect(onFocus).not.toHaveBeenCalled();
      });

      it('연 채 화면을 넓히면 도킹 패널이 초점을 받고, 닫으면 연 항목으로 돌아간다', async () => {
        const { trigger, show } = openFromItem();
        media.wide = true;
        show(inspectorNode, 1);

        await expectFocus(screen.getByTestId('node-detail-drawer'));
        clickClose();

        expect(document.activeElement).toBe(trigger);
      });

      it('연 항목이 닫기 전에 사라졌으면 대체 자리로 간다', async () => {
        const { fallback, trigger, show } = openFromItem();
        trigger.remove();

        closeModal(show);

        await expectFocus(fallback);
      });

      it('캔버스로 연 뒤 관계로 옮겨 닫아도 대체 자리로 간다', async () => {
        const { fallback, show } = openFromCanvas();
        // 관계 이동은 여는 순번 없이 노드만 바뀐다.
        show(otherNode, 1);

        closeModal(show);

        await expectFocus(fallback);
      });
    });
  });

  // (WD-1732) 관계 버튼으로 옮기면 누른 버튼이 사라질 수 있다 — 초점이 body 로 떨어지지 않게 패널이 받는다.
  describe('관계 버튼으로 노드를 옮길 때 초점 (WD-1732)', () => {
    afterEach(() => {
      media.wide = true;
      // 직접 문서에 붙인 버튼은 RTL cleanup 대상 밖이라 여기서 치운다.
      document.getElementById('trigger')?.remove();
    });

    const nodeA = { ...inspectorNode, key: 'node-a', name: '노드 A' };
    const nodeB = { ...inspectorNode, key: 'node-b', name: '노드 B' };
    const nodesByKey = new Map([
      [nodeA.key, nodeA],
      [nodeB.key, nodeB],
    ]);
    const oneWay = [{ subjectKey: nodeA.key, type: 'REL', objectKey: nodeB.key }];

    // 첫 항목에 초점을 둔 채 A 를 열고, 관계 버튼은 부모처럼 선택 노드를 바꿔 다시 렌더한다.
    const openA = (edges = oneWay, wide = true) => {
      const onClose = vi.fn();
      const show = (node: typeof nodeA | null): ReactElement => (
        <NodeDetailDrawer
          {...drawerProps(node, onClose)}
          edges={edges}
          nodesByKey={nodesByKey}
          onNavigate={(key) => rerender(show(nodesByKey.get(key)!))}
        />
      );
      media.wide = wide;
      const { rerender } = render(show(null));
      const trigger = focusTrigger();
      rerender(show(nodeA));
      return { trigger, show, rerender };
    };

    const pressRelation = (name: string) => {
      const button = screen.getByRole('button', { name });
      button.focus();
      fireEvent.click(button);
      return button;
    };

    it('누른 관계 버튼이 사라지면 초점을 패널이 받는다', () => {
      openA();

      const button = pressRelation('노드 B');

      expect(button.isConnected).toBe(false);
      expect(document.activeElement).toBe(screen.getByTestId('node-detail-drawer'));
      // 초점을 받은 패널의 이름이 옮겨 간 노드라야 스크린리더 사용자가 바뀐 것을 안다.
      expect(document.activeElement).toHaveAccessibleName('노드 B 상세');
    });

    it('옮긴 뒤 「닫기」로 닫으면 처음 연 항목으로 돌아간다', () => {
      const { trigger } = openA();
      pressRelation('노드 B');

      clickClose();

      expect(document.activeElement).toBe(trigger);
    });

    // 양방향 관계라 A·B 모두 첫 줄이 나가는 관계 — 버튼을 재사용하면 초점이 다른 대상의 버튼에 남는다(WD-1745).
    const bothWays = [...oneWay, { subjectKey: nodeB.key, type: 'REL', objectKey: nodeA.key }];

    it('양방향 관계를 눌러도 초점은 패널', () => {
      openA(bothWays);

      // 첫 줄(나가는 관계)의 버튼.
      const [first] = screen.getAllByRole('button', { name: '노드 B' });
      first.focus();
      fireEvent.click(first);

      expect(document.activeElement).toBe(screen.getByTestId('node-detail-drawer'));
      expect(document.activeElement).toHaveAccessibleName('노드 B 상세');
    });

    it('좁은 화면에서 관계를 누르면 초점은 「닫기」', () => {
      openA(bothWays, false);

      const [first] = screen.getAllByRole('button', { name: '노드 B' });
      first.focus();
      fireEvent.click(first);

      // 모달 자체가 아니라 「닫기」 — Shift+Tab 이 멈추지 않고, 설명으로 옮겨 간 노드 이름이 읽힌다.
      const closeButton = screen.getByRole('button', { name: '닫기' });
      expect(document.activeElement).toBe(closeButton);
      expect(closeButton).toHaveAccessibleDescription('노드 B');
    });

    for (const [label, wide] of [
      ['도킹 패널', true],
      ['모달', false],
    ] as const) {
      it(`${label}은 노드가 바뀌면 맨 위부터 보인다`, () => {
        openA(oneWay, wide);
        screen.getByTestId('node-detail-drawer').scrollTop = 100;

        pressRelation('노드 B');

        expect(screen.getByTestId('node-detail-drawer').scrollTop).toBe(0);
      });
    }

    it('관계 버튼 없이 노드가 바뀌어 초점이 body 면 옮기지 않는다', () => {
      // 앞서 관계 버튼으로 옮긴 표식이 남아 있으면 안 되므로, 한 번 옮긴 뒤에 본다.
      const { show, rerender } = openA();
      pressRelation('노드 B');
      screen.getByTestId('node-detail-drawer').blur();

      rerender(show(nodeA));

      expect(document.activeElement).toBe(document.body);
    });

    it('자기 자신을 가리키는 관계를 누른 뒤의 노드 바뀜에는 초점을 옮기지 않는다', () => {
      // 노드가 안 바뀌는 클릭이 표식을 남기면 다음 바뀜(캔버스 클릭)에서 패널이 초점을 가져간다.
      const { show, rerender } = openA([{ subjectKey: nodeA.key, type: 'SELF', objectKey: nodeA.key }]);
      const [self] = screen.getAllByRole('button', { name: '노드 A' });
      self.focus();
      fireEvent.click(self);
      self.blur();

      rerender(show(nodeB));

      expect(document.activeElement).toBe(document.body);
    });

    // 좁은 화면에서는 밖에서 다른 노드를 연 때만 복원 자리를 바꾼다(WD-1749) — 관계 이동으로 노드가 바뀐 순간의
    // 초점(모달 안 요소)은 기록하지 않아야, 화면이 넓어진 뒤 닫아도 처음 항목으로 돌아간다.
    it('좁은 화면 모달에서 옮긴 뒤 화면이 넓어져 닫아도 처음 연 항목으로 돌아간다', () => {
      const { trigger, show, rerender } = openA(oneWay, false);
      pressRelation('노드 B');
      // 모달 안 요소에 초점이 있는 채 노드가 한 번 더 바뀌는 상황.
      screen.getByRole('button', { name: '닫기' }).focus();
      rerender(show(nodeA));
      expect(screen.getByRole('dialog')).toHaveTextContent('노드 A');

      media.wide = true;
      rerender(show(nodeA));
      clickClose();

      expect(document.activeElement).toBe(trigger);
    });
  });

  describe('좁은 화면(WD-372)', () => {
    afterEach(() => {
      media.wide = true;
    });

    it('대화상자로 띄워 노드 타입을 대화상자 이름으로 쓰고, 크기 조절 손잡이는 없다', () => {
      media.wide = false;
      render(
        <NodeDetailDrawer
          node={{ ...baseNode, schemaVersion: 1, ontologyId: 5 }}
          edges={[]}
          nodesByKey={new Map()}
          onClose={() => {}}
          schemaVersionByOntologyId={new Map([[5, 1]])}
          palette={palette}
        />,
      );

      expect(screen.getByRole('dialog', { name: /Incident/ })).toBeInTheDocument();
      expect(screen.queryByRole('separator')).not.toBeInTheDocument();
    });

    it('Esc 로 닫으면 onClose 가 불린다', () => {
      media.wide = false;
      const onClose = vi.fn();
      render(
        <NodeDetailDrawer
          node={{ ...baseNode, schemaVersion: 1, ontologyId: 5 }}
          edges={[]}
          nodesByKey={new Map()}
          onClose={onClose}
          schemaVersionByOntologyId={new Map([[5, 1]])}
          palette={palette}
        />,
      );

      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      expect(onClose).toHaveBeenCalled();
    });
  });

  it('상한에 묶인 채 더 끌어도 보이지 않는 폭을 저장하지 않는다 (WD-1763)', () => {
    // 캔버스 영역 폭 — 도킹 상한은 여기서 280px 을 뺀 값이다(700 → 420).
    let areaWidth = 700;
    let remeasure = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          remeasure = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => areaWidth);
    try {
      render(
        <NodeDetailDrawer
          node={{ ...baseNode, schemaVersion: null, ontologyId: null }}
          edges={[]}
          nodesByKey={new Map()}
          onClose={() => {}}
          palette={palette}
        />,
      );
      const handle = screen.getByTestId('node-detail-resize-handle');
      fireEvent.mouseDown(handle, { clientX: 500 });
      fireEvent.mouseMove(window, { clientX: 100 });
      fireEvent.mouseUp(window);
      expect(handle).toHaveAttribute('aria-valuenow', '420');

      // 창이 넓어져 상한이 풀려도 끌어 둔 폭 그대로다
      areaWidth = 1200;
      act(() => remeasure());
      expect(handle).toHaveAttribute('aria-valuemax', '560');
      expect(handle).toHaveAttribute('aria-valuenow', '420');
    } finally {
      clientWidth.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  // (WD-1748) 열린 노드가 이름 검색·타입 필터로 그래프에 숨어 있으면 까닭과 「그래프에서 보기」를 보인다.
  describe('숨은 노드 안내 (WD-1748)', () => {
    afterEach(() => {
      media.wide = true;
    });

    const renderNotice = (hiddenReason?: string | null) => {
      const onClose = vi.fn();
      const onShowInGraph = vi.fn();
      render(
        <NodeDetailDrawer {...drawerProps(inspectorNode, onClose)} hiddenReason={hiddenReason} onShowInGraph={onShowInGraph} />,
      );
      return { onClose, onShowInGraph };
    };

    const showButton = () => screen.getByRole('button', { name: '그래프에서 보기' });

    it('hiddenReason 이 없거나 null 이면 안내가 없다', () => {
      for (const reason of [undefined, null]) {
        renderNotice(reason);
        expect(screen.queryByText('그래프에 숨겨진 노드')).toBeNull();
        cleanup();
      }
    });

    it('hiddenReason 이 있으면 제목·까닭·버튼을 노드 이름보다 앞에 보인다', () => {
      renderNotice('이름 검색 「시설1」');
      const title = screen.getByText('그래프에 숨겨진 노드');
      // 검색어를 칠 때마다 바뀌는 까닭은 배너의 낭독에서 뺀다.
      expect(screen.getByText('이름 검색 「시설1」')).toHaveAttribute('aria-live', 'off');
      // 대신 버튼의 설명으로 이어져 버튼에 오면 읽힌다.
      expect(showButton()).toHaveAccessibleDescription('이름 검색 「시설1」');
      expect(title.compareDocumentPosition(screen.getByText('화재 A')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('넓은 화면에서 버튼을 누르면 닫지 않고 초점을 패널이 받는다', () => {
      const { onClose, onShowInGraph } = renderNotice('이름 검색 「시설1」');
      showButton().focus();

      fireEvent.click(showButton());

      expect(onShowInGraph).toHaveBeenCalledTimes(1);
      expect(onClose).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(screen.getByTestId('node-detail-drawer'));
    });

    it('좁은 화면에서 버튼을 누르면 옮긴 뒤 모달을 닫는다', () => {
      media.wide = false;
      const { onClose, onShowInGraph } = renderNotice('이름 검색 「시설1」');

      fireEvent.click(showButton());

      expect(onShowInGraph).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('좁은 화면에서 버튼으로 닫으면 연 자리가 아니라 대체 자리가 초점을 받고, 다음 「닫기」는 다시 연 자리로 간다', async () => {
      // 연 자리(노드 목록 항목)는 초점을 받으면 펼쳐져 옮겨 온 노드를 덮는다.
      const trigger = focusTrigger();
      trigger.blur();
      const fallback = document.createElement('button');
      document.body.appendChild(fallback);
      const onClose = vi.fn();
      const ui = (node: typeof inspectorNode | null) => (
        <NodeDetailDrawer
          {...drawerProps(node, onClose)}
          fallbackFocusRef={{ current: fallback }}
          hiddenReason="이름 검색 「시설1」"
        />
      );
      try {
        media.wide = false;
        const { rerender } = render(ui(null));
        trigger.focus();
        rerender(ui(inspectorNode));

        fireEvent.click(showButton());
        rerender(ui(null));
        await waitFor(() => expect(document.activeElement).toBe(fallback));

        // 버튼 경로의 예외가 남지 않는다 — 다시 열어 X 로 닫으면 연 자리로 돌아간다.
        trigger.focus();
        rerender(ui(inspectorNode));
        fireEvent.click(screen.getByRole('button', { name: '닫기' }));
        rerender(ui(null));
        await waitFor(() => expect(document.activeElement).toBe(trigger));
      } finally {
        trigger.remove();
        fallback.remove();
      }
    });
  });
});

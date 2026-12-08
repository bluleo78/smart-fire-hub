/**
 * SchemaExplorer 자동 펼침 테이블 접기 단위 테스트 (WD-1299)
 *
 * 검색으로 자동 펼쳐진 테이블도 이름을 누르면 접히고, 검색을 비우면 직접 펼치지 않은 줄은 접힌 상태로 돌아가야 한다.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { SchemaExplorer } from './SchemaExplorer';

type Tables = React.ComponentProps<typeof SchemaExplorer>['tables'];

// t_a·t_b 는 컬럼 'zz_*' 로 검색에 걸려 자동 펼쳐지고, t_c 는 걸리지 않는다
const tables = [
  { tableName: 't_a', columns: [{ columnName: 'zz_x', dataType: 'text' }] },
  { tableName: 't_b', columns: [{ columnName: 'zz_y', dataType: 'text' }] },
  { tableName: 't_c', columns: [{ columnName: 'id', dataType: 'integer' }] },
] as unknown as Tables;

function setup() {
  render(<SchemaExplorer tables={tables} onInsertAtCursor={() => {}} />);
}
const search = (value: string) =>
  fireEvent.change(screen.getByLabelText('테이블 · 컬럼 검색'), { target: { value } });
// name 문자열은 기본이 전체 일치라 't_a' 가 't_a 테이블명 삽입' 버튼과 섞이지 않는다
const row = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(row(name));
// 지연된 검색어(useDeferredValue)가 반영될 때까지 기다리며 aria-expanded 를 확인한다
const expectExpanded = (name: string, value: boolean) =>
  waitFor(() => expect(row(name).getAttribute('aria-expanded')).toBe(String(value)));

describe('SchemaExplorer 자동 펼침 접기 (WD-1299)', () => {
  it('자동 펼침 줄을 누르면 접힌다', async () => {
    setup();
    search('zz');
    await expectExpanded('t_a', true);
    click('t_a');
    await expectExpanded('t_a', false);
    await expectExpanded('t_b', true);
  });

  it('접은 자동 펼침 줄을 다시 누르면 직접 펼친 것으로 보아 검색을 비워도 펼친 채 남는다', async () => {
    setup();
    search('zz');
    await expectExpanded('t_a', true);
    click('t_a');
    await expectExpanded('t_a', false);
    click('t_a');
    await expectExpanded('t_a', true);
    search('');
    await expectExpanded('t_b', false);
    await expectExpanded('t_a', true);
  });

  it('대소문자만 바뀐 검색어에서는 접은 줄이 다시 펼쳐지지 않는다', async () => {
    setup();
    search('zz');
    await expectExpanded('t_a', true);
    click('t_a');
    await expectExpanded('t_a', false);
    search('ZZ');
    await expectExpanded('t_b', true);
    await expectExpanded('t_a', false);
  });

  it('자동 펼침 줄을 누른 뒤 검색을 비우면 펼친 채 남지 않는다', async () => {
    setup();
    search('zz');
    await expectExpanded('t_a', true);
    click('t_a');
    search('');
    await expectExpanded('t_a', false);
    await expectExpanded('t_b', false);
  });

  it('검색 전 직접 펼친 줄이 자동 펼침에도 들면 한 번 눌러 접히고, 검색을 비워도 접혀 있다', async () => {
    setup();
    click('t_a');
    await expectExpanded('t_a', true);
    search('zz');
    await expectExpanded('t_a', true);
    click('t_a');
    await expectExpanded('t_a', false);
    search('');
    await expectExpanded('t_a', false);
  });

  it('접은 뒤 검색어가 바뀌면 다시 자동으로 펼쳐진다', async () => {
    setup();
    search('zz');
    await expectExpanded('t_a', true);
    click('t_a');
    await expectExpanded('t_a', false);
    search('zz_');
    await expectExpanded('t_a', true);
  });

  it('자동 펼침이 아닌 줄은 지금처럼 직접 펼치면 검색을 비워도 남는다', async () => {
    setup();
    // 't_' 는 테이블 이름에만 걸려 자동 펼침이 없다
    search('t_');
    await expectExpanded('t_c', false);
    click('t_c');
    await expectExpanded('t_c', true);
    search('');
    await expectExpanded('t_c', true);
  });
});

import { Download, Globe,Plus, Terminal, Upload } from 'lucide-react';
import type { Ref } from 'react';

import { Button } from '../../../components/ui/button';
import { ExportBlockedTooltip } from '../../../components/ui/ExportBlockedTooltip';
import { SearchInput } from '../../../components/ui/search-input';

interface DataTableToolbarProps {
  dataSearch: string;
  onSearchChange: (value: string) => void;
  sqlEditorOpen: boolean;
  /**
   * 쓰기 진입점 콜백 — 미지정이면 해당 버튼을 그리지 않는다. 권한(SQL 실행·행 추가·임포트=data:import,
   * API 가져오기=pipeline:write)이 없는 사용자에게 누르면 늘 403 인 버튼을 숨기기 위함이다 (WD-139).
   */
  onToggleSqlEditor?: () => void;
  onAddRow?: () => void;
  onImport?: () => void;
  onExport: () => void;
  onApiImport?: () => void;
  /** 조회자 기준 내보내기 가능 — false 면 「내보내기」를 비활성하고 사유 툴팁을 띄운다(S4 UI 수준 차단). */
  exportAllowed: boolean;
  /**
   * 검색 입력의 ref (WD-985) — 「검색 초기화」 뒤 초점을 검색 입력으로 되돌리려는 호출부(DatasetDataTab)가 넘긴다.
   * SearchInput 의 inputRef 로 그대로 준다. 미지정이면 기존 호출부 동작 그대로다.
   */
  searchInputRef?: Ref<HTMLInputElement>;
}

export function DataTableToolbar({
  dataSearch,
  onSearchChange,
  sqlEditorOpen,
  onToggleSqlEditor,
  onAddRow,
  onImport,
  onExport,
  onApiImport,
  exportAllowed,
  searchInputRef,
}: DataTableToolbarProps) {
  return (
    // 좁은 화면(390px)에선 버튼이 한 줄에 다 들어가지 않아 가로로 넘치고 탭 바와 겹쳤다 — 줄바꿈으로 흘린다.
    <div className="flex flex-wrap items-center gap-3">
      <SearchInput
        placeholder="데이터 검색..."
        value={dataSearch}
        onChange={onSearchChange}
        // 줄바꿈 시 검색창이 남은 폭으로 눌려 아이콘만 남지 않게 최소 폭을 둔다(좁으면 한 줄을 통째로 쓴다)
        className="min-w-[12rem]"
        // 「검색 초기화」 뒤 초점이 검색 입력으로 돌아오게(WD-985) — 호출부가 넘긴 ref 를 안쪽 input 에 그대로 준다
        inputRef={searchInputRef}
      />
      {onToggleSqlEditor && (
        <Button
          variant={sqlEditorOpen ? 'default' : 'outline'}
          onClick={onToggleSqlEditor}
        >
          <Terminal className="h-4 w-4" />
          SQL
        </Button>
      )}
      {onAddRow && (
        <Button variant="outline" onClick={onAddRow}>
          <Plus className="h-4 w-4" />
          행 추가
        </Button>
      )}
      {onImport && (
        <Button variant="outline" onClick={onImport}>
          <Upload className="h-4 w-4" />
          임포트
        </Button>
      )}
      {onApiImport && (
        <Button variant="outline" onClick={onApiImport}>
          <Globe className="h-4 w-4" />
          API 가져오기
        </Button>
      )}
      {/* 주 내보내기 버튼은 숨기지 않고 비활성+툴팁 — 사용자가 왜 못 내보내는지 알 수 있게(스펙 §5-4) */}
      <ExportBlockedTooltip blocked={!exportAllowed}>
        <Button variant="outline" onClick={onExport}>
          <Download className="h-4 w-4" />
          내보내기
        </Button>
      </ExportBlockedTooltip>
    </div>
  );
}

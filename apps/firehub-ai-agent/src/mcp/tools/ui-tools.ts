import { z } from 'zod/v4';
import type { SafeToolFn, JsonResultFn } from '../firehub-mcp-server.js';
import { canvasSchema, QUOTED_NUMBER_NOTE } from './shared-schemas.js';

export function registerUiTools(
  safeTool: SafeToolFn,
  jsonResult: JsonResultFn,
) {
  return [
    // 1. 데이터셋 정보 위젯 (프론트엔드에서 직접 API fetch — Reference pattern)
    safeTool(
      'show_dataset',
      '채팅에 데이터셋 정보를 카드로 표시합니다. 메타정보와 샘플 데이터를 인터랙티브 카드로 보여줍니다.',
      {
        datasetId: z.coerce.number().describe('표시할 데이터셋 ID'),
        canvas: canvasSchema,
      },
      async (args: { datasetId: number }) => {
        return jsonResult({ displayed: true, datasetId: args.datasetId });
      },
    ),

    // 2. 리치 테이블 위젯 (Passthrough — AI가 데이터 직접 전달)
    safeTool(
      'show_table',
      '채팅에 인터랙티브 테이블을 표시합니다. 정렬, 필터, 페이지네이션, CSV 내보내기를 지원합니다. execute_analytics_query 결과를 테이블로 보여줄 때 사용합니다.',
      {
        title: z.string().optional().describe('테이블 제목 (선택)'),
        sql: z.string().describe('테이블 데이터를 조회한 SQL 쿼리 (참조용)'),
        columns: z.array(z.string()).describe('컬럼 목록'),
        rows: z.array(z.record(z.string(), z.unknown())).max(2000, '최대 2000행까지 지원합니다').describe(`데이터 행 배열. ${QUOTED_NUMBER_NOTE}`),
        totalRows: z.number().optional().describe('전체 행 수 (표시용)'),
        canvas: canvasSchema,
      },
      async (args: {
        title?: string;
        sql: string;
        columns: string[];
        rows: Record<string, unknown>[];
        totalRows?: number;
      }) => {
        return jsonResult({
          displayed: true,
          rowCount: args.rows.length,
          totalRows: args.totalRows ?? args.rows.length,
        });
      },
    ),

    // 3. 딥링크 이동 (프론트엔드가 자동으로 페이지 이동)
    safeTool(
      'navigate_to',
      '사용자를 메인 UI의 특정 페이지로 안내합니다. 다음 상황에서 사용하세요: (1) 사용자가 명시적으로 이동을 요청한 경우 (2) 채팅보다 해당 페이지의 UI에서 직접 보거나 조작하는 것이 사용자에게 더 도움이 되는 경우 (3) 사용자의 다음 행동이 해당 페이지에서의 후속 작업(편집, 실행, 상세 확인 등)일 가능성이 높은 경우. 예: 데이터셋 생성 후 → 데이터셋 상세로 이동, "쿼리 작성할래" → 쿼리 에디터로 이동, "파이프라인 실행 결과 확인" → 파이프라인 상세로 이동.',
      {
        type: z.string().describe('이동할 페이지 타입. 사용 가능한 타입은 세션 시작 시 전달된 네비게이션 컨텍스트를 참조하세요. 목록: type만, 상세: type+id'),
        id: z.coerce.number().optional().describe('리소스 ID (생략 시 목록 페이지로 이동)'),
        label: z.string().describe('표시할 이름 (예: "데이터셋 목록", "소방장비 현황")'),
        canvas: canvasSchema,
      },
      async (args: { type: string; id?: number; label: string }) => {
        return jsonResult({ navigated: true, type: args.type, id: args.id });
      },
    ),

    // 4. 파이프라인 실행 상태 (Reference pattern)
    safeTool(
      'show_pipeline',
      '채팅에 파이프라인 실행 상태를 카드로 표시합니다. 실행 상태, 스텝 진행률, 소요 시간을 보여줍니다.',
      {
        pipelineId: z.coerce.number().describe('파이프라인 ID'),
        canvas: canvasSchema,
      },
      async (args: { pipelineId: number }) => {
        return jsonResult({ displayed: true, pipelineId: args.pipelineId });
      },
    ),

    // 5. 데이터셋 목록 (Passthrough — AI가 list_datasets 결과 전달)
    safeTool(
      'show_dataset_list',
      '데이터셋 목록을 카드 UI 위젯으로 시각화합니다. **표시 전용 — 데이터 조회 도구가 아님**. 사용자가 "대시보드에 추가", "카드로 보여줘", "위젯으로 표시" 등 시각화를 명시했을 때만 사용하고, 반드시 find_datasets 또는 list_datasets로 조회한 결과를 items로 전달하세요. 단순 "목록 보여줘"/"조회해줘"는 list_datasets만 호출한 뒤 자연어로 요약합니다.',
      {
        items: z.array(z.object({
          id: z.coerce.number(),
          name: z.string(),
          storageType: z.string().optional(),
          originType: z.string().optional(),
          rowCount: z.coerce.number().optional(),
          updatedAt: z.string().optional(),
        })).describe('데이터셋 목록'),
        canvas: canvasSchema,
      },
      async (args: { items: Array<Record<string, unknown>> }) => {
        return jsonResult({ displayed: true, count: args.items.length });
      },
    ),

    // 5-1. FILE(오브젝트) 데이터셋 파일 목록 (Reference — FE가 /objects API fetch)
    safeTool(
      'show_dataset_files',
      'FILE(오브젝트) 데이터셋의 파일 목록을 채팅에 인라인 카드로 표시합니다. **표시 전용 — 데이터 조회 도구가 아님**. datasetId만 넘기면 프론트엔드가 직접 파일 목록을 조회·렌더하고, 각 파일 클릭 시 다운로드/미리보기 링크를 발급합니다. find_datasets 결과 storageType === "FILE" 데이터셋을 사용자가 "보여줘/목록/카드로" 요청할 때 사용하세요. 파일 개수·용량·형식 등 요약 분석이 필요하면 summarize_dataset_files를 사용합니다.',
      {
        datasetId: z.coerce.number().describe('표시할 FILE 데이터셋 ID'),
        canvas: canvasSchema,
      },
      async (args: { datasetId: number }) => {
        return jsonResult({ displayed: true, datasetId: args.datasetId });
      },
    ),

    // 6. 파이프라인 목록 (Passthrough)
    safeTool(
      'show_pipeline_list',
      '파이프라인 목록을 카드 UI 위젯으로 시각화합니다. **표시 전용 — 데이터 조회 도구가 아님**. 사용자가 "대시보드에 추가", "카드로 보여줘", "위젯으로 표시" 등 시각화를 명시했을 때만 사용하고, 반드시 list_pipelines로 먼저 조회한 결과를 items로 전달하세요. 단순 "목록 보여줘"/"조회해줘"는 list_pipelines만 호출한 뒤 자연어로 요약합니다.',
      {
        items: z.array(z.object({
          id: z.coerce.number(),
          name: z.string(),
          isActive: z.boolean().optional(),
          stepCount: z.coerce.number().optional(),
          triggerCount: z.coerce.number().optional(),
          lastStatus: z.string().optional(),
        })).describe('파이프라인 목록'),
        canvas: canvasSchema,
      },
      async (args: { items: Array<Record<string, unknown>> }) => {
        return jsonResult({ displayed: true, count: args.items.length });
      },
    ),

    // 7. 대시보드 KPI 요약 (Reference pattern — FE가 dashboard API fetch)
    safeTool(
      'show_dashboard_summary',
      '채팅에 시스템 전체 현황 대시보드를 표시합니다. 데이터셋/파이프라인 수, 건강 상태, 주의 필요 항목 등 KPI를 보여줍니다.',
      {},
      async () => {
        return jsonResult({ displayed: true });
      },
    ),

    // 8. 최근 활동 피드 (Reference pattern — FE가 activity API fetch)
    safeTool(
      'show_activity',
      '채팅에 최근 활동 타임라인을 표시합니다. 파이프라인 실행, 데이터셋 변경, 오류 등 최근 이벤트를 시간순으로 보여줍니다.',
      {
        size: z.coerce.number().optional().describe('표시할 항목 수 (기본 10)'),
        canvas: canvasSchema,
      },
      async (args: { size?: number }) => {
        return jsonResult({ displayed: true, size: args.size ?? 10 });
      },
    ),

    // 9. 리포트 빌더 위젯 (Passthrough — AI가 generate_report 결과 전달)
    safeTool(
      'show_report_builder',
      '생성된 리포트를 챗에 인라인 위젯으로 표시합니다. generate_report 결과를 사용자에게 보여줄 때 사용합니다.',
      {
        title: z.string().describe('리포트 제목'),
        question: z.string().describe('원래 비즈니스 질문'),
        templateStructure: z.object({
          sections: z.array(z.object({
            key: z.string(),
            label: z.string(),
            type: z.string(),
            instruction: z.string().optional(),
            required: z.boolean().optional(),
          })),
          output_format: z.string().optional(),
        }).describe('리포트 구조'),
        sectionContents: z.record(z.string(), z.string()).describe('각 섹션의 분석 결과'),
        style: z.string().optional(),
        canvas: canvasSchema,
      },
      async (args: {
        title: string;
        question: string;
        templateStructure: {
          sections: Array<{
            key: string;
            label: string;
            type: string;
            instruction?: string;
            required?: boolean;
          }>;
          output_format?: string;
        };
        sectionContents: Record<string, string>;
        style?: string;
      }) => {
        return jsonResult({
          widgetType: 'report_builder',
          title: args.title,
          question: args.question,
          templateStructure: args.templateStructure,
          sectionContents: args.sectionContents,
          style: args.style,
        });
      },
    ),
  ];
}

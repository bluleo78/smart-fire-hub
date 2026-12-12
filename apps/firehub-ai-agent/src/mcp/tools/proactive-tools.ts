import { z } from 'zod/v4';
import { descriptionParam } from './shared-schemas.js';
import type { FireHubApiClient } from '../api-client.js';
import type { SafeToolFn, JsonResultFn } from '../firehub-mcp-server.js';

/** 기본 "일반 분석" 리포트 템플릿 프리셋
 * templateStructure를 생략한 경우 자동으로 적용됩니다.
 */
const DEFAULT_ANALYSIS_TEMPLATE = {
  sections: [
    { key: 'executive_summary', label: '핵심 요약', type: 'text', required: true },
    { key: 'data_analysis', label: '데이터 분석', type: 'text', required: true },
    { key: 'key_metrics', label: '주요 지표', type: 'cards', required: true },
    { key: 'recommendations', label: '권장 사항', type: 'recommendation' },
  ],
  output_format: 'markdown',
};

export function registerProactiveTools(
  apiClient: FireHubApiClient,
  safeTool: SafeToolFn,
  jsonResult: JsonResultFn,
) {
  return [
    safeTool(
      'list_proactive_jobs',
      '스마트 작업(정기 AI 분석) 목록을 조회합니다',
      {},
      async () => {
        const result = await apiClient.listSmartJobs();
        return jsonResult(result);
      },
    ),

    safeTool(
      'create_proactive_job',
      '새 스마트 작업을 생성합니다. cron 스케줄에 따라 AI가 자동으로 분석을 실행하고 결과를 전달합니다. 같은 이름이 이미 있으면 409(DUPLICATE_NAME)로 거절된다 — 사용자에게 알리고 다른 이름으로 다시 시도한다.',
      {
        name: z.string().describe('작업 이름'),
        prompt: z.string().describe('AI 분석 프롬프트 (어떤 분석을 수행할지 기술)'),
        cronExpression: z
          .string()
          .describe('cron 표현식 (예: "0 9 * * *" = 매일 오전 9시, "0 9 * * 1" = 매주 월요일 오전 9시)'),
        timezone: z.string().optional().describe('타임존 (기본: Asia/Seoul)'),
        templateId: z.number().optional().describe('리포트 양식 ID'),
        // 지원 채널만 화이트리스트로 제한 (#594) — 서버에도 동일 화이트리스트가 있어 이중 방어.
        // 여기서 막으면 모델이 프롬프트 규칙을 우회해도 스키마 검증 단계에서 에러가 나 도구 호출 자체가 실패한다.
        channels: z
          .array(z.enum(['CHAT', 'EMAIL', 'WEBHOOK']))
          .optional()
          .describe(
            '전달 채널 목록(미지정 = 작업 주인에게 채팅 CHAT). 서버에는 config.channels 로 저장된다. CHAT/EMAIL/WEBHOOK만 지원',
          ),
        config: z
          .record(z.string(), z.unknown())
          .optional()
          .describe('JSON 설정 (channels, advancedOptions 등). 채널은 channels 인자로 주면 config.channels 로 저장된다 — 둘을 함께 주면 config.channels 가 우선하고 channels 인자는 무시된다. 생략하면 기본 채널 CHAT 만 담은 config(channels: CHAT)로 전송됨'),
      },
      async (args: {
        name: string;
        prompt: string;
        cronExpression: string;
        timezone?: string;
        templateId?: number;
        channels?: string[];
        config?: Record<string, unknown>;
      }) => {
        // 서버 CreateProactiveJobRequest.config는 @NotNull. api-client에서 기본값 {} 주입.
        const result = await apiClient.createSmartJob(args);
        return jsonResult(result);
      },
    ),

    safeTool(
      'update_proactive_job',
      '스마트 작업을 수정합니다. 활성화/비활성화, 스케줄, 프롬프트 등을 변경할 수 있습니다. 같은 이름이 이미 있으면 409(DUPLICATE_NAME)로 거절된다 — 사용자에게 알리고 다른 이름으로 다시 시도한다.',
      {
        id: z.number().describe('스마트 작업 ID'),
        name: z.string().optional().describe('작업 이름'),
        prompt: z.string().optional().describe('AI 분석 프롬프트'),
        cronExpression: z.string().optional().describe('cron 표현식'),
        timezone: z.string().optional().describe('타임존'),
        templateId: z.number().optional().describe('리포트 양식 ID'),
        // 생성 도구와 동일한 화이트리스트 (#594)
        channels: z
          .array(z.enum(['CHAT', 'EMAIL', 'WEBHOOK']))
          .optional()
          .describe(
            '전달 채널 목록. 주면 기존 설정은 그대로 두고 채널만 바꾼다(config.channels 로 저장). CHAT/EMAIL/WEBHOOK만 지원',
          ),
        enabled: z.boolean().optional().describe('활성화 여부'),
        config: z
          .record(z.string(), z.unknown())
          .optional()
          .describe('JSON 설정 (channels, advancedOptions 등). config 와 channels 를 함께 주면 config.channels 가 우선하고 channels 인자는 무시된다'),
      },
      async (args: {
        id: number;
        name?: string;
        prompt?: string;
        cronExpression?: string;
        timezone?: string;
        templateId?: number;
        channels?: string[];
        enabled?: boolean;
        config?: Record<string, unknown>;
      }) => {
        const { id, ...data } = args;
        const result = await apiClient.updateSmartJob(id, data);
        return jsonResult(result);
      },
    ),

    safeTool(
      'delete_proactive_job',
      '스마트 작업을 삭제합니다',
      {
        id: z.number().describe('스마트 작업 ID'),
      },
      async (args: { id: number }) => {
        const result = await apiClient.deleteSmartJob(args.id);
        return jsonResult(result);
      },
    ),

    safeTool(
      'execute_proactive_job',
      '스마트 작업을 즉시 실행합니다. 스케줄을 기다리지 않고 지금 바로 AI 분석을 실행합니다.',
      {
        id: z.number().describe('스마트 작업 ID'),
      },
      async (args: { id: number }) => {
        const result = await apiClient.executeSmartJob(args.id);
        return jsonResult(result);
      },
    ),

    safeTool(
      'list_report_templates',
      // #632: 목록은 요약(이름/설명/섹션 개수)만 반환하고 섹션 전체 구조(key/label/type/instruction)와
      // style은 포함하지 않는다 — 특정 양식의 상세 구조가 필요하면 반드시 get_report_template을
      // 추가로 호출해야 한다.
      '리포트 양식 목록을 요약 정보(이름/설명/섹션 개수)로 조회합니다. 섹션 상세 구조나 style이 필요하면 get_report_template을 별도로 호출하세요.',
      {
        page: z.number().int().min(0).optional().describe('0-based 페이지 번호 (기본: 0)'),
        size: z.number().int().min(1).max(200).optional().describe('페이지당 개수 (기본: 50)'),
      },
      async (args: { page?: number; size?: number }) => {
        const result = await apiClient.listReportTemplates(args);
        return jsonResult(result);
      },
    ),

    safeTool(
      'create_report_template',
      '커스텀 리포트 양식을 생성합니다. 스마트 작업의 AI 분석 결과를 구조화된 형식으로 출력하는 데 사용됩니다. 같은 이름이 이미 있으면 409(DUPLICATE_NAME)로 거절된다 — 사용자에게 알리고 다른 이름으로 다시 시도한다.',
      {
        name: z.string().describe('양식 이름'),
        description: descriptionParam('리포트 양식'),
        structure: z
          .object({
            sections: z.array(
              z.object({
                key: z.string().describe('섹션 키 (영문, 고유 식별자)'),
                label: z.string().describe('섹션 레이블 (표시 이름)'),
                required: z.boolean().optional().describe('필수 여부'),
                type: z.string().optional().describe('섹션 타입 (예: text, table, chart)'),
                // #248: 섹션별 AI 작성 지침. 누락 시 백엔드 저장 후에도 빈 스켈레톤이 되어
                // template-builder 규칙("instruction은 구체적이고 명확해야 한다")이 무력화됨.
                instruction: z
                  .string()
                  .optional()
                  .describe('섹션별 AI 작성 지침 (해당 섹션에 어떤 내용을 어떻게 작성할지)'),
              }),
            ),
            output_format: z.string().describe('출력 형식 (예: "markdown")'),
          })
          .describe('리포트 구조 정의'),
      },
      async (args: {
        name: string;
        description?: string;
        structure: {
          sections: Array<{
            key: string;
            label: string;
            required?: boolean;
            type?: string;
            instruction?: string;
          }>;
          output_format: string;
        };
      }) => {
        const result = await apiClient.createReportTemplate(args);
        return jsonResult(result);
      },
    ),

    safeTool(
      'generate_report',
      '분석 결과를 구조화된 리포트로 생성하고 인라인 위젯으로 표시합니다. templateStructure를 생략하면 기본 "일반 분석" 프리셋이 자동 적용됩니다.',
      {
        // 리포트 제목 (필수)
        title: z.string().describe('리포트 제목'),
        // 원래 비즈니스 질문
        question: z.string().describe('비즈니스 질문'),
        // 분석에 사용한 데이터셋 ID 목록 (선택)
        datasetIds: z
          .array(z.number())
          .optional()
          .describe('분석 대상 데이터셋 ID 목록'),
        // 리포트 구조 — 생략 시 DEFAULT_ANALYSIS_TEMPLATE 자동 적용
        templateStructure: z
          .object({
            sections: z.array(
              z.object({
                key: z.string(),
                label: z.string(),
                type: z.string(),
                instruction: z.string().optional(),
                required: z.boolean().optional(),
              }),
            ),
            output_format: z.string().optional(),
          })
          .optional()
          .describe('리포트 구조 (생략 시 일반 분석 프리셋 적용)'),
        // 각 섹션의 분석 결과 콘텐츠
        sectionContents: z
          .record(z.string(), z.string())
          .describe('각 섹션의 분석 결과'),
        // 작성 스타일 (선택)
        style: z.string().optional().describe('작성 스타일'),
      },
      async (args: {
        title: string;
        question: string;
        datasetIds?: number[];
        templateStructure?: {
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
        // templateStructure가 없으면 기본 "일반 분석" 프리셋을 적용합니다
        const template = args.templateStructure ?? DEFAULT_ANALYSIS_TEMPLATE;
        return jsonResult({
          // widgetType을 통해 프론트엔드에서 ReportBuilderWidget으로 렌더링됩니다
          widgetType: 'report_builder',
          title: args.title,
          question: args.question,
          datasetIds: args.datasetIds ?? [],
          templateStructure: template,
          sectionContents: args.sectionContents,
          style: args.style,
        });
      },
    ),

    safeTool(
      'get_report_template',
      '리포트 양식의 상세 정보(섹션 구조 포함)를 조회합니다',
      {
        id: z.number().describe('리포트 양식 ID'),
      },
      async (args: { id: number }) => {
        const result = await apiClient.getReportTemplate(args.id);
        return jsonResult(result);
      },
    ),

    safeTool(
      'update_report_template',
      '리포트 양식을 수정합니다. 이름, 설명, 스타일, 섹션 구조를 변경할 수 있습니다. 같은 이름이 이미 있으면 409(DUPLICATE_NAME)로 거절된다 — 사용자에게 알리고 다른 이름으로 다시 시도한다.',
      {
        id: z.number(),
        name: z.string().optional(),
        description: descriptionParam('리포트 양식'),
        style: z.string().optional(),
        structure: z
          .object({
            sections: z.array(
              z.object({
                key: z.string().describe('섹션 키 (영문, 고유 식별자)'),
                label: z.string().describe('섹션 레이블 (표시 이름)'),
                required: z.boolean().optional().describe('필수 여부'),
                type: z.string().optional().describe('섹션 타입'),
                // #248: 섹션별 AI 작성 지침 (create와 동일 사유)
                instruction: z
                  .string()
                  .optional()
                  .describe('섹션별 AI 작성 지침'),
              }),
            ),
            output_format: z.string().describe('출력 형식'),
          })
          .optional(),
      },
      async (args: {
        id: number;
        name?: string;
        description?: string;
        style?: string;
        structure?: {
          sections: Array<{
            key: string;
            label: string;
            required?: boolean;
            type?: string;
            instruction?: string;
          }>;
          output_format: string;
        };
      }) => {
        const { id, ...data } = args;
        const result = await apiClient.updateReportTemplate(id, data);
        return jsonResult(result);
      },
    ),

    safeTool(
      'delete_report_template',
      '리포트 양식을 삭제합니다',
      {
        id: z.number().describe('리포트 양식 ID'),
      },
      async (args: { id: number }) => {
        const result = await apiClient.deleteReportTemplate(args.id);
        return jsonResult(result);
      },
    ),

    safeTool(
      'list_job_executions',
      '스마트 작업의 실행 이력 목록을 조회합니다. 상태·시작/종료 시각·전달 채널 등 요약 정보만 반환하며, ' +
        '리포트 본문(summary/sections 등)은 포함하지 않습니다(#604). 특정 실행의 리포트 본문이 필요하면 ' +
        '이 도구로 얻은 executionId로 get_execution을 호출하세요. 대량 조회 시 offset=0,1,2,...로 limit=1씩 ' +
        '순차 반복 호출하지 말고, 필요한 개수만큼 limit을 한 번에 지정해 호출하세요.',
      {
        jobId: z.number(),
        limit: z.number().optional().describe('조회 개수 (기본 10)'),
        offset: z.number().optional().describe('건너뛸 개수'),
      },
      async (args: { jobId: number; limit?: number; offset?: number }) => {
        const { jobId, ...params } = args;
        const result = await apiClient.listJobExecutions(jobId, params);
        return jsonResult(result);
      },
    ),

    safeTool(
      'get_execution',
      '특정 실행의 상세 결과를 조회합니다. 분석 결과, 상태, 전달 채널 등을 확인할 수 있습니다.',
      {
        jobId: z.number(),
        executionId: z.number(),
      },
      async (args: { jobId: number; executionId: number }) => {
        const result = await apiClient.getExecution(args.jobId, args.executionId);
        return jsonResult(result);
      },
    ),

    safeTool(
      'save_as_smart_job',
      '챗에서 생성한 분석을 스마트 작업 + 리포트 양식으로 저장합니다. 같은 이름이 이미 있으면 409(DUPLICATE_NAME)로 거절된다 — 사용자에게 알리고 다른 이름으로 다시 시도한다.',
      {
        name: z.string().describe('스마트 작업 이름'),
        templateStructure: z
          .object({
            sections: z.array(
              z.object({
                key: z.string(),
                label: z.string(),
                type: z.string(),
                instruction: z.string().optional(),
                required: z.boolean().optional(),
              }),
            ),
            output_format: z.string().optional(),
          })
          .describe('리포트 양식 구조'),
        prompt: z.string().describe('AI 분석 프롬프트'),
        style: z.string().optional(),
        cronExpression: z.string().optional().describe('Cron 표현식'),
        // 생성/수정 도구와 동일한 화이트리스트 (#594, #603) — 서버에도 동일 화이트리스트가 있어 이중 방어.
        channels: z
          .array(z.enum(['CHAT', 'EMAIL', 'WEBHOOK']))
          .optional()
          .describe('전달 채널 목록 (기본: ["CHAT"]). CHAT/EMAIL/WEBHOOK만 지원'),
      },
      async (args: {
        name: string;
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
        prompt: string;
        style?: string;
        cronExpression?: string;
        channels?: Array<'CHAT' | 'EMAIL' | 'WEBHOOK'>;
      }) => {
        const result = await apiClient.createSmartJobWithTemplate({
          name: args.name,
          prompt: args.prompt,
          cronExpression: args.cronExpression,
          channels: args.channels,
          templateName: `${args.name} 양식`,
          templateStructure: {
            sections: args.templateStructure.sections,
            output_format: args.templateStructure.output_format ?? 'markdown',
          },
          templateStyle: args.style,
        });
        return jsonResult(result);
      },
    ),
  ];
}

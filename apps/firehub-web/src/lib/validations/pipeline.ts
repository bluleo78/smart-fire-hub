// 이름 길이 한도에는 한국어 메시지를 꼭 붙인다 — 없으면 zod 영어 기본 문구(「Too big: expected string…」)가 화면에 그대로 뜬다(WD-360).
import { z } from 'zod';

import { hasVisibleText } from '@/lib/text-rules';

// 이름 규칙은 아래 네 스키마가 함께 쓴다. 보이는 글자가 없는 이름(폭 없는 문자 등)은 서버가 거절하므로 빈 이름과 같은 문구로 막는다(WD-2072).
// 값은 바꾸지 않는다 — 글자에 섞인 폭 없는 문자는 그대로 저장한다.
const stepNameSchema = z.string().refine(hasVisibleText, '스텝 이름을 입력하세요').max(100, '스텝 이름은 100자 이하여야 합니다');
const pipelineNameSchema = z
  .string()
  .refine(hasVisibleText, '파이프라인 이름을 입력하세요')
  .max(100, '파이프라인 이름은 100자 이하여야 합니다');

export const pipelineStepSchema = z.object({
  name: stepNameSchema,
  description: z.string().optional().or(z.literal('')),
  scriptType: z.enum(['SQL', 'PYTHON', 'API_CALL', 'AI_CLASSIFY'], { message: '스크립트 타입을 선택하세요' }),
  scriptContent: z.string().optional().or(z.literal('')),
  // 서버가 원문을 가린 스텝(WD-1306) — 스크립트가 비어 있어도 정상이라 빈 스크립트 검증에서 뺀다
  scriptMasked: z.boolean().optional(),
  outputDatasetId: z.number().nullable().default(null),
  inputDatasetIds: z.array(z.number()).default([]),
  dependsOnStepNames: z.array(z.string()).default([]),
  loadStrategy: z.enum(['REPLACE', 'APPEND', 'MERGE']).default('REPLACE'),
  apiConfig: z.record(z.string(), z.unknown()).optional(),
  // AI_CLASSIFY 스텝 설정 (백엔드 PipelineStepRequest.aiConfig와 일치)
  aiConfig: z.record(z.string(), z.unknown()).optional(),
  apiConnectionId: z.number().nullable().optional(),
}).refine(
  (data) => {
    if (data.scriptMasked || data.scriptType === 'API_CALL' || data.scriptType === 'AI_CLASSIFY') {
      return true;
    }
    return !!data.scriptContent;
  },
  {
    message: '스크립트 또는 API 설정을 입력하세요',
    path: ['scriptContent'],
  }
);

export const createPipelineSchema = z.object({
  name: pipelineNameSchema,
  description: z.string().optional().or(z.literal('')),
  steps: z.array(pipelineStepSchema).min(1, '최소 1개의 스텝을 정의하세요'),
});

export type CreatePipelineFormData = z.infer<typeof createPipelineSchema>;
export type PipelineStepFormData = z.infer<typeof pipelineStepSchema>;

/** 에디터에서 save() 시 사용하는 검증 스키마 */
export const editorStepSchema = z.object({
  name: stepNameSchema,
  description: z.string().optional().or(z.literal('')),
  scriptType: z.enum(['SQL', 'PYTHON', 'API_CALL', 'AI_CLASSIFY'], { message: '스크립트 타입을 선택하세요' }),
  scriptContent: z.string().optional().or(z.literal('')),
  // 서버가 원문을 가린 스텝(WD-1306) — 스크립트가 비어 있어도 정상이라 빈 스크립트 검증에서 뺀다
  scriptMasked: z.boolean().optional(),
  outputDatasetId: z.number().nullable(),
  inputDatasetIds: z.array(z.number()).default([]),
  loadStrategy: z.enum(['REPLACE', 'APPEND', 'MERGE']).default('REPLACE'),
  apiConfig: z.record(z.string(), z.unknown()).optional(),
  // AI_CLASSIFY 스텝 설정 (백엔드 PipelineStepRequest.aiConfig와 일치)
  aiConfig: z.record(z.string(), z.unknown()).optional(),
  apiConnectionId: z.number().nullable().optional(),
}).refine(
  (data) => {
    if (data.scriptMasked || data.scriptType === 'API_CALL' || data.scriptType === 'AI_CLASSIFY') {
      // apiConfig/aiConfig 숫자 필드(재시도 횟수/타임아웃 등)는
      // ApiCallStepConfig.tsx의 onChange 클램핑으로 저장 시점에 이미 범위 강제됨 (#560)
      return true;
    }
    return !!data.scriptContent;
  },
  {
    message: '스크립트를 입력하세요',
    path: ['scriptContent'],
  }
);

export const editorPipelineSchema = z.object({
  name: pipelineNameSchema,
  description: z.string().optional().or(z.literal('')),
  steps: z.array(editorStepSchema).min(1, '최소 1개의 스텝을 정의하세요'),
});

export type EditorPipelineFormData = z.infer<typeof editorPipelineSchema>;

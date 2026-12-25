import { z } from 'zod';

import { NAME_MAX_LENGTH } from '../clone-name';

export const reportTemplateSchema = z.object({
  // 공백만 있는 이름은 비어 있는 것으로 본다(WD-501) — trim 없이 min(1) 이면 "   " 가 통과해 버튼이 켜지고
  // 서버 @NotBlank 400 을 받았다. trim 이라 앞뒤 공백을 잘라 보낸다.
  // 한도는 서버 @Size·DB varchar(200)·복제 이름과 같아야 한다(WD-1991) — 더 좁으면 복제본이나 화면 밖에서 만든
  // 긴 이름의 양식을 설명만 고쳐도 저장할 수 없다. 다시 어긋나지 않게 복제가 쓰는 상수를 가져다 쓴다.
  name: z
    .string()
    .trim()
    .min(1, '이름을 입력해주세요.')
    .max(NAME_MAX_LENGTH, `${NAME_MAX_LENGTH}자 이내로 입력해주세요.`),
  description: z.string().max(500, '500자 이내로 입력해주세요.').optional().or(z.literal('')),
});

export type ReportTemplateFormValues = z.infer<typeof reportTemplateSchema>;

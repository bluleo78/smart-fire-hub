/**
 * AI 챗 첨부의 종류와 형식 이름 판정 (WD-1924)
 *
 * 왜: 브라우저가 주는 형식 이름은 컴퓨터 설정에 따라 비거나(.md) 다른 값(.csv → 엑셀)이 된다.
 * 붙일 때 한 번 「종류 + 서버가 아는 형식 이름」으로 정해, 고를 수 있는 형식은 보낼 수 있고 서버가 받지 않는 파일은 바로 거절한다.
 * 두 표는 서버 FileUploadService 와 같아야 한다(ALLOWED_MIME_TYPES·MIME_TO_CATEGORY, resolveMimeType 의 확장자 표).
 * 확장자를 보는 때는 다르다: 여기는 형식 이름이 비었거나 서버가 모르는 값이면 보고, 서버는 비었거나 octet-stream 일 때만 본다.
 * 그래서 아래 resolveChatAttachment 가 정한 이름으로 파일을 다시 싸야 한다 — 빼면 엑셀 형식으로 온 .csv 를 서버가 거절한다.
 */

export type ChatAttachmentCategory = 'IMAGE' | 'PDF' | 'TEXT' | 'DATA' | 'DOCUMENT';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** 서버가 아는 형식 이름 → 종류. 객체 대신 Map — 'constructor' 같은 값이 걸리지 않게 */
const CATEGORY_BY_MIME = new Map<string, ChatAttachmentCategory>([
  ['image/png', 'IMAGE'],
  ['image/jpeg', 'IMAGE'],
  ['image/gif', 'IMAGE'],
  ['image/webp', 'IMAGE'],
  ['application/pdf', 'PDF'],
  ['text/plain', 'TEXT'],
  ['text/markdown', 'TEXT'],
  ['application/json', 'TEXT'],
  ['text/xml', 'TEXT'],
  ['application/xml', 'TEXT'],
  ['text/yaml', 'TEXT'],
  ['application/x-yaml', 'TEXT'],
  ['text/csv', 'DATA'],
  ['application/csv', 'DATA'],
  [XLSX_MIME, 'DATA'],
  [DOCX_MIME, 'DOCUMENT'],
]);

/** 확장자 → 형식 이름. 브라우저의 형식 이름이 비었거나 서버가 모르는 값일 때만 쓴다 */
const MIME_BY_EXTENSION = new Map<string, string>([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['pdf', 'application/pdf'],
  ['txt', 'text/plain'],
  ['md', 'text/markdown'],
  ['json', 'application/json'],
  ['xml', 'text/xml'],
  ['yaml', 'text/yaml'],
  ['yml', 'text/yaml'],
  ['csv', 'text/csv'],
  ['xlsx', XLSX_MIME],
  ['docx', DOCX_MIME],
]);

/**
 * 파일 고르기 창의 accept. 위 표에서 만들어 고를 수 있는 것과 받는 것이 어긋나지 않게 한다.
 * 이미지는 형식 이름으로 적는다(휴대폰에서 사진 고르기가 열린다). image/* 는 서버가 받지 않는 svg·bmp 까지 고르게 해 쓰지 않는다.
 */
export const CHAT_ATTACHMENT_ACCEPT = [
  ...new Set([...MIME_BY_EXTENSION].map(([ext, mime]) => (mime.startsWith('image/') ? mime : `.${ext}`))),
].join(',');

/** 서버에 보낼 형식 이름. 받지 않는 파일이면 undefined */
function resolveMime(file: File): string | undefined {
  // 인자(;charset=…)를 떼고 소문자로 본다
  const declared = file.type.split(';')[0].trim().toLowerCase();
  if (CATEGORY_BY_MIME.has(declared)) return declared;
  // application/yaml 은 서버가 아는 이름의 별칭 — 확장자가 없어도 지금처럼 붙는다
  if (declared === 'application/yaml') return 'text/yaml';
  const dot = file.name.lastIndexOf('.');
  return dot < 0 ? undefined : MIME_BY_EXTENSION.get(file.name.slice(dot + 1).toLowerCase());
}

/** 종류와, 서버가 아는 형식 이름을 단 파일. 받지 않는 파일이면 null */
export function resolveChatAttachment(file: File): { file: File; category: ChatAttachmentCategory } | null {
  const type = resolveMime(file);
  const category = type && CATEGORY_BY_MIME.get(type);
  if (!type || !category) return null;
  // 서버는 전송 때의 형식 이름을 보므로, 다르면 그 이름으로 다시 싼다
  return {
    file: type === file.type ? file : new File([file], file.name, { type, lastModified: file.lastModified }),
    category,
  };
}

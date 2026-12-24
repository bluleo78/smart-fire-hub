/**
 * AI 챗 첨부의 종류·형식 이름 판정 (WD-1924)
 */
import { describe, expect, it } from 'vitest';

import { CHAT_ATTACHMENT_ACCEPT, resolveChatAttachment } from './chat-attachment-type';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const make = (name: string, type: string) => new File(['내용'], name, { type, lastModified: 1234 });

describe('resolveChatAttachment (WD-1924)', () => {
  it.each([
    ['a.md', '', 'TEXT', 'text/markdown'],
    ['a.csv', 'application/vnd.ms-excel', 'DATA', 'text/csv'],
    ['a.yaml', 'application/yaml', 'TEXT', 'text/yaml'],
    ['설정', 'application/yaml', 'TEXT', 'text/yaml'],
    ['보고서.v2.CSV', '', 'DATA', 'text/csv'],
    ['a.txt', 'text/plain;charset=utf-8', 'TEXT', 'text/plain'],
    ['a.csv', 'TEXT/CSV', 'DATA', 'text/csv'],
    ['a.docx', '', 'DOCUMENT', DOCX],
    ['a.yml', 'text/x-yaml', 'TEXT', 'text/yaml'],
    ['a.md', 'application/octet-stream', 'TEXT', 'text/markdown'],
  ])('%s (%s) → %s %s', (name, type, category, mime) => {
    const resolved = resolveChatAttachment(make(name, type));
    expect(resolved?.category).toBe(category);
    expect(resolved?.file.type).toBe(mime);
  });

  it.each([
    ['a.svg', 'image/svg+xml'],
    ['a.bmp', 'image/bmp'],
    ['a.xls', 'application/vnd.ms-excel'],
    ['README', ''],
    ['a.constructor', ''],
    ['a.exe', 'application/x-msdownload'],
  ])('%s (%s) 는 받지 않는다', (name, type) => {
    expect(resolveChatAttachment(make(name, type))).toBeNull();
  });

  // 서버 FileUploadService.ALLOWED_MIME_TYPES 와 같은 목록 — 확장자가 없어도 받고 파일을 다시 싸지 않는다
  it.each([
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
    [XLSX, 'DATA'],
    [DOCX, 'DOCUMENT'],
  ])('서버가 아는 %s 는 그대로 받는다', (type, category) => {
    const file = make('이름만', type);
    const resolved = resolveChatAttachment(file);
    expect(resolved?.category).toBe(category);
    expect(resolved?.file).toBe(file);
  });

  it('다시 싼 파일은 이름·크기·수정 시각·내용이 같다', async () => {
    const file = make('a.md', '');
    const resolved = resolveChatAttachment(file)!;
    expect(resolved.file).not.toBe(file);
    expect(resolved.file.name).toBe('a.md');
    expect(resolved.file.size).toBe(file.size);
    expect(resolved.file.lastModified).toBe(1234);
    expect(await resolved.file.text()).toBe('내용');
  });
});

describe('CHAT_ATTACHMENT_ACCEPT (WD-1924)', () => {
  it('서버가 받는 이미지 넷과 문서 확장자만 고르게 한다', () => {
    expect(CHAT_ATTACHMENT_ACCEPT).toBe(
      'image/png,image/jpeg,image/gif,image/webp,.pdf,.txt,.md,.json,.xml,.yaml,.yml,.csv,.xlsx,.docx',
    );
  });
});

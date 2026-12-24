import { client } from './client';

export interface UploadedFile {
  id: number;
  originalName: string;
  mimeType: string;
  fileSize: number;
  fileCategory: 'IMAGE' | 'PDF' | 'TEXT' | 'DATA';
  createdAt: string;
}

/** 채팅에 붙일 파일을 올린다. 응답은 보낸 순서다. signal 이 끊기면 올리기를 멈추고 거절한다 (WD-1843). */
export async function uploadFiles(files: File[], signal?: AbortSignal): Promise<UploadedFile[]> {
  const formData = new FormData();
  files.forEach((file) => formData.append('files', file));
  const { data } = await client.post('/files', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    signal,
  });
  return data;
}

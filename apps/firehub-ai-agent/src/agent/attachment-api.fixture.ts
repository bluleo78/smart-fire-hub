/**
 * 채팅 첨부 테스트용 가짜 firehub-api 클라이언트.
 *
 * 세 실행 경로(Claude SDK·CLI·opencode)의 첨부 테스트가 같은 가짜를 쓴다 — 첨부 API 의 응답 모양이 바뀌면
 * 여기 한 곳만 고친다. 쓰는 법: `vi.mock('../mcp/api-client.js', () => import('./attachment-api.fixture.js'))`.
 */

/** fileId → 업로드된 파일. 없는 id 는 다운로드 실패(만료/삭제)로 취급한다. */
export const files = new Map<
  number,
  { originalName: string; mimeType: string; fileCategory: string; content: Buffer }
>();

/** 등록된 파일을 찾는다 — 없으면 실제 api 의 404 처럼 던진다. */
function findFile(id: number) {
  const f = files.get(id);
  if (!f) throw new Error(`404 file ${id}`);
  return f;
}

/** 이름이 실제 클래스와 같아야 `vi.mock` 이 모듈째 바꿔 끼울 수 있다. */
export class FireHubApiClient {
  /** SDK 경로가 첨부와 함께 권한을 조회한다 — 첨부 테스트에는 권한이 필요 없다. */
  async getSessionPermissions(): Promise<string[]> {
    return [];
  }

  async getFileInfo(id: number) {
    const { originalName, mimeType, fileCategory, content } = findFile(id);
    return { originalName, mimeType, fileCategory, fileSize: content.length };
  }

  async downloadFile(id: number) {
    return findFile(id).content;
  }
}

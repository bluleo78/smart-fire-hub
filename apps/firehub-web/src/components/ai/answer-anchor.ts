/**
 * AI 답변 안의 # 링크(각주·제목)가 가리키는 자리로 간다 (WD-1874).
 * 왜 브라우저 기본 해시 이동을 쓰지 않는가: 답변마다 같은 각주 id 가 생겨 늘 첫 답변으로 가고, 주소도 바뀐다.
 */
import { focusAnchorTarget } from '../../lib/focus-lost';

const BLOCK = '[data-ai-answer-block]';
const ANSWER = '[data-ai-answer]';

/** 퍼센트 인코딩을 푼다 — 깨진 값은 원문 그대로 본다 */
function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 제목 글자를 GitHub 방식 슬러그로 만든다 */
function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replace(/ /g, '-');
}

/** 범위 안에서 id 가 같은 요소를, 없으면 슬러그가 같은 제목을 찾는다 */
function findTarget(scopes: Element[], raw: string, decoded: string): HTMLElement | undefined {
  const all = (selector: string) => scopes.flatMap((s) => Array.from(s.querySelectorAll<HTMLElement>(selector)));

  const byId = all('[id]').find((el) => el.id === raw || el.id === decoded);
  if (byId) return byId;

  // 같은 슬러그가 또 나오면 둘째부터 -1, -2 를 붙인다
  const seen = new Map<string, number>();
  return all('h1, h2, h3, h4, h5, h6').find((heading) => {
    const slug = slugify(heading.textContent ?? '');
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    return (count ? `${slug}-${count}` : slug) === decoded;
  });
}

/**
 * link 가 든 블록에서 먼저, 없으면 같은 답변의 모든 블록에서 hash('#…') 의 대상을 찾아 스크롤·포커스를 옮긴다.
 * 찾지 못하면 아무것도 하지 않고 false.
 */
export function goToAnswerAnchor(link: HTMLElement, hash: string): boolean {
  const raw = hash.slice(1);
  if (!raw) return false;
  const decoded = decode(raw);

  const block = link.closest(BLOCK);
  const answer = link.closest(ANSWER);
  const target =
    (block && findTarget([block], raw, decoded)) ??
    (answer && findTarget(Array.from(answer.querySelectorAll(BLOCK)), raw, decoded));
  if (!target) return false;

  target.scrollIntoView({ block: 'center' });
  focusAnchorTarget(target);
  return true;
}

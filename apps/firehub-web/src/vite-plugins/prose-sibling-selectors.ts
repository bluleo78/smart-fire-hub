import type { Plugin } from 'vite'

/**
 * `.prose`(`.prose-sm` 등 크기 변형 포함) 바로 뒤 `:where(...)` 안에서 인접 형제 결합자(+) 뒤의 보편 선택자 `*` 로 끝나는
 * 선택자 — @tailwindcss/typography 의 `.prose :where(h2 + *)` 꼴(공백 있는 원본·없는 압축 산출 모두).
 * .prose 규칙으로 좁히는 까닭(자체 리뷰): 「body 의 직계 자식은 .prose 의 자손일 수 없다」는 뜻 보존 논리는 .prose 규칙에서만
 * 성립한다 — 다른 CSS 의 `:where(#root + *)` 같은 규칙을 바꾸면 운영 빌드에서만 조용히 안 맞게 된다.
 * 캡처 1: `.prose… :where(` 부터 `+` 까지, 캡처 2: `+` 뒤 공백(있으면 결과도 공백 꼴을 유지한다).
 */
const SIBLING_UNIVERSAL = /(\.prose(?:-[\w-]+)? :where\([^()]*?\+)(\s*)\*\)/g

/**
 * typography 형제 규칙의 대상(`*`)을 `:not(body > *)` 로 좁힌다 (WD-1561).
 *
 * 왜: Radix 는 오버레이를 열 때 body 의 첫 자식으로 포커스 가드 span 을 끼운다. `h2 + *` 처럼 대상이 `*` 인
 * 형제 규칙이 있으면 Blink 가 그 삽입 때문에 body 의 다음 자식(#root) 서브트리 전체의 스타일을 무효화해
 * 문서 전체 스타일 재계산이 일어난다(측정으로 확인).
 * 뜻이 같은 까닭: body 의 직계 자식은 .prose 의 자손일 수 없으므로 `:not(body > *)` 를 더해도 매칭 집합이
 * 달라지지 않는다. 이미 바꾼 CSS 는 `+ *)` 꼴이 없어 다시 넣어도 그대로다(멱등).
 */
export function rewriteProseSiblingSelectors(css: string): string {
  // 원본의 + 뒤 공백 꼴(공백 있음/압축)을 결과의 결합자 공백에도 그대로 쓴다
  return css.replace(
    SIBLING_UNIVERSAL,
    (_m, head: string, space: string) => `${head}${space}:not(body${space}>${space}*))`,
  )
}

/**
 * 빌드 산출 CSS asset 에 rewriteProseSiblingSelectors 를 적용하는 Vite 플러그인 (WD-1561).
 * 소스(Tailwind 입력)가 아니라 산출물을 고치는 이유: 규칙이 typography 플러그인 내부에서 생성되기 때문이다.
 * 참고: generateBundle 은 파일 이름 해시를 정한 뒤라 이름이 바뀐 바이트를 반영하지 않는다. 바꾸기는 입력이 같으면 늘 같은
 * 결과(결정적)이고, 이 플러그인을 처음 넣은 변경은 index.css 도 바꿔 해시가 달라지므로 낡은 캐시 파일이 남지 않는다.
 */
export function proseSiblingSelectorsPlugin(): Plugin {
  return {
    name: 'firehub:prose-sibling-selectors',
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type !== 'asset' || !fileName.endsWith('.css')) continue
        const source = typeof item.source === 'string' ? item.source : new TextDecoder().decode(item.source)
        item.source = rewriteProseSiblingSelectors(source)
      }
    },
  }
}

import type { Plugin } from 'vite'

/**
 * `.prose`(`.prose-sm` 등 크기 변형 포함) 바로 뒤 `:where(...)` 안에서 인접 형제 결합자(+) 뒤의 보편 선택자 `*` 로 끝나는
 * 선택자 — @tailwindcss/typography 의 `.prose :where(h2 + *)` 꼴(공백 있는 원본·없는 압축 산출 모두).
 * .prose 규칙으로 좁히는 까닭(자체 리뷰): 「typography 가 margin-top 을 주는 대상이 목록의 블록 태그뿐」이라는 뜻 보존 논리는
 * .prose 안에서만 성립한다 — 다른 CSS 의 `:where(#root + *)` 같은 규칙을 바꾸면 운영 빌드에서만 조용히 안 맞게 된다.
 * 캡처 1: `.prose… :where(` 부터 `+` 까지, 캡처 2: `+` 뒤 공백(있으면 결과도 공백 꼴을 유지한다).
 */
const SIBLING_UNIVERSAL = /(\.prose(?:-[\w-]+)? :where\([^()]*?\+)(\s*)\*\)/g

/**
 * typography 형제 규칙의 대상으로 바꿀 블록 태그 목록 (WD-1594). 순서·값을 시험이 고정한다.
 * div 를 뺀 까닭: typography 가 margin-top 을 주는 대상이 아니고, 앱 레이아웃에 흔한 div 를 넣으면
 * 형제 삽입 때 무효화 범위가 다시 넓어진다.
 */
export const PROSE_SIBLING_TARGETS =
  'p,blockquote,h1,h2,h3,h4,h5,h6,img,picture,video,figure,ol,ul,dl,hr,table,pre,details'

/**
 * typography 형제 규칙의 대상(`*`)을 블록 태그 목록 `:where(<TAGS>)` 로 좁힌다 (WD-1561 → WD-1594).
 *
 * 왜: Radix 는 오버레이를 열 때 body 의 첫 자식으로 포커스 가드 span 을 끼운다. `h2 + *` 처럼 대상이 `*` 인
 * 형제 규칙이 있으면 Blink 가 그 삽입 때문에 body 의 다음 자식(#root) 서브트리 전체의 스타일을 무효화해
 * 문서 전체 스타일 재계산이 일어난다. WD-1561 의 `:not(body > *)` 로는 막지 못했다는 것을 WD-1594 측정으로
 * 확인했다(원본 360 / :not 360 / 태그 목록 16).
 * 뜻이 같은 까닭: 목록 밖 요소는 typography 가 margin-top 을 주지 않아, 이 규칙의 0 재설정이 원래도 효과가 없다.
 * 단, 원래 규칙은 같은 레이어 뒤쪽이라 목록 밖 요소의 유틸리티 여백(예: MessageBubble 표 감싸개 div.my-2)도 0 으로 눌렀다.
 * 지금은 prose-headings:my-2 와 여백이 겹쳐 화면은 같지만, h2 바로 뒤에 여백 있는 div 를 새로 두면 간격이 생길 수 있다.
 * 바꾼 CSS 는 `+ *)` 꼴이 없어 다시 넣어도 그대로다(멱등).
 */
export function rewriteProseSiblingSelectors(css: string): string {
  // 원본의 + 뒤 공백 꼴(공백 있음/압축)을 결과에도 그대로 쓴다
  return css.replace(
    SIBLING_UNIVERSAL,
    (_m, head: string, space: string) => `${head}${space}:where(${PROSE_SIBLING_TARGETS}))`,
  )
}

/**
 * 빌드 산출 CSS asset 에 rewriteProseSiblingSelectors 를 적용하는 Vite 플러그인 (WD-1561).
 * 소스(Tailwind 입력)가 아니라 산출물을 고치는 이유: 규칙이 typography 플러그인 내부에서 생성되기 때문이다.
 * 해시: 파일 이름 해시는 vite:css-post 가 CSS 내용으로 정한다. generateBundle 은 그 뒤라 바뀐 바이트가 이름에 안 들어가
 * (nginx 가 /assets 를 immutable 캐시하면 같은 이름의 낡은 파일이 남는다) transform 훅(보통 순서: vite:css 뒤·vite:css-post 앞)에서
 * 먼저 바꿔 해시에 반영한다. generateBundle 은 고치지 않고 검사만 한다 — 바뀌지 않은 규칙이 남았으면(순서가 어긋남) 빌드를 멈춘다.
 */
export function proseSiblingSelectorsPlugin(): Plugin {
  return {
    name: 'firehub:prose-sibling-selectors',
    apply: 'build',
    // 해시 전에 적용: .css(쿼리 제외) 모듈의 코드를 바꾼다
    transform(code, id) {
      if (!id.split('?')[0].endsWith('.css')) return null
      const out = rewriteProseSiblingSelectors(code)
      // map 을 주지 않는다 — map: null 은 「위치가 그대로」라는 뜻이라 줄 안을 바꾼 이 변환에는 틀린 소스맵이 된다
      return out === code ? null : { code: out }
    },
    // 해시 전(transform)에 못 바뀐 CSS 가 남았으면 빌드를 멈춘다 — 여기서 고치면 이름 해시에 안 들어가 낡은 캐시가 남는다
    generateBundle(_options, bundle) {
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type !== 'asset' || !fileName.endsWith('.css')) continue
        const source = typeof item.source === 'string' ? item.source : new TextDecoder().decode(item.source)
        if (rewriteProseSiblingSelectors(source) !== source) {
          this.error(`${fileName}: prose 형제 규칙이 해시 전(transform)에 바뀌지 않았습니다 — 플러그인 순서를 확인하세요`)
        }
      }
    },

  }
}

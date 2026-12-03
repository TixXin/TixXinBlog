<!--
  @file Markdown.vue
  @description 管理后台编辑和前台文章共用的安全 Markdown 预览；正文标题由渲染工具降一级输出。
               含代码块时先按需加载精简高亮器（服务端渲染与客户端水合都等待加载，保证 HTML 一致），
               复制按钮、标题锚点、Callout 图标与 Mermaid 图表交互块在客户端挂载到对应静态占位节点，
               正文图片点击打开文章灯箱
-->
<template>
  <!-- eslint-disable-next-line vue/no-v-html -- renderArticleMarkdown 不解析内联 HTML，输出已通过 DOMPurify 净化 -->
  <article ref="rootRef" v-bind="$attrs" class="article-markdown" @click="openImage" v-html="html" />
  <CommonMarkdownImages :root="rootRef" :html="html" />
  <Teleport v-for="block in codeBlocks" :key="block.key" :to="block.target">
    <ArticleCodeCopyButton :code="block.code" />
  </Teleport>
  <Teleport v-for="heading in headings" :key="heading.key" :to="heading.target">
    <ArticleHeadingAnchorButton :heading-id="heading.id" :heading-text="heading.text" />
  </Teleport>
  <Teleport v-for="callout in callouts" :key="callout.key" :to="callout.target">
    <Icon :name="callout.icon" size="16" aria-hidden="true" />
  </Teleport>
  <ArticleMermaidBlock
    v-for="diagram in mermaidBlocks"
    :key="diagram.key"
    :code="diagram.code"
    :title="diagram.title"
    :actions-target="diagram.actionsTarget"
    :stage-target="diagram.stageTarget"
    :source-el="diagram.sourceEl"
  />
  <LazyArticleImageLightbox
    v-if="lightboxIndex !== null"
    v-model:index="lightboxIndex"
    :images="lightboxImages"
    @close="lightboxIndex = null"
  />
</template>

<script setup lang="ts">
import { renderArticleMarkdown } from '~/utils/articleMarkdown'
import { collectCodeLanguages, loadCodeHighlighter, type CodeHighlighter } from '~/utils/highlightCode'
import type { ArticleLightboxImage } from '~/components/article/ImageLightbox.vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ content: string; title?: string }>()
const siteUrl = useSiteUrl()

const CALLOUT_ICONS: Record<string, string> = {
  note: 'lucide:info',
  tip: 'lucide:lightbulb',
  important: 'lucide:sparkles',
  warning: 'lucide:triangle-alert',
  caution: 'lucide:shield-alert',
}

const highlighter = shallowRef<CodeHighlighter | null>(null)
const languages = computed(() => collectCodeLanguages(props.content))
let loading = 0
async function ensureHighlighter(names: string[]) {
  const ticket = ++loading
  try {
    const loaded = await loadCodeHighlighter(names)
    if (ticket === loading) highlighter.value = { highlight: (code, language) => loaded.highlight(code, language) }
  } catch {
    // 高亮器加载失败时保持纯文本代码块
  }
}
const nuxtApp = useNuxtApp()
if (languages.value.length && (import.meta.server || nuxtApp.isHydrating)) await ensureHighlighter(languages.value)
else if (import.meta.client && languages.value.length) void ensureHighlighter(languages.value)
watch(languages, (names, previous) => {
  if (import.meta.client && names.length && names.join() !== previous?.join()) void ensureHighlighter(names)
})

const { t, locale } = useI18n()
const html = computed(() => {
  void locale.value
  return renderArticleMarkdown(props.content, props.title, { highlighter: highlighter.value, siteUrl, t })
})

interface MermaidTarget {
  key: string
  code: string
  title: string
  actionsTarget: HTMLElement
  stageTarget: HTMLElement
  sourceEl: HTMLElement | null
}

const rootRef = ref<HTMLElement | null>(null)
const codeBlocks = shallowRef<{ key: string; target: HTMLElement; code: string }[]>([])
const headings = shallowRef<{ key: string; target: HTMLElement; id: string; text: string }[]>([])
const callouts = shallowRef<{ key: string; target: HTMLElement; icon: string }[]>([])
const mermaidBlocks = shallowRef<MermaidTarget[]>([])
let generation = 0

function collectClientTargets() {
  const root = rootRef.value
  if (!root) return
  generation++
  codeBlocks.value = [...root.querySelectorAll<HTMLElement>('.article-code')].flatMap((block, index) => {
    const target = block.querySelector<HTMLElement>('.article-code__actions')
    const code = block.querySelector('pre code')?.textContent ?? ''
    return target ? [{ key: `${generation}-code-${index}`, target, code }] : []
  })
  headings.value = [...root.querySelectorAll<HTMLElement>('h2[id], h3[id], h4[id], h5[id], h6[id]')].flatMap(
    (heading, index) => {
      const target = heading.querySelector<HTMLElement>('.article-heading__anchor')
      const label = heading.querySelector<HTMLElement>(`#${heading.id}-text`)
      const text = (label ?? heading).textContent?.replace(/\s+/g, ' ').trim() ?? ''
      return target ? [{ key: `${generation}-heading-${index}`, target, id: heading.id, text }] : []
    },
  )
  callouts.value = [...root.querySelectorAll<HTMLElement>('.article-callout__icon[data-callout-icon]')].map(
    (target, index) => ({
      key: `${generation}-callout-${index}`,
      target,
      icon: CALLOUT_ICONS[target.dataset.calloutIcon ?? 'note'] ?? 'lucide:info',
    }),
  )
  mermaidBlocks.value = [...root.querySelectorAll<HTMLElement>('.article-mermaid')].flatMap((block, index) => {
    const actionsTarget = block.querySelector<HTMLElement>('.article-mermaid__actions')
    const stageTarget = block.querySelector<HTMLElement>('.article-mermaid__stage')
    const sourceEl = block.querySelector<HTMLElement>('.article-mermaid__source')
    const code = sourceEl?.querySelector('code')?.textContent ?? ''
    const title = block.querySelector<HTMLElement>('.article-mermaid__label')?.textContent?.trim() ?? ''
    return actionsTarget && stageTarget && code
      ? [{ key: `${generation}-mermaid-${index}`, code, title, actionsTarget, stageTarget, sourceEl }]
      : []
  })
}
onMounted(collectClientTargets)
watch(html, collectClientTargets, { flush: 'post' })

const lightboxImages = shallowRef<ArticleLightboxImage[]>([])
const lightboxIndex = ref<number | null>(null)
function openImage(event: MouseEvent) {
  const trigger = event.target instanceof Element ? event.target.closest('[data-article-image]') : null
  const root = rootRef.value
  if (!trigger || !root) return
  const triggers = [...root.querySelectorAll('[data-article-image]')]
  lightboxImages.value = triggers.map((element) => {
    const image = element.closest('.markdown-image')?.querySelector('img') ?? element.querySelector('img')
    return { src: image?.src ?? '', alt: image?.alt ?? '' }
  })
  lightboxIndex.value = Math.max(0, triggers.indexOf(trigger))
}
watch(html, () => {
  lightboxIndex.value = null
})
</script>

<style lang="scss">
@use '~/assets/styles/article-markdown';
</style>

/**
 * @file articleMarkdown.ts
 * @description 文章 Markdown 安全渲染，目录 ID 与后端解析顺序一致；正文开头与标题相同的一级标题不再重复展示；
 *              页面已有文章标题 h1，正文标题整体降一级输出（# → h2 … h6 封顶），目录层级仍按 Markdown 原级别；
 *              支持 GitHub Alerts（> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]）、任务列表、响应式表格容器、
 *              带可选标题的 Shiki 代码块与 Mermaid 图表占位结构；标题末尾预留锚点挂载位，正文图片懒加载并可放大
 */
import type {} from '../types/markdown-it-task-lists'
import MarkdownIt, { type Env, type Token } from 'markdown-it'
import taskLists from 'markdown-it-task-lists'
import DOMPurify from 'isomorphic-dompurify'
import type { TocItem } from '~/features/post/types'
import { codeLanguageLabel, resolveCodeLanguage, type CodeHighlighter } from '~/utils/highlightCode'
import { managedImageSrcset } from '~/utils/managedImage'
import { markdownAlerts } from '~/utils/markdownAlerts'
import { markdownLabel } from '~/utils/markdownLabels'
import { markdownLinks, type MarkdownLinkEnvironment, type MarkdownLinkOptions } from '~/utils/markdownLinks'

interface RenderEnvironment extends MarkdownLinkEnvironment {
  headingIndex: number
  title?: string
  highlighter?: CodeHighlighter | null
}
export interface ArticleMarkdownOptions extends MarkdownLinkOptions {
  /** 已加载所需语言的高亮器；缺省时代码块按纯文本输出 */
  highlighter?: CodeHighlighter | null
}
const parser = new MarkdownIt({ html: false, linkify: true })
  .use(markdownLinks)
  .use(taskLists, { enabled: false, label: true })
  .use(markdownAlerts)
// linkify-it 6 默认关闭无协议链接识别；保留 www.example.com、example.com 等裸域名自动链接，避免已发布内容丢失链接
parser.linkify.set({ fuzzyLink: true })
const escapeHtml = parser.utils.escapeHtml
const normalize = (value: string) => value.replace(/\s+/g, ' ').trim()

function renderEnvironment(environment: Env | undefined): RenderEnvironment {
  return environment as RenderEnvironment
}

/** 正文第一个块是与文章标题相同的一级标题时视为重复标题，页面已在头部展示 */
function isDuplicateTitle(tokens: Token[], index: number, title?: string) {
  if (!title || index !== 0 || tokens[index]?.tag !== 'h1') return false
  return normalize(tokens[index + 1]?.content ?? '') === normalize(title)
}

/** Markdown 标题级别加一，h6 封顶 */
function demotedHeadingTag(tag: string) {
  const level = Number(tag.slice(1)) || 1
  return `h${Math.min(level + 1, 6)}`
}

/** 解析围栏语言及可选文件名/标题（如 ```ts [config.ts] 或 ```bash title="终端"） */
function parseFenceMeta(info: string): { language: string; title: string } {
  const trimmed = info.trim()
  if (!trimmed) return { language: '', title: '' }
  const [language = '', ...restParts] = trimmed.split(/\s+/)
  const rest = restParts.join(' ')
  const bracket = /^\[([^\]]+)\]/.exec(rest)
  if (bracket) return { language, title: bracket[1]!.trim() }
  const attr = /(?:^|\s)title=(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(rest)
  return { language, title: (attr?.[1] ?? attr?.[2] ?? attr?.[3] ?? '').trim() }
}

parser.renderer.rules.heading_open = (...args) => {
  const [tokens, index, options, env, renderer] = args
  const environment = renderEnvironment(env)
  const id = `heading-${++environment.headingIndex}`
  tokens[index]?.attrSet('id', id)
  if (isDuplicateTitle(tokens, index, environment.title)) {
    tokens[index + 1]!.children = []
    tokens[index + 2]!.hidden = true
    return ''
  }
  const tag = demotedHeadingTag(tokens[index]!.tag)
  tokens[index]!.tag = tag
  if (tokens[index + 2]?.type === 'heading_close') tokens[index + 2]!.tag = tag
  tokens[index]!.attrSet('aria-labelledby', `${id}-text`)
  return `${renderer.renderToken(tokens, index, options)}<span id="${id}-text">`
}
parser.renderer.rules.heading_close = (...args) => {
  const [tokens, index, options, , renderer] = args
  return tokens[index]?.hidden
    ? ''
    : `</span><span class="article-heading__anchor"></span>${renderer.renderToken(tokens, index, options)}`
}

/** 表格外层增加可横向滚动的卡片容器，既保留短表 100% 宽度，也避免宽表撑破移动端布局 */
const defaultTableOpen = parser.renderer.rules.table_open
const defaultTableClose = parser.renderer.rules.table_close
parser.renderer.rules.table_open = (...args) => {
  const [tokens, index, options, env, renderer] = args
  return `<div class="article-table-wrap">${defaultTableOpen ? defaultTableOpen(tokens, index, options, env, renderer) : renderer.renderToken(tokens, index, options)}`
}
parser.renderer.rules.table_close = (...args) => {
  const [tokens, index, options, env, renderer] = args
  return `${defaultTableClose ? defaultTableClose(tokens, index, options, env, renderer) : renderer.renderToken(tokens, index, options)}</div>\n`
}

/**
 * 代码块与 Mermaid 图表块：
 * - mermaid 输出图表挂载位 + 源码回退，客户端懒加载渲染主题自适应 SVG；
 * - 普通代码块输出语言标签、可选标题与复制按钮挂载位，未知语言回退纯文本 pre。
 */
parser.renderer.rules.fence = (tokens, index, _options, env) => {
  const environment = renderEnvironment(env)
  const token = tokens[index]!
  const { language, title } = parseFenceMeta(token.info)
  const code = token.content.replace(/\r?\n$/, '')
  const t = environment.markdownLinks?.t

  if (language.toLowerCase() === 'mermaid') {
    const label = title || markdownLabel(t, 'article.markdown.mermaid.label')
    return (
      `<div class="article-mermaid" data-mermaid>` +
      `<div class="article-mermaid__header">` +
      `<span class="article-mermaid__label">${escapeHtml(label)}</span>` +
      `<span class="article-mermaid__actions"></span>` +
      `</div>` +
      `<div class="article-mermaid__stage"></div>` +
      `<pre class="article-mermaid__source" tabindex="0"><code>${escapeHtml(code)}</code></pre>` +
      `</div>\n`
    )
  }

  const resolved = resolveCodeLanguage(language)
  const highlighted = resolved ? environment.highlighter?.highlight(code, resolved) : null
  const body = highlighted ?? `<pre class="article-code__plain" tabindex="0"><code>${escapeHtml(code)}</code></pre>`
  const label = codeLanguageLabel(language, t) || markdownLabel(t, 'article.markdown.code')
  const titleHtml = title ? `<span class="article-code__title">${escapeHtml(title)}</span>` : ''
  return (
    `<div class="article-code" data-language="${escapeHtml(resolved ?? 'text')}">` +
    `<div class="article-code__header">` +
    `<span class="article-code__meta"><span class="article-code__lang">${escapeHtml(label)}</span>${titleHtml}</span>` +
    `<span class="article-code__actions"></span></div>${body}</div>\n`
  )
}

/** 图片位于链接内时不再包裹按钮，避免交互元素嵌套 */
function insideLink(tokens: Token[], index: number) {
  let depth = 0
  for (let cursor = 0; cursor < index; cursor++) {
    if (tokens[cursor]?.type === 'link_open') depth++
    else if (tokens[cursor]?.type === 'link_close') depth--
  }
  return depth > 0
}
const defaultImage = parser.renderer.rules.image!
parser.renderer.rules.image = (...args) => {
  const [tokens, index, options, environment, renderer] = args
  const token = tokens[index]!
  token.attrSet('loading', 'lazy')
  token.attrSet('decoding', 'async')
  const src = token.attrGet('src')
  const srcset = managedImageSrcset(typeof src === 'string' ? src : null)
  if (srcset) {
    token.attrSet('srcset', srcset)
    token.attrSet('sizes', '(max-width: 768px) 100vw, 800px')
  }
  const image = defaultImage(tokens, index, options, environment, renderer)
  if (insideLink(tokens, index)) return image
  const alt = normalize(renderer.renderInlineAsText(token.children ?? [], options, environment))
  const t = renderEnvironment(environment).markdownLinks?.t
  const label = alt
    ? markdownLabel(t, 'article.markdown.viewImageWithAlt', { alt })
    : markdownLabel(t, 'article.markdown.viewImage')
  return `<button type="button" class="article-image" data-article-image aria-label="${escapeHtml(label)}">${image}</button>`
}

/** style 只放行 Shiki 主题变量与表格对齐，其余内联样式一律剥离 */
const allowedStyle =
  /^\s*(?:(?:--shiki-[a-z-]+\s*:\s*[#\w.%-]+|text-align\s*:\s*(?:left|right|center))\s*(?:;\s*|$))+$/i
function filterStyle(_node: unknown, data: { attrName: string; attrValue: string; keepAttr: boolean }) {
  if (data.attrName === 'style' && !allowedStyle.test(data.attrValue)) data.keepAttr = false
}

export function renderArticleMarkdown(raw: string, title?: string, options: ArticleMarkdownOptions = {}): string {
  const html = parser.render(raw, {
    headingIndex: 0,
    title,
    highlighter: options.highlighter,
    markdownLinks: options,
  } satisfies RenderEnvironment)
  DOMPurify.addHook('uponSanitizeAttribute', filterStyle)
  try {
    return DOMPurify.sanitize(html, {
      ADD_ATTR: ['loading', 'decoding', 'target', 'rel', 'disabled', 'checked'],
    })
  } finally {
    DOMPurify.removeHook('uponSanitizeAttribute', filterStyle)
  }
}

/** 目录与正文保持一致：第一项是与标题相同的一级标题时去掉 */
export function articleTocItems(items: TocItem[], title: string): TocItem[] {
  const [first, ...rest] = items
  return first && first.level === 1 && normalize(first.text) === normalize(title) ? rest : items
}

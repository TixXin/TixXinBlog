/**
 * @file markdownAlerts.ts
 * @description markdown-it 插件：识别 GitHub Alerts 语法（> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]），
 *              转为带语义样式与可读标题的 <aside class="article-callout">，支持可选自定义标题并兼容中英文兜底。
 */
import type MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'
import { markdownLabel, type MarkdownTranslate } from '~/utils/markdownLabels'

export const CALLOUT_TYPES = ['note', 'tip', 'important', 'warning', 'caution'] as const
export type CalloutType = (typeof CALLOUT_TYPES)[number]

const ALERT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+([^\r\n]+))?(?:\r?\n|$)/i

interface AlertEnv {
  markdownLinks?: { t?: MarkdownTranslate }
}

function findMatchingClose(tokens: Token[], openIndex: number): number {
  let depth = 0
  for (let i = openIndex; i < tokens.length; i++) {
    if (tokens[i]?.type === 'blockquote_open') depth++
    else if (tokens[i]?.type === 'blockquote_close' && --depth === 0) return i
  }
  return -1
}

function stripAlertPrefix(inline: Token, matchLength: number): boolean {
  inline.content = inline.content.slice(matchLength)
  const children = inline.children ?? []
  let remaining = matchLength
  while (remaining > 0 && children.length > 0) {
    const head = children[0]!
    if (head.type === 'softbreak' || head.type === 'hardbreak') {
      children.shift()
      remaining = Math.max(0, remaining - 1)
      continue
    }
    if (head.content.length <= remaining) {
      remaining -= head.content.length
      children.shift()
    } else {
      head.content = head.content.slice(remaining)
      remaining = 0
    }
  }
  // 去掉标记行紧跟的首个软换行，避免正文开头多出一个空行
  if (children[0]?.type === 'softbreak') children.shift()
  return children.length === 0 && inline.content.trim() === ''
}

function createTitleTokens(
  TokenCtor: new (type: string, tag: string, nesting: Token.Nesting) => Token,
  type: CalloutType,
  title: string,
): Token[] {
  const open = new TokenCtor('callout_title_open', 'p', 1)
  open.attrSet('class', 'article-callout__title')

  const iconOpen = new TokenCtor('callout_icon_open', 'span', 1)
  iconOpen.attrSet('class', 'article-callout__icon')
  iconOpen.attrSet('data-callout-icon', type)
  iconOpen.attrSet('aria-hidden', 'true')
  const iconClose = new TokenCtor('callout_icon_close', 'span', -1)

  const labelOpen = new TokenCtor('callout_label_open', 'span', 1)
  const labelText = new TokenCtor('text', '', 0)
  labelText.content = title
  const labelClose = new TokenCtor('callout_label_close', 'span', -1)
  const close = new TokenCtor('callout_title_close', 'p', -1)

  const bodyOpen = new TokenCtor('callout_body_open', 'div', 1)
  bodyOpen.attrSet('class', 'article-callout__body')

  return [open, iconOpen, iconClose, labelOpen, labelText, labelClose, close, bodyOpen]
}

type TokenCtor = new (type: string, tag: string, nesting: Token.Nesting) => Token

function transformAlertBlock(tokens: Token[], index: number, Ctor: TokenCtor, t?: MarkdownTranslate): number {
  const open = tokens[index]
  if (open?.type !== 'blockquote_open') return 0
  const closeIndex = findMatchingClose(tokens, index)
  const firstParagraph = tokens[index + 1]
  const firstInline = tokens[index + 2]
  if (closeIndex < 0 || firstParagraph?.type !== 'paragraph_open' || firstInline?.type !== 'inline') return 0

  const match = ALERT_RE.exec(firstInline.content)
  if (!match) return 0

  const type = match[1]!.toLowerCase() as CalloutType
  const title = match[2]?.trim() || markdownLabel(t, `article.markdown.alert.${type}`)
  const emptyFirstParagraph = stripAlertPrefix(firstInline, match[0].length)

  open.type = 'callout_open'
  open.tag = 'aside'
  open.attrSet('class', `article-callout article-callout--${type}`)
  open.attrSet('data-callout', type)

  const close = tokens[closeIndex]!
  close.type = 'callout_close'
  close.tag = 'aside'
  tokens.splice(closeIndex, 0, new Ctor('callout_body_close', 'div', -1))

  if (emptyFirstParagraph && tokens[index + 3]?.type === 'paragraph_close') {
    tokens.splice(index + 1, 3)
  }

  const headerTokens = createTitleTokens(Ctor, type, title)
  tokens.splice(index + 1, 0, ...headerTokens)
  return headerTokens.length
}

export function markdownAlerts(md: MarkdownIt) {
  md.core.ruler.after('inline', 'article_callout_alerts', (state) => {
    const t = (state.env as AlertEnv | undefined)?.markdownLinks?.t
    for (let i = 0; i < state.tokens.length; i++) {
      i += transformAlertBlock(state.tokens, i, state.Token, t)
    }
  })
}

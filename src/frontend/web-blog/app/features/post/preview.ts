/** @file preview.ts @description 草稿预览凭据规范化与请求错误脱敏 */
import { currentTranslate, type Translate } from '~/utils/format'

const PREVIEW_ERROR_KEYS = ['article.preview.invalidLink', 'article.preview.unavailable'] as const
type PreviewErrorKey = (typeof PREVIEW_ERROR_KEYS)[number]

/** 缺失、重复或过长的令牌均不作为有效预览凭据。 */
export function postPreviewToken(value: unknown): string {
  return typeof value === 'string' && value.length <= 4096 ? value : ''
}

/** 不把可能含令牌的底层请求地址与错误正文展示或序列化到页面。 */
export function postPreviewError(error: unknown, t: Translate = currentTranslate()) {
  const status = Number(
    (error as { statusCode?: number; status?: number } | null)?.statusCode ??
      (error as { status?: number } | null)?.status,
  )
  const invalid = [400, 401, 403, 404, 410].includes(status)
  const messageKey: PreviewErrorKey = invalid ? 'article.preview.invalidLink' : 'article.preview.unavailable'
  return createError({
    statusCode: invalid ? status : 503,
    message: t(messageKey),
    data: { messageKey },
  })
}

/** 从脱敏预览错误中解析可随界面语言切换的反馈文案，避免透出未翻译键名。 */
export function postPreviewErrorTitle(error: unknown, t: Translate = currentTranslate()): string {
  const dataKey = (error as { data?: { messageKey?: unknown } } | null)?.data?.messageKey
  if (typeof dataKey === 'string' && (PREVIEW_ERROR_KEYS as readonly string[]).includes(dataKey)) return t(dataKey)
  const message = (error as { message?: unknown } | null)?.message
  if (typeof message === 'string' && (PREVIEW_ERROR_KEYS as readonly string[]).includes(message)) return t(message)
  return typeof message === 'string' && message ? message : t('article.preview.invalidLink')
}

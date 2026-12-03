/**
 * @file api.ts
 * @description post 域 HTTP 取数:对接 server-main /api/v1/posts,解包统一响应并归一化字段
 * @author TixXin
 * @since 2026-07-20
 *
 * 公开列表和详情仅在 postUseMockRepo === false 时调用；草稿预览始终访问真实接口。
 * 后端响应契约见 docs/api.md。
 */

import type {
  ArticleDetail,
  CommentItem,
  PostItem,
  PostSummary,
  PostArchivePage,
  PostArchiveQuery,
  PostPage,
  PostNavigation,
  PostNavigationScope,
  PostPreviewDetail,
  RelatedPost,
  TocItem,
} from './types'
import type { CommentDraft, CommentList } from './commentController'
import { postPreviewError, postPreviewToken } from './preview'
import { ensureVisitorId } from '~/utils/visitorId'
import { currentSiteTimeZone, siteDayKey } from '~/features/site/timeZone'
import { currentTranslate, type Translate } from '~/utils/format'

/** 后端统一响应包装，业务错误与 HTTP 状态分别处理。 */
interface ApiEnvelope<T> {
  code: number
  message: string
  data: T
  traceId: string
}

interface ApiPostListData {
  items: PostItem[]
  total: number
  page: number
  pageSize: number
}

/** 详情响应:ArticleDetail 字段 + toc 扩展 */
type ApiArticleDetail = ArticleDetail & { toc: TocItem[] }

function requireBaseUrl(baseUrl: string): string {
  if (!baseUrl) {
    throw new Error('apiBaseUrl 未配置:postUseMockRepo=false 时必须设置 NUXT_PUBLIC_API_BASE_URL')
  }
  return baseUrl.replace(/\/$/, '')
}

function unwrap<T>(envelope: ApiEnvelope<T>): T {
  if (envelope.code !== 0) {
    throw new Error(`API 错误 ${envelope.code}: ${envelope.message}`)
  }
  return envelope.data
}

/** 后端 date 为 ISO 串,列表展示层期望站点时区下的 YYYY-MM-DD(与归档分月一致),统一在边界归一化 */
function postDay<T extends { date: string }>(item: T, zone: string): T {
  return { ...item, date: siteDayKey(item.date, zone) }
}

/** 后端分页与筛选，保留 total 供页码和瀑布流使用。 */
export async function fetchPostPage(
  baseUrl: string,
  query: {
    page?: number
    pageSize?: number
    tag?: string
    folder?: string
    search?: string
    pinnedFirst?: boolean
  } = {},
  signal?: AbortSignal,
): Promise<PostPage> {
  const zone = currentSiteTimeZone()
  const base = requireBaseUrl(baseUrl)
  const envelope = await $fetch<ApiEnvelope<ApiPostListData>>(`${base}/posts`, {
    query: { page: 1, pageSize: 15, ...query },
    signal,
    timeout: 10000,
    retry: 0,
  })
  const data = unwrap(envelope)
  return { ...data, items: data.items.map((item) => postDay(item, zone)) }
}

export async function fetchPostMetadata(baseUrl: string, signal?: AbortSignal): Promise<PostSummary> {
  return unwrap(
    await $fetch<ApiEnvelope<PostSummary>>(`${requireBaseUrl(baseUrl)}/posts/metadata`, {
      query: { includeArchive: false },
      signal,
      timeout: 10000,
      retry: 0,
    }),
  )
}

export async function fetchPostArchive(
  baseUrl: string,
  query: PostArchiveQuery,
  signal?: AbortSignal,
): Promise<PostArchivePage> {
  const zone = currentSiteTimeZone()
  const page = unwrap(
    await $fetch<ApiEnvelope<PostArchivePage>>(`${requireBaseUrl(baseUrl)}/posts/archive`, {
      query,
      signal,
      timeout: 10000,
      retry: 0,
    }),
  )
  return { ...page, items: page.items.map((item) => postDay(item, zone)) }
}

export async function fetchPostNavigation(
  baseUrl: string,
  id: string,
  signal?: AbortSignal,
  scope: PostNavigationScope = 'all',
): Promise<PostNavigation> {
  return unwrap(
    await $fetch<ApiEnvelope<PostNavigation>>(`${requireBaseUrl(baseUrl)}/posts/${encodeURIComponent(id)}/navigation`, {
      query: { scope },
      signal,
      timeout: 10000,
      retry: 0,
    }),
  )
}

export async function fetchRelatedPosts(baseUrl: string, id: string, signal?: AbortSignal): Promise<RelatedPost[]> {
  const zone = currentSiteTimeZone()
  const data = unwrap(
    await $fetch<ApiEnvelope<RelatedPost[]>>(`${requireBaseUrl(baseUrl)}/posts/${encodeURIComponent(id)}/related`, {
      signal,
      timeout: 10000,
      retry: 0,
    }),
  )
  return data.map((post) => postDay(post, zone))
}

export async function fetchPostInteraction(
  baseUrl: string,
  id: string,
): Promise<{ liked: boolean; likes: number; views: number }> {
  return unwrap(
    await $fetch<ApiEnvelope<{ liked: boolean; likes: number; views: number }>>(
      `${requireBaseUrl(baseUrl)}/posts/${encodeURIComponent(id)}/interaction`,
      { headers: commentVisitorHeaders(), timeout: 10000, retry: 0 },
    ),
  )
}

/** 浏览计数结果附带当前访客互动状态；counted 表示本次是否计入（同一访客每小时一次） */
export interface PostViewResult {
  views: number
  likes: number
  liked: boolean
  counted: boolean
}

export async function recordPostView(baseUrl: string, id: string): Promise<PostViewResult> {
  return unwrap(
    await $fetch<ApiEnvelope<PostViewResult>>(`${requireBaseUrl(baseUrl)}/posts/${encodeURIComponent(id)}/view`, {
      method: 'POST',
      headers: commentVisitorHeaders(),
      timeout: 10000,
      retry: 0,
    }),
  )
}

export async function togglePostLike(baseUrl: string, id: string): Promise<{ liked: boolean; likes: number }> {
  return unwrap(
    await $fetch<ApiEnvelope<{ liked: boolean; likes: number }>>(
      `${requireBaseUrl(baseUrl)}/posts/${encodeURIComponent(id)}/like`,
      { method: 'POST', headers: commentVisitorHeaders(), timeout: 10000, retry: 0 },
    ),
  )
}

/** 拉取文章详情(正文块 + TOC) */
export async function fetchArticleDetail(baseUrl: string, id: string, signal?: AbortSignal): Promise<ApiArticleDetail> {
  const zone = currentSiteTimeZone()
  const base = requireBaseUrl(baseUrl)
  const endpoint = /^\d+$/.test(id) ? `/posts/${encodeURIComponent(id)}` : `/posts/by-slug/${encodeURIComponent(id)}`
  const envelope = await $fetch<ApiEnvelope<ApiArticleDetail>>(`${base}${endpoint}`, {
    signal,
    timeout: 10000,
    retry: 0,
  })
  const detail = unwrap(envelope)
  return postDay(detail, zone)
}

/** 预览每次读取最新保存正文，不复用公开缓存或发送访客互动身份。 */
export async function fetchPostPreview(
  baseUrl: string,
  token: string,
  signal?: AbortSignal,
  translate?: Translate,
): Promise<PostPreviewDetail> {
  // 在首个 await 前捕获翻译函数，避免 SSR 异步拒绝后 Nuxt 上下文丢失而透出原始文案键。
  const t = translate ?? currentTranslate()
  if (!postPreviewToken(token)) throw postPreviewError({ statusCode: 400 }, t)
  const zone = currentSiteTimeZone()
  try {
    const detail = unwrap(
      await $fetch<ApiEnvelope<PostPreviewDetail>>(`${requireBaseUrl(baseUrl)}/posts/preview`, {
        query: { token },
        signal,
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        timeout: 10000,
        retry: 0,
      }),
    )
    return postDay(detail, zone)
  } catch (error) {
    throw postPreviewError(error, t)
  }
}

/** 评论 time 为 ISO 串,展示层沿用 mock 的 YYYY-MM-DD 习惯(站点时区),递归归一化 */
function normalizeComment(item: CommentItem, zone: string): CommentItem {
  return {
    ...item,
    time: siteDayKey(item.time, zone),
    replies: item.replies?.map((reply) => normalizeComment(reply, zone)),
  }
}

/** 拉取文章评论树 */
export async function fetchComments(baseUrl: string, id: string, signal?: AbortSignal): Promise<CommentList> {
  const base = requireBaseUrl(baseUrl)
  const zone = currentSiteTimeZone()
  const envelope = await $fetch<ApiEnvelope<{ items: CommentItem[]; total: number }>>(
    `${base}/posts/${encodeURIComponent(id)}/comments`,
    { headers: commentVisitorHeaders(), signal, timeout: 10000, retry: 0 },
  )
  const data = unwrap(envelope)
  return { items: data.items.map((item) => normalizeComment(item, zone)), total: data.total }
}

/** SSR 读取不携带设备身份；客户端重新读取以恢复个人点赞状态。 */
function commentVisitorHeaders(): Record<string, string> {
  const visitorId = ensureVisitorId()
  return visitorId ? { 'X-Visitor-Id': visitorId } : {}
}

export async function createComment(baseUrl: string, id: string, draft: CommentDraft): Promise<CommentItem> {
  const headers = commentVisitorHeaders()
  const zone = currentSiteTimeZone()
  // 提交凭据跨响应丢失与刷新保留；不在存储键中保存评论正文或访客原始身份。
  const businessDraft = { ...draft }
  delete businessDraft.website
  delete businessDraft.formElapsedMs
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify([baseUrl, id, headers, businessDraft])),
  )
  const key = `blog-comment-submit:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`
  let requestId = draft.requestId
  try {
    requestId ??= sessionStorage.getItem(key) ?? crypto.randomUUID()
    sessionStorage.setItem(key, requestId)
  } catch {
    throw new Error('评论提交凭据无法保存，请保留正文并检查浏览器存储。')
  }
  const envelope = await $fetch<ApiEnvelope<CommentItem>>(
    `${requireBaseUrl(baseUrl)}/posts/${encodeURIComponent(id)}/comments`,
    { method: 'POST', body: { ...draft, requestId }, headers, timeout: 10000, retry: 0 },
  )
  const value = normalizeComment(unwrap(envelope), zone)
  try {
    sessionStorage.removeItem(key)
  } catch {
    /* 保留凭据仍可安全查询同一次提交。 */
  }
  return value
}

export async function toggleCommentLike(baseUrl: string, id: number): Promise<{ liked: boolean; likes: number }> {
  const envelope = await $fetch<ApiEnvelope<{ liked: boolean; likes: number }>>(
    `${requireBaseUrl(baseUrl)}/comments/${id}/like`,
    { method: 'POST', headers: commentVisitorHeaders(), timeout: 10000, retry: 0 },
  )
  return unwrap(envelope)
}

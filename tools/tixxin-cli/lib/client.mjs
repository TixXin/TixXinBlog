/**
 * @file client.mjs
 * @description TixXinBlog 极薄 HTTP 客户端：统一携带 PAT、自动获取并刷新 X-Content-Context、透传幂等键并解析标准错误信封。
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'

export class TixXinApiError extends Error {
  constructor({ status, code, message, traceId, path }) {
    super(message)
    this.name = 'TixXinApiError'
    this.status = status
    this.code = code
    this.traceId = traceId
    this.path = path
  }
}

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
}

export class TixXinBlogClient {
  constructor({ url, token, fetchImpl = fetch }) {
    if (!url) throw new Error('缺少站点地址，请设置 TIXXIN_BLOG_URL 或运行 config set')
    if (!token) throw new Error('缺少 API 令牌，请设置 TIXXIN_API_TOKEN 或运行 config set')
    this.baseUrl = url.replace(/\/+$/, '')
    this.token = token
    this.fetchImpl = fetchImpl
    this.contentContext = null
  }

  async refreshContentContext() {
    const response = await this.fetchImpl(`${this.baseUrl}/api/v1/site`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    })
    const context = response.headers.get('x-content-context')
    if (context) this.contentContext = context
    return this.contentContext
  }

  async request(path, { method = 'GET', query, body, headers = {}, isWrite = false, isMultipart = false } = {}) {
    const url = new URL(`${this.baseUrl}/api/v1${path}`)
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value))
      }
    }
    if (isWrite && !this.contentContext) {
      try {
        await this.refreshContentContext()
      } catch {
        // 首次站点探测失败时仍继续请求，由服务端返回具体错误。
      }
    }

    const attempt = async () => {
      const requestHeaders = {
        Accept: 'application/json',
        Authorization: `Bearer ${this.token}`,
        ...(isMultipart ? {} : { 'Content-Type': 'application/json' }),
        ...(isWrite && this.contentContext ? { 'X-Content-Context': this.contentContext } : {}),
        ...headers,
      }
      const response = await this.fetchImpl(url, {
        method,
        headers: requestHeaders,
        ...(body === undefined ? {} : { body: isMultipart ? body : JSON.stringify(body) }),
      })
      const context = response.headers.get('x-content-context')
      if (context) this.contentContext = context
      const text = await response.text()
      let parsed = null
      try {
        parsed = text ? JSON.parse(text) : null
      } catch {
        parsed = null
      }
      return { status: response.status, ok: response.ok, parsed, text }
    }

    let result = await attempt()
    if (isWrite && (result.status === 428 || (result.status === 409 && result.parsed?.code === 49))) {
      await this.refreshContentContext()
      result = await attempt()
    }
    if (!result.ok) {
      throw new TixXinApiError({
        status: result.status,
        code: result.parsed?.code ?? null,
        message: result.parsed?.message || result.text || `HTTP ${result.status}`,
        traceId: result.parsed?.traceId ?? null,
        path,
      })
    }
    return result.parsed?.data ?? result.parsed
  }

  whoami() {
    return this.request('/auth/me')
  }

  listTaxonomy() {
    return this.request('/admin/taxonomy')
  }

  listPosts(query = {}) {
    return this.request('/admin/posts', { query })
  }

  createPost(payload, { idempotencyKey } = {}) {
    const body = {
      title: payload.title,
      summary: payload.summary ?? '',
      contentRaw: payload.contentRaw ?? '',
      folder: payload.folder ?? '随笔日记',
      category: payload.category ?? 'life',
      status: payload.status ?? 'draft',
      tags: payload.tags ?? [],
      ...(payload.slug ? { slug: payload.slug } : {}),
      ...(payload.cover ? { cover: payload.cover } : {}),
      ...(payload.coverAlt ? { coverAlt: payload.coverAlt } : {}),
      ...(payload.pinned !== undefined ? { pinned: Boolean(payload.pinned) } : {}),
      ...(payload.readTimeMinutes !== undefined ? { readTimeMinutes: Number(payload.readTimeMinutes) } : {}),
    }
    return this.request('/admin/posts', {
      method: 'POST',
      isWrite: true,
      body,
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
    })
  }

  createPostPreviewLink(postId) {
    return this.request(`/admin/posts/${postId}/preview-link`, {
      method: 'POST',
      isWrite: true,
    })
  }

  listMoments(query = {}) {
    return this.request('/admin/moments', { query })
  }

  createMoment(payload) {
    const body = {
      requestId: payload.requestId ?? randomUUID(),
      content: payload.content,
      status: payload.status ?? 'draft',
      ...(payload.topics?.length ? { topics: payload.topics } : {}),
      ...(payload.images?.length ? { images: payload.images } : {}),
      ...(payload.location ? { location: payload.location } : {}),
      ...(payload.device ? { device: payload.device } : {}),
      ...(payload.mood ? { mood: payload.mood } : {}),
      ...(payload.linkedArticleId ? { linkedArticleId: Number(payload.linkedArticleId) } : {}),
      ...(payload.isPinned !== undefined ? { isPinned: Boolean(payload.isPinned) } : {}),
    }
    return this.request('/admin/moments', { method: 'POST', isWrite: true, body })
  }

  listFlashes(query = {}) {
    return this.request('/admin/flashes', { query })
  }

  createFlash(payload, { idempotencyKey } = {}) {
    const body = {
      content: payload.content,
      type: payload.type ?? 'memo',
      tags: payload.tags ?? [],
      isDraft: payload.isDraft !== undefined ? Boolean(payload.isDraft) : true,
      ...(payload.images?.length ? { images: payload.images } : {}),
      ...(payload.isPinned !== undefined ? { isPinned: Boolean(payload.isPinned) } : {}),
    }
    return this.request('/admin/flashes', {
      method: 'POST',
      isWrite: true,
      body,
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
    })
  }

  uploadMedia(filePath, { alt = '', uploadId } = {}) {
    const bytes = readFileSync(filePath)
    const ext = extname(filePath).toLowerCase()
    const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream'
    const form = new FormData()
    form.append('file', new Blob([bytes], { type: mime }), basename(filePath))
    form.append('alt', alt)
    if (uploadId) form.append('uploadId', uploadId)
    return this.request('/admin/media', {
      method: 'POST',
      isWrite: true,
      isMultipart: true,
      body: form,
    })
  }
}

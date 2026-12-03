/**
 * @file api-token-policy.ts
 * @description 个人访问令牌（PAT）的路由与最小权限域白名单策略：未显式放行的高危接口一律拒绝，草稿权限硬兜底禁止直发。
 */
import type { ApiTokenScope } from '../../entities/admin-api-token.entity'

export interface ApiTokenRouteInput {
  method: string
  path: string
  body?: unknown
}

export interface ApiTokenDecision {
  allowed: boolean
  reason?: 'route_forbidden' | 'scope_missing' | 'publish_scope_required'
  requiredScopes?: ApiTokenScope[]
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function decide(
  granted: ReadonlySet<string>,
  required: ApiTokenScope[],
  reason: 'scope_missing' | 'publish_scope_required' = 'scope_missing',
): ApiTokenDecision {
  return required.some((scope) => granted.has(scope))
    ? { allowed: true }
    : { allowed: false, reason, requiredScopes: required }
}

function evaluatePostRoute(method: string, route: string, body: Record<string, unknown>, granted: ReadonlySet<string>) {
  if (
    method === 'GET' &&
    (route === '/admin/posts' || route === '/admin/posts/filters' || /^\/admin\/posts\/\d+$/.test(route))
  ) {
    return decide(granted, ['posts:read'])
  }
  if (method === 'POST' && /^\/admin\/posts\/\d+\/preview-link$/.test(route)) {
    return decide(granted, ['posts:write_draft', 'posts:publish'])
  }
  if ((method === 'POST' && route === '/admin/posts') || (method === 'PATCH' && /^\/admin\/posts\/\d+$/.test(route))) {
    const status = body.status === undefined ? 'draft' : String(body.status)
    return status === 'draft'
      ? decide(granted, ['posts:write_draft', 'posts:publish'])
      : decide(granted, ['posts:publish'], 'publish_scope_required')
  }
  return null
}

function evaluateMomentRoute(
  method: string,
  route: string,
  body: Record<string, unknown>,
  granted: ReadonlySet<string>,
) {
  const isDetail = /^\/admin\/moments\/[0-9a-f-]+$/i.test(route)
  const isSubmission = /^\/admin\/moments\/submissions\/[0-9a-f-]+$/i.test(route)
  if (method === 'GET' && (route === '/admin/moments' || isSubmission || isDetail)) {
    return decide(granted, ['moments:read'])
  }
  if ((method === 'POST' && route === '/admin/moments') || (method === 'PATCH' && isDetail)) {
    const status = body.status === undefined ? (method === 'POST' ? 'draft' : undefined) : String(body.status)
    if (status === 'draft' || (status === undefined && method === 'PATCH')) {
      return decide(granted, ['moments:write_draft', 'moments:publish'])
    }
    return decide(granted, ['moments:publish'], 'publish_scope_required')
  }
  return null
}

function evaluateFlashRoute(
  method: string,
  route: string,
  body: Record<string, unknown>,
  granted: ReadonlySet<string>,
) {
  if (route === '/admin/flashes/comments') return { allowed: false, reason: 'route_forbidden' as const }
  const isDetail = /^\/admin\/flashes\/[^/]+$/.test(route)
  if (method === 'GET' && (route === '/admin/flashes' || isDetail)) {
    return decide(granted, ['flashes:read'])
  }
  if (method === 'POST' && route === '/admin/flashes') {
    const isDraftOnly = body.isDraft === true && body.isArchived !== true
    return isDraftOnly
      ? decide(granted, ['flashes:write_draft', 'flashes:publish'])
      : decide(granted, ['flashes:publish'], 'publish_scope_required')
  }
  if (method === 'PATCH' && isDetail) {
    return body.isDraft === false || body.isArchived === true
      ? decide(granted, ['flashes:publish'], 'publish_scope_required')
      : decide(granted, ['flashes:write_draft', 'flashes:publish'])
  }
  return null
}

/**
 * 严格按白名单校验 PAT 能否访问目标路由与写入状态：
 * - 允许 GET /auth/me 供 CLI/MCP 校验身份与权限
 * - 严禁访问账号改密、会话、PAT 自身管理、站点设置、备份恢复、系统维护、审计日志及删除接口
 * - 仅有 *:write_draft 权限时，请求直接发布或归档会被硬拒绝
 */
export function evaluateApiTokenAccess(input: ApiTokenRouteInput, scopes: readonly string[]): ApiTokenDecision {
  const method = input.method.toUpperCase()
  const route = input.path.replace(/^\/api\/v1/, '').replace(/\/+$/, '') || '/'
  const granted = new Set(scopes)
  const body = asRecord(input.body)

  if (method === 'GET' && route === '/auth/me') return { allowed: true }
  if (method === 'GET' && route === '/admin/taxonomy') {
    return decide(granted, ['posts:read', 'posts:write_draft', 'posts:publish'])
  }
  if ((method === 'POST' || method === 'GET') && route === '/admin/media') {
    return decide(granted, ['media:upload'])
  }

  return (
    evaluatePostRoute(method, route, body, granted) ??
    evaluateMomentRoute(method, route, body, granted) ??
    evaluateFlashRoute(method, route, body, granted) ?? { allowed: false, reason: 'route_forbidden' }
  )
}

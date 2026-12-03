/**
 * @file apiTokenTypes.ts
 * @description 管理员个人访问令牌（PAT）前端类型、权限域定义与安全预设
 */
export const API_TOKEN_SCOPES = [
  'posts:read',
  'posts:write_draft',
  'posts:publish',
  'moments:read',
  'moments:write_draft',
  'moments:publish',
  'flashes:read',
  'flashes:write_draft',
  'flashes:publish',
  'media:upload',
] as const

export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number]

/** 推荐默认权限预设：允许读取与写入草稿、上传媒体，服务端硬拦截直接发布 */
export const DRAFT_ONLY_TOKEN_SCOPES: readonly ApiTokenScope[] = [
  'posts:read',
  'posts:write_draft',
  'moments:read',
  'moments:write_draft',
  'flashes:read',
  'flashes:write_draft',
  'media:upload',
]

export type ApiTokenStatus = 'active' | 'expired' | 'revoked'

export interface AdminApiTokenItem {
  id: string
  name: string
  prefix: string
  scopes: ApiTokenScope[]
  status: ApiTokenStatus
  expiresAt: string | null
  lastUsedAt: string | null
  revokedAt: string | null
  createdAt: string
}

export interface CreatedApiTokenResult extends AdminApiTokenItem {
  token: string
}

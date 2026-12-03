/**
 * @file api-token-verifier.ts
 * @description 个人访问令牌（PAT）校验、审计操作者格式化与最后使用时间节流更新
 */
import type { EntityManager } from '@mikro-orm/postgresql'
import { ForbiddenException, HttpStatus, ServiceUnavailableException } from '@nestjs/common'
import { createHash } from 'node:crypto'
import { AdminApiToken, API_TOKEN_PREFIX } from '../../entities/admin-api-token.entity'
import type { ApiTokenScope } from '../../entities/admin-api-token.entity'
import { ErrorCode } from '../constants/error-codes'
import { BusinessException } from '../exceptions/business.exception'
import { msg } from '../i18n'
import { evaluateApiTokenAccess } from './api-token-policy'
import type { ApiTokenRouteInput } from './api-token-policy'

/** 两次更新 lastUsedAt 的最小间隔，避免高频请求写放大 */
const LAST_USED_THROTTLE_MS = 60_000

export interface VerifiedApiToken {
  admin: {
    id: string
    username: string
    sessionVersion: number
  }
  token: {
    id: string
    name: string
    prefix: string
    scopes: ApiTokenScope[]
    expiresAt: string | null
  }
}

export function hashApiToken(plain: string): string {
  return createHash('sha256').update(plain).digest('hex')
}

export function isApiTokenCandidate(token: string): boolean {
  return token.startsWith(API_TOKEN_PREFIX) && token.length >= API_TOKEN_PREFIX.length + 16
}

/** 构造审计日志中的 PAT 操作者展示名，不含明文令牌，截断在 80 字符内 */
export function formatApiTokenAuditActor(username: string, tokenName: string, tokenPrefix: string): string {
  return `${username} (PAT:${tokenName}·${tokenPrefix})`.slice(0, 80)
}

/** 只读查找有效 PAT（供审计守卫提前识别操作者，不修改数据库） */
export async function lookupActiveApiToken(em: EntityManager, plain: string): Promise<VerifiedApiToken | null> {
  if (!isApiTokenCandidate(plain)) return null
  const record = await em.findOne(
    AdminApiToken,
    { tokenHash: hashApiToken(plain), revokedAt: null },
    { populate: ['adminUser'], refresh: true },
  )
  if (!record) return null
  if (record.expiresAt && record.expiresAt <= new Date()) return null
  return {
    admin: {
      id: record.adminUser.id,
      username: record.adminUser.username,
      sessionVersion: record.adminUser.sessionVersion,
    },
    token: {
      id: record.id,
      name: record.name,
      prefix: record.tokenPrefix,
      scopes: [...record.scopes],
      expiresAt: record.expiresAt?.toISOString() ?? null,
    },
  }
}

/** 校验 PAT 有效性、过期状态、路由与 Scope 授权，并按节流窗口更新最后使用时间 */
export async function verifyApiTokenRequest(
  em: EntityManager,
  plain: string,
  route: ApiTokenRouteInput,
): Promise<VerifiedApiToken> {
  if (!isApiTokenCandidate(plain)) {
    throw new BusinessException(ErrorCode.Unauthorized, msg('common.apiTokenInvalid'), HttpStatus.UNAUTHORIZED)
  }
  let record: AdminApiToken | null
  try {
    record = await em.findOne(
      AdminApiToken,
      { tokenHash: hashApiToken(plain), revokedAt: null },
      { populate: ['adminUser'], refresh: true },
    )
  } catch {
    throw new ServiceUnavailableException(msg('common.sessionCheckUnavailable'))
  }
  if (!record) {
    throw new BusinessException(ErrorCode.Unauthorized, msg('common.apiTokenInvalid'), HttpStatus.UNAUTHORIZED)
  }
  const now = new Date()
  if (record.expiresAt && record.expiresAt <= now) {
    throw new BusinessException(ErrorCode.AccessTokenExpired, msg('common.apiTokenExpired'), HttpStatus.UNAUTHORIZED)
  }
  const decision = evaluateApiTokenAccess(route, record.scopes)
  if (!decision.allowed) {
    const key =
      decision.reason === 'publish_scope_required'
        ? 'common.apiTokenPublishDenied'
        : decision.reason === 'scope_missing'
          ? 'common.apiTokenScopeDenied'
          : 'common.apiTokenRouteDenied'
    throw new ForbiddenException(msg(key))
  }
  if (
    typeof em.fork === 'function' &&
    (!record.lastUsedAt || now.getTime() - record.lastUsedAt.getTime() >= LAST_USED_THROTTLE_MS)
  ) {
    try {
      await em.fork().nativeUpdate(AdminApiToken, { id: record.id, revokedAt: null }, { lastUsedAt: now })
    } catch {
      // 最后使用时间属于辅助观测字段，短时写失败不阻断已鉴权业务请求。
    }
  }
  return {
    admin: {
      id: record.adminUser.id,
      username: record.adminUser.username,
      sessionVersion: record.adminUser.sessionVersion,
    },
    token: {
      id: record.id,
      name: record.name,
      prefix: record.tokenPrefix,
      scopes: [...record.scopes],
      expiresAt: record.expiresAt?.toISOString() ?? null,
    },
  }
}

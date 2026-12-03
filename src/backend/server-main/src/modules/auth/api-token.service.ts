/**
 * @file api-token.service.ts
 * @description 管理员个人访问令牌（PAT）的签发、列表与吊销服务；数据库仅存 SHA-256 哈希，明文只在创建响应中返回一次。
 */
import { EntityManager } from '@mikro-orm/postgresql'
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { randomBytes } from 'node:crypto'
import { AdminApiToken, API_TOKEN_PREFIX } from '../../entities/admin-api-token.entity'
import type { ApiTokenScope } from '../../entities/admin-api-token.entity'
import { AdminUser } from '../../entities/admin-user.entity'
import { hashApiToken } from '../../common/guards/api-token-verifier'
import { msg } from '../../common/i18n'
import type { CreateApiTokenDto } from './dto/create-api-token.dto'

const MAX_ACTIVE_TOKENS = 50
const DAY_MS = 24 * 60 * 60 * 1000

export type ApiTokenStatus = 'active' | 'expired' | 'revoked'

export interface ApiTokenSummary {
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

export interface CreatedApiToken extends ApiTokenSummary {
  token: string
}

function tokenStatus(record: AdminApiToken, now: Date): ApiTokenStatus {
  if (record.revokedAt) return 'revoked'
  if (record.expiresAt && record.expiresAt <= now) return 'expired'
  return 'active'
}

function serialize(record: AdminApiToken, now: Date): ApiTokenSummary {
  return {
    id: record.id,
    name: record.name,
    prefix: record.tokenPrefix,
    scopes: [...record.scopes],
    status: tokenStatus(record, now),
    expiresAt: record.expiresAt?.toISOString() ?? null,
    lastUsedAt: record.lastUsedAt?.toISOString() ?? null,
    revokedAt: record.revokedAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
  }
}

@Injectable()
export class ApiTokenService {
  constructor(private readonly em: EntityManager) {}

  async list(adminId: string): Promise<{ items: ApiTokenSummary[] }> {
    const now = new Date()
    const records = await this.em.find(
      AdminApiToken,
      { adminUser: adminId },
      { orderBy: { createdAt: 'desc', id: 'desc' }, limit: 100 },
    )
    return { items: records.map((record) => serialize(record, now)) }
  }

  async create(adminId: string, dto: CreateApiTokenDto): Promise<CreatedApiToken> {
    const now = new Date()
    const activeCount = await this.em.count(AdminApiToken, {
      adminUser: adminId,
      revokedAt: null,
      $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
    })
    if (activeCount >= MAX_ACTIVE_TOKENS) {
      throw new BadRequestException(msg('auth.apiTokenLimitReached'))
    }
    const admin = await this.em.findOne(AdminUser, { id: adminId })
    if (!admin) throw new NotFoundException(msg('auth.accountNotFound'))

    const plain = `${API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
    const expiresAt =
      typeof dto.expiresInDays === 'number' ? new Date(now.getTime() + dto.expiresInDays * DAY_MS) : undefined
    const record = this.em.create(AdminApiToken, {
      adminUser: admin,
      name: dto.name,
      tokenPrefix: plain.slice(0, 12),
      tokenHash: hashApiToken(plain),
      scopes: [...dto.scopes],
      expiresAt,
    })
    await this.em.flush()
    return { ...serialize(record, now), token: plain }
  }

  async revoke(adminId: string, tokenId: string): Promise<{ id: string; revokedAt: string }> {
    const record = await this.em.findOne(AdminApiToken, { id: tokenId, adminUser: adminId })
    if (!record) throw new NotFoundException(msg('auth.apiTokenNotFound'))
    if (!record.revokedAt) {
      record.revokedAt = new Date()
      await this.em.flush()
    }
    return { id: record.id, revokedAt: record.revokedAt.toISOString() }
  }
}

/**
 * @file admin-api-token.entity.ts
 * @description 管理员个人访问令牌（PAT）：只保存 SHA-256 哈希与展示前缀，受细粒度权限域、有效期与吊销状态约束，不进入内容包。
 */
import { Entity, Index, ManyToOne, OptionalProps, PrimaryKey, Property, Unique } from '@mikro-orm/core'
import { randomUUID } from 'node:crypto'
import { AdminUser } from './admin-user.entity'

export const API_TOKEN_PREFIX = 'txb_'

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

@Entity({ tableName: 'admin_api_token' })
export class AdminApiToken {
  [OptionalProps]?: 'id' | 'createdAt'

  @PrimaryKey({ type: 'uuid' })
  id: string = randomUUID()

  @ManyToOne({ entity: () => AdminUser, deleteRule: 'cascade' })
  @Index()
  adminUser!: AdminUser

  @Property({ type: 'text' })
  name!: string

  @Property({ type: 'text' })
  tokenPrefix!: string

  @Property({ type: 'text' })
  @Unique()
  tokenHash!: string

  @Property({ type: 'text[]' })
  scopes: ApiTokenScope[] = []

  @Property({ type: 'datetime', nullable: true })
  @Index()
  expiresAt?: Date

  @Property({ type: 'datetime', nullable: true })
  lastUsedAt?: Date

  @Property({ type: 'datetime', nullable: true })
  revokedAt?: Date

  @Property({ type: 'datetime' })
  createdAt: Date = new Date()
}

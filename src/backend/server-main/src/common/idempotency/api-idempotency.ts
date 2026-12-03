/**
 * @file api-idempotency.ts
 * @description 外部写入请求的 Idempotency-Key 校验、稳定载荷摘要与记录存取，避免重试或定时唤醒重复创建内容。
 */
import type { EntityManager } from '@mikro-orm/postgresql'
import { BadRequestException, ConflictException } from '@nestjs/common'
import { createHash } from 'node:crypto'
import { ApiIdempotencyRecord } from '../../entities/api-idempotency-record.entity'
import { msg } from '../i18n'

const KEY_PATTERN = /^[!-~]{1,128}$/

/** 解析并校验可选 Idempotency-Key 请求头 */
export function parseIdempotencyKey(raw: string | string[] | undefined): string | undefined {
  if (raw === undefined) return undefined
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (!trimmed || !KEY_PATTERN.test(trimmed)) {
    throw new BadRequestException(msg('common.idempotencyKeyInvalid'))
  }
  return trimmed
}

function stableNormalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableNormalize)
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
    return Object.fromEntries(entries.map(([k, v]) => [k, stableNormalize(v)]))
  }
  return value
}

export function hashIdempotencyPayload(payload: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(stableNormalize(payload)))
    .digest('hex')
}

function isUniqueConstraintError(error: unknown): boolean {
  const code = (error as { code?: string; cause?: { code?: string } } | null)?.code
  const causeCode = (error as { cause?: { code?: string } } | null)?.cause?.code
  return code === '23505' || causeCode === '23505'
}

/**
 * 幂等创建包装：
 * - 无键时直接执行 create
 * - 命中同键同摘要时加载原资源返回（原资源已删则返回 409，不复活）
 * - 命中同键不同摘要时返回 409
 */
export async function executeIdempotentCreate<T>(options: {
  em: EntityManager
  scope: 'post:create' | 'flash:create'
  rawKey: string | string[] | undefined
  payload: unknown
  create: () => Promise<{ resourceId: string; result: T }>
  loadExisting: (resourceId: string) => Promise<T | null>
}): Promise<T> {
  const key = parseIdempotencyKey(options.rawKey)
  if (!key) return (await options.create()).result

  const payloadHash = hashIdempotencyPayload(options.payload)
  const checkExisting = async (): Promise<T | null> => {
    const existing = await options.em
      .fork()
      .findOne(ApiIdempotencyRecord, { scope: options.scope, idempotencyKey: key }, { refresh: true })
    if (!existing) return null
    if (existing.payloadHash !== payloadHash) {
      throw new ConflictException(msg('common.idempotencyConflict'))
    }
    const resource = await options.loadExisting(existing.resourceId)
    if (!resource) {
      throw new ConflictException(msg('common.idempotencyDeleted'))
    }
    return resource
  }

  const replayed = await checkExisting()
  if (replayed !== null) return replayed

  const created = await options.create()
  try {
    const writer = options.em.fork()
    writer.create(ApiIdempotencyRecord, {
      scope: options.scope,
      idempotencyKey: key,
      payloadHash,
      resourceId: created.resourceId,
    })
    await writer.flush()
    return created.result
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const concurrent = await checkExisting()
      if (concurrent !== null) return concurrent
    }
    throw error
  }
}

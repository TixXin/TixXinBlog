/**
 * @file api-idempotency.spec.ts
 * @description 外部写入幂等键解析、规范化载荷摘要与冲突判定单元测试
 */
import type { EntityManager } from '@mikro-orm/postgresql'
import { executeIdempotentCreate, hashIdempotencyPayload, parseIdempotencyKey } from './api-idempotency'

describe('Idempotency-Key 外部写入幂等', () => {
  it('校验合法与非法幂等键格式', () => {
    expect(parseIdempotencyKey(undefined)).toBeUndefined()
    expect(parseIdempotencyKey('digest-2026-12-03:post:abc123')).toBe('digest-2026-12-03:post:abc123')
    expect(() => parseIdempotencyKey('   ')).toThrow()
    expect(() => parseIdempotencyKey('has space')).toThrow()
    expect(() => parseIdempotencyKey('a'.repeat(129))).toThrow()
  })

  it('对象键顺序不同但语义相同时产出一致摘要', () => {
    expect(hashIdempotencyPayload({ a: 1, b: { c: 2, d: 3 } })).toBe(
      hashIdempotencyPayload({ b: { d: 3, c: 2 }, a: 1 }),
    )
  })

  it('同键同载荷返回已存在资源，同键不同载荷与已删资源返回 409', async () => {
    const payload = { title: '日报草稿', status: 'draft' }
    const hash = hashIdempotencyPayload(payload)
    const em = {
      fork: () => ({
        findOne: jest.fn().mockResolvedValue({
          scope: 'post:create',
          idempotencyKey: 'k-1',
          payloadHash: hash,
          resourceId: '42',
        }),
      }),
    } as unknown as EntityManager

    const create = jest.fn()
    const replayed = await executeIdempotentCreate({
      em,
      scope: 'post:create',
      rawKey: 'k-1',
      payload,
      create,
      loadExisting: async (id) => ({ id: Number(id), title: '日报草稿' }),
    })
    expect(replayed).toEqual({ id: 42, title: '日报草稿' })
    expect(create).not.toHaveBeenCalled()

    await expect(
      executeIdempotentCreate({
        em,
        scope: 'post:create',
        rawKey: 'k-1',
        payload: { title: '改动后的标题', status: 'draft' },
        create,
        loadExisting: async () => ({ id: 42 }),
      }),
    ).rejects.toMatchObject({ status: 409 })

    await expect(
      executeIdempotentCreate({
        em,
        scope: 'post:create',
        rawKey: 'k-1',
        payload,
        create,
        loadExisting: async () => null,
      }),
    ).rejects.toMatchObject({ status: 409 })
  })
})

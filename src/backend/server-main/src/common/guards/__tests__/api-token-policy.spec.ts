/**
 * @file api-token-policy.spec.ts
 * @description 个人访问令牌（PAT）最小权限白名单、草稿硬兜底、过期/吊销校验与审计脱敏单元测试
 */
import type { EntityManager } from '@mikro-orm/postgresql'
import { randomUUID } from 'node:crypto'
import { evaluateApiTokenAccess } from '../api-token-policy'
import { formatApiTokenAuditActor, hashApiToken, verifyApiTokenRequest } from '../api-token-verifier'
import { API_TOKEN_SCOPES } from '../../../entities/admin-api-token.entity'
import { ErrorCode } from '../../constants/error-codes'

describe('PAT 路由与最小权限白名单策略', () => {
  it('任何有效 PAT 都可读取 /auth/me', () => {
    expect(evaluateApiTokenAccess({ method: 'GET', path: '/api/v1/auth/me' }, ['posts:read'])).toEqual({
      allowed: true,
    })
  })

  it.each([
    ['POST', '/api/v1/auth/password'],
    ['GET', '/api/v1/auth/sessions'],
    ['DELETE', `/api/v1/auth/sessions/${randomUUID()}`],
    ['GET', '/api/v1/admin/auth/tokens'],
    ['POST', '/api/v1/admin/auth/tokens'],
    ['DELETE', `/api/v1/admin/auth/tokens/${randomUUID()}`],
    ['PATCH', '/api/v1/admin/site'],
    ['POST', '/api/v1/admin/backup/export'],
    ['GET', '/api/v1/admin/audit'],
    ['DELETE', '/api/v1/admin/posts/1'],
    ['DELETE', `/api/v1/admin/moments/${randomUUID()}`],
    ['DELETE', `/api/v1/admin/flashes/${randomUUID()}`],
    ['DELETE', `/api/v1/admin/media/${randomUUID()}`],
    ['POST', '/api/v1/admin/posts/batch/execute'],
  ])('高危与删除接口 %s %s 即便拥有全部 Scope 也一律拒绝', (method, path) => {
    expect(evaluateApiTokenAccess({ method, path }, API_TOKEN_SCOPES)).toEqual({
      allowed: false,
      reason: 'route_forbidden',
    })
  })

  it('仅文章草稿权限允许创建草稿、签发预览链接与读取分类，禁止直接发布', () => {
    const scopes = ['posts:write_draft']
    expect(evaluateApiTokenAccess({ method: 'GET', path: '/api/v1/admin/taxonomy' }, scopes).allowed).toBe(true)
    expect(
      evaluateApiTokenAccess({ method: 'POST', path: '/api/v1/admin/posts', body: { title: '草稿' } }, scopes).allowed,
    ).toBe(true)
    expect(
      evaluateApiTokenAccess({ method: 'POST', path: '/api/v1/admin/posts/42/preview-link' }, scopes).allowed,
    ).toBe(true)
    expect(
      evaluateApiTokenAccess(
        { method: 'POST', path: '/api/v1/admin/posts', body: { title: '直发', status: 'published' } },
        scopes,
      ),
    ).toMatchObject({ allowed: false, reason: 'publish_scope_required' })
  })

  it('仅朋友圈草稿权限禁止直接发布动态', () => {
    const scopes = ['moments:write_draft']
    expect(
      evaluateApiTokenAccess({ method: 'POST', path: '/api/v1/admin/moments', body: { content: '草稿' } }, scopes)
        .allowed,
    ).toBe(true)
    expect(
      evaluateApiTokenAccess(
        { method: 'POST', path: '/api/v1/admin/moments', body: { content: '公开', status: 'published' } },
        scopes,
      ),
    ).toMatchObject({ allowed: false, reason: 'publish_scope_required' })
  })

  it('仅闪念草稿权限要求显式 isDraft: true，省略或 false 均拒绝', () => {
    const scopes = ['flashes:write_draft']
    expect(
      evaluateApiTokenAccess(
        { method: 'POST', path: '/api/v1/admin/flashes', body: { content: '草稿', isDraft: true } },
        scopes,
      ).allowed,
    ).toBe(true)
    expect(
      evaluateApiTokenAccess({ method: 'POST', path: '/api/v1/admin/flashes', body: { content: '默认公开' } }, scopes),
    ).toMatchObject({ allowed: false, reason: 'publish_scope_required' })
    expect(
      evaluateApiTokenAccess(
        { method: 'POST', path: '/api/v1/admin/flashes', body: { content: '显式公开', isDraft: false } },
        scopes,
      ),
    ).toMatchObject({ allowed: false, reason: 'publish_scope_required' })
  })
})

describe('PAT 校验与审计脱敏', () => {
  const sampleToken = ['txb', '_', 'unit_test_secret_material_0123456789'].join('')

  it('审计操作者展示名包含令牌名与前缀，但不包含完整明文', () => {
    const label = formatApiTokenAuditActor('blogger', 'mac-digest', sampleToken.slice(0, 12))
    expect(label).toContain('PAT:mac-digest')
    expect(label).toContain(sampleToken.slice(0, 12))
    expect(label).not.toContain(sampleToken)
  })

  it('已过期或无效令牌返回对应 401 业务码', async () => {
    const em = { findOne: jest.fn().mockResolvedValue(null) } as unknown as EntityManager
    await expect(
      verifyApiTokenRequest(em, sampleToken, { method: 'GET', path: '/api/v1/auth/me' }),
    ).rejects.toMatchObject({
      status: 401,
      code: ErrorCode.Unauthorized,
    })

    const expiredEm = {
      findOne: jest.fn().mockResolvedValue({
        id: randomUUID(),
        name: 'expired',
        tokenPrefix: sampleToken.slice(0, 12),
        tokenHash: hashApiToken(sampleToken),
        scopes: ['posts:read'],
        expiresAt: new Date(Date.now() - 10_000),
        adminUser: { id: randomUUID(), username: 'blogger', sessionVersion: 0 },
      }),
    } as unknown as EntityManager
    await expect(
      verifyApiTokenRequest(expiredEm, sampleToken, { method: 'GET', path: '/api/v1/auth/me' }),
    ).rejects.toMatchObject({
      status: 401,
      code: ErrorCode.AccessTokenExpired,
    })
  })

  it('60 秒内重复使用不触发 lastUsedAt 写放大', async () => {
    const nativeUpdate = jest.fn().mockResolvedValue(1)
    const em = {
      findOne: jest.fn().mockResolvedValue({
        id: randomUUID(),
        name: 'active',
        tokenPrefix: sampleToken.slice(0, 12),
        tokenHash: hashApiToken(sampleToken),
        scopes: ['posts:read'],
        lastUsedAt: new Date(),
        adminUser: { id: randomUUID(), username: 'blogger', sessionVersion: 0 },
      }),
      fork: () => ({ nativeUpdate }),
    } as unknown as EntityManager

    const verified = await verifyApiTokenRequest(em, sampleToken, { method: 'GET', path: '/api/v1/admin/posts' })
    expect(verified.token.name).toBe('active')
    expect(nativeUpdate).not.toHaveBeenCalled()
  })
})

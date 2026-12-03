/**
 * @file api-token-integration.mjs
 * @description 隔离库验证管理员 PAT 生命周期、最小权限域、草稿硬兜底、高危路由隔离、幂等键、内容代次保护、审计脱敏与零 schema 漂移。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createBrowserTestApp } from './test-app.mjs'

const fixture = await createBrowserTestApp('http://localhost')

try {
  // 1. 验证迁移回放后与 MikroORM 实体零漂移
  const schemaDiff = (await fixture.testOrm.schema.getUpdateSchemaSQL({ wrap: false })).trim()
  assert.equal(schemaDiff, '', `数据库迁移与实体存在漂移：\n${schemaDiff}`)

  let writes = 0
  async function request(path, { method = 'GET', body, token, headers = {} } = {}) {
    if (method !== 'GET' && ++writes % 5 === 0) await delay(1100)
    const response = await fetch(`${fixture.origin}/api/v1${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return {
      status: response.status,
      headers: response.headers,
      body: await response.json(),
    }
  }

  const login = await request('/auth/login', {
    method: 'POST',
    body: { username: fixture.username, password: fixture.password },
  })
  assert.equal(login.status, 200)
  const adminJwt = login.body.data.accessToken

  // 2. 创建“仅草稿”PAT，明文只在创建响应返回一次
  const draftCreated = await request('/admin/auth/tokens', {
    method: 'POST',
    token: adminJwt,
    body: {
      name: 'mac-digest-draft',
      scopes: ['posts:read', 'posts:write_draft', 'moments:read', 'moments:write_draft', 'flashes:read', 'flashes:write_draft'],
      expiresInDays: 30,
    },
  })
  assert.equal(draftCreated.status, 201)
  const draftToken = draftCreated.body.data.token
  const draftTokenId = draftCreated.body.data.id
  assert.match(draftToken, /^txb_[A-Za-z0-9_-]{32,}$/)
  assert.equal(draftCreated.body.data.prefix, draftToken.slice(0, 12))

  const listed = await request('/admin/auth/tokens', { token: adminJwt })
  assert.equal(listed.status, 200)
  assert.equal(listed.body.data.items.length, 1)
  assert(!JSON.stringify(listed.body).includes(draftToken), '列表接口不得返回明文令牌')
  assert(!JSON.stringify(listed.body).includes('tokenHash'), '列表接口不得返回哈希字段')

  // 3. PAT 访问 /auth/me 与 /admin/taxonomy
  const whoami = await request('/auth/me', { token: draftToken })
  assert.equal(whoami.status, 200)
  assert.equal(whoami.body.data.authType, 'api_token')
  assert.equal(whoami.body.data.token.name, 'mac-digest-draft')
  assert.equal((await request('/admin/taxonomy', { token: draftToken })).status, 200)

  // 4. 草稿权限硬兜底：可写草稿与签发预览链接，禁止直发与高危路由
  const postPayload = {
    title: '自动化草稿验证文章',
    summary: '隔离库集成测试草稿',
    contentRaw: '## 验证正文\n\n仅用于验证 PAT 草稿与幂等。',
    status: 'draft',
    tags: ['自动化'],
  }
  const postIdemKey = `post-${randomUUID()}`
  const createdPost = await request('/admin/posts', {
    method: 'POST',
    token: draftToken,
    headers: { 'Idempotency-Key': postIdemKey },
    body: postPayload,
  })
  assert.equal(createdPost.status, 201)
  const postId = createdPost.body.data.id
  assert.equal(createdPost.body.data.status, 'draft')

  // 4.1 相同 Idempotency-Key 重试返回原文章，不重复创建
  const replayedPost = await request('/admin/posts', {
    method: 'POST',
    token: draftToken,
    headers: { 'Idempotency-Key': postIdemKey },
    body: postPayload,
  })
  assert.equal(replayedPost.status, 201)
  assert.equal(replayedPost.body.data.id, postId)

  // 4.2 相同 Idempotency-Key 不同内容返回 409
  const conflictPost = await request('/admin/posts', {
    method: 'POST',
    token: draftToken,
    headers: { 'Idempotency-Key': postIdemKey },
    body: { ...postPayload, title: '不同的标题' },
  })
  assert.equal(conflictPost.status, 409)

  // 4.3 签发 7 天预览链接
  const previewLink = await request(`/admin/posts/${postId}/preview-link`, {
    method: 'POST',
    token: draftToken,
  })
  assert.equal(previewLink.status, 201)
  assert.ok(previewLink.body.data.token)

  // 4.4 尝试直发文章、直发朋友圈、省略 isDraft 发闪念 -> 一律 403
  assert.equal(
    (
      await request('/admin/posts', {
        method: 'POST',
        token: draftToken,
        body: { ...postPayload, status: 'published' },
      })
    ).status,
    403,
  )
  assert.equal(
    (
      await request('/admin/moments', {
        method: 'POST',
        token: draftToken,
        body: { requestId: randomUUID(), content: '尝试直发朋友圈', status: 'published' },
      })
    ).status,
    403,
  )
  assert.equal(
    (
      await request('/admin/flashes', {
        method: 'POST',
        token: draftToken,
        body: { content: '省略 isDraft 默认公开应被拒绝' },
      })
    ).status,
    403,
  )

  // 4.5 朋友圈草稿与闪念草稿（带 Idempotency-Key）成功
  const createdMoment = await request('/admin/moments', {
    method: 'POST',
    token: draftToken,
    body: { requestId: randomUUID(), content: '一条朋友圈草稿', status: 'draft' },
  })
  assert.equal(createdMoment.status, 201)
  assert.equal(createdMoment.body.data.status, 'draft')

  const flashKey = `flash-${randomUUID()}`
  const createdFlash = await request('/admin/flashes', {
    method: 'POST',
    token: draftToken,
    headers: { 'Idempotency-Key': flashKey },
    body: { content: '一条闪念草稿', type: 'idea', tags: ['自动化'], isDraft: true },
  })
  assert.equal(createdFlash.status, 201)
  assert.equal(createdFlash.body.data.isDraft, true)
  const replayedFlash = await request('/admin/flashes', {
    method: 'POST',
    token: draftToken,
    headers: { 'Idempotency-Key': flashKey },
    body: { content: '一条闪念草稿', type: 'idea', tags: ['自动化'], isDraft: true },
  })
  assert.equal(replayedFlash.status, 201)
  assert.equal(replayedFlash.body.data.id, createdFlash.body.data.id)

  // 5. 高危路由硬隔离：账号改密、会话、PAT 管理、站点设置、审计、删除均 403
  for (const [method, path, body] of [
    ['GET', '/admin/auth/tokens'],
    ['POST', '/admin/auth/tokens', { name: 'escalate', scopes: ['posts:publish'] }],
    ['GET', '/auth/sessions'],
    ['POST', '/auth/password', { currentPassword: fixture.password, newPassword: 'new-password-1234' }],
    ['GET', '/admin/audit'],
    ['DELETE', `/admin/posts/${postId}?revision=1`],
  ]) {
    const res = await request(path, { method, token: draftToken, body })
    assert.equal(res.status, 403, `PAT 访问高危接口 ${method} ${path} 应返回 403`)
  }

  // 6. 审计记录包含 PAT 来源标识且不包含明文令牌
  const audits = await request('/admin/audit', { token: adminJwt })
  assert.equal(audits.status, 200)
  const auditText = JSON.stringify(audits.body)
  assert(auditText.includes('PAT:mac-digest-draft'), '审计记录应标记 PAT 来源')
  assert(!auditText.includes(draftToken), '审计记录绝不能泄露明文令牌')

  // 7. 内容代次强制校验同样约束 PAT 写入
  const em = fixture.testOrm.em.fork()
  await em.execute("update content_context set require_context = true where id = 'default'")
  assert.equal(
    (
      await request('/admin/flashes', {
        method: 'POST',
        token: draftToken,
        body: { content: '缺少上下文', isDraft: true },
      })
    ).status,
    428,
  )
  const site = await request('/site')
  const freshContext = site.headers.get('x-content-context')
  assert.ok(freshContext)
  assert.equal(
    (
      await request('/admin/flashes', {
        method: 'POST',
        token: draftToken,
        headers: { 'X-Content-Context': freshContext },
        body: { content: '携带最新上下文', isDraft: true },
      })
    ).status,
    201,
  )

  // 8. 吊销后立即失效，过期令牌返回 401
  const revoked = await request(`/admin/auth/tokens/${draftTokenId}`, {
    method: 'DELETE',
    token: adminJwt,
    headers: { 'X-Content-Context': freshContext },
  })
  assert.equal(revoked.status, 200)
  assert.equal((await request('/auth/me', { token: draftToken })).status, 401)

  const expiredCreated = await request('/admin/auth/tokens', {
    method: 'POST',
    token: adminJwt,
    headers: { 'X-Content-Context': freshContext },
    body: { name: 'will-expire', scopes: ['posts:read'], expiresInDays: 1 },
  })
  assert.equal(expiredCreated.status, 201)
  await em.execute("update admin_api_token set expires_at = now() - interval '1 minute' where id = ?", [
    expiredCreated.body.data.id,
  ])
  const expiredResp = await request('/auth/me', { token: expiredCreated.body.data.token })
  assert.equal(expiredResp.status, 401)
  assert.equal(expiredResp.body.code, 21)

  process.stdout.write(
    'PAT 集成通过：零 schema 漂移、最小权限、草稿硬兜底、幂等重放/冲突、高危路由拦截、内容代次保护、审计脱敏、吊销与过期\n',
  )
} finally {
  await fixture.close()
}

/**
 * @file cli-mcp-integration.mjs
 * @description 端到端集成验收：针对隔离启动的真实后端验证 PAT 签发 → CLI 写草稿/预览链接/朋友圈/闪念 → MCP tools/call → 仅草稿令牌越权 403 拒绝。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createBrowserTestApp } from '../../../src/backend/server-main/tests/test-app.mjs'
import { TixXinBlogClient } from '../lib/client.mjs'
import { runCli } from '../bin/tixxin-blog.mjs'
import { handleJsonRpcMessage } from '../mcp/server.mjs'

const fixture = await createBrowserTestApp('http://localhost')

try {
  // 1. 管理员登录并签发“仅草稿”PAT
  const loginRes = await fetch(`${fixture.origin}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: fixture.username, password: fixture.password }),
  })
  assert.equal(loginRes.status, 200)
  const adminJwt = (await loginRes.json()).data.accessToken

  const patRes = await fetch(`${fixture.origin}/api/v1/admin/auth/tokens`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
    body: JSON.stringify({
      name: 'cli-mcp-e2e',
      scopes: ['posts:read', 'posts:write_draft', 'moments:read', 'moments:write_draft', 'flashes:read', 'flashes:write_draft'],
      expiresInDays: 7,
    }),
  })
  assert.equal(patRes.status, 201)
  const pat = (await patRes.json()).data.token
  const env = { TIXXIN_BLOG_URL: fixture.origin, TIXXIN_API_TOKEN: pat }

  async function execCliJson(args) {
    let stdout = ''
    const orig = process.stdout.write.bind(process.stdout)
    process.stdout.write = (chunk) => {
      stdout += String(chunk)
      return true
    }
    try {
      const exitCode = await runCli([...args, '--json'], { env })
      assert.equal(exitCode, 0)
    } finally {
      process.stdout.write = orig
    }
    return JSON.parse(stdout)
  }

  // 2. CLI whoami + taxonomy + post create (--preview-link) + 幂等重试
  const who = await execCliJson(['whoami'])
  assert.equal(who.authType, 'api_token')
  const taxonomy = await execCliJson(['taxonomy', 'list'])
  assert.ok(Array.isArray(taxonomy.folders))

  const idem = `cli-e2e-${randomUUID()}`
  const postOut = await execCliJson([
    'post',
    'create',
    '--title',
    'CLI 端到端草稿',
    '--content',
    '## 正文\n\n来自 CLI 集成验收。',
    '--tags',
    'CLI,验收',
    '--idempotency-key',
    idem,
    '--preview-link',
  ])
  assert.equal(postOut.post.status, 'draft')
  assert.match(postOut.preview.url, /\/posts\/preview\?token=/)

  // 预览链接免登录可读取
  const previewApi = await fetch(
    `${fixture.origin}/api/v1/posts/preview?token=${encodeURIComponent(postOut.preview.token)}`,
  )
  assert.equal(previewApi.status, 200)

  // 3. CLI moment create & flash create（默认草稿）
  const momentOut = await execCliJson(['moment', 'create', '--content', 'CLI 朋友圈草稿', '--topics', '测试'])
  assert.equal(momentOut.status, 'draft')

  const flashOut = await execCliJson(['flash', 'create', '--content', 'CLI 闪念草稿', '--type', 'idea', '--tags', 'CLI'])
  assert.equal(flashOut.isDraft, true)

  // 4. MCP tools/call 创建草稿，且尝试越权发布被 403 拒绝（isError: true）
  const client = new TixXinBlogClient({ url: fixture.origin, token: pat })
  const mcpPost = await handleJsonRpcMessage(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'tixxin_create_post_draft',
        arguments: { title: 'MCP 集成草稿', contentRaw: '来自 MCP', issuePreviewLink: true },
      },
    },
    client,
  )
  assert.notEqual(mcpPost.result.isError, true)
  const mcpPostData = JSON.parse(mcpPost.result.content[0].text)
  assert.equal(mcpPostData.post.status, 'draft')
  assert.ok(mcpPostData.preview.url)

  const mcpForbidden = await handleJsonRpcMessage(
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'tixxin_create_moment',
        arguments: { content: '仅草稿令牌尝试公开', status: 'published' },
      },
    },
    client,
  )
  assert.equal(mcpForbidden.result.isError, true)
  assert.equal(JSON.parse(mcpForbidden.result.content[0].text).status, 403)

  process.stdout.write('CLI 与 MCP 端到端集成验收通过：PAT 鉴权、草稿与预览链接、朋友圈/闪念、MCP 调用与 403 越权拦截\n')
} finally {
  await fixture.close()
}

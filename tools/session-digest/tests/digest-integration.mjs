/**
 * @file digest-integration.mjs
 * @description 端到端离线集成验收：合成会话 fixture → session-digest 脱敏与 mock LLM 路由 → 调 TixXinBlog 客户端写入隔离后端 → 校验草稿入库、预览链接与二次幂等去重。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrowserTestApp } from '../../../src/backend/server-main/tests/test-app.mjs'
import { createDefaultDigestConfig } from '../lib/config.mjs'
import { runDigestPipeline } from '../lib/pipeline.mjs'

const fixture = await createBrowserTestApp('http://localhost')
const tempDir = mkdtempSync(join(tmpdir(), 'tixxin-digest-e2e-'))

try {
  // 1. 管理员签发“仅草稿”PAT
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
      name: 'mac-session-digest-e2e',
      scopes: ['posts:read', 'posts:write_draft', 'moments:read', 'moments:write_draft', 'flashes:read', 'flashes:write_draft'],
      expiresInDays: 30,
    }),
  })
  assert.equal(patRes.status, 201)
  const pat = (await patRes.json()).data.token

  // 2. 准备合成会话目录（1 个白名单项目、1 个含高危密钥片段）
  const allowedWs = join(tempDir, 'open-blog')
  const claudeDir = join(tempDir, 'claude', 'p1')
  mkdirSync(allowedWs, { recursive: true })
  mkdirSync(claudeDir, { recursive: true })

  writeFileSync(
    join(claudeDir, 'session-1.jsonl'),
    [
      JSON.stringify({
        cwd: allowedWs,
        type: 'user',
        message: {
          content:
            '今天在 /Users/alice/open-blog 中设计了个人访问令牌（PAT）最小权限白名单、幂等键与本地脱敏发布管线，遇到闪念默认公开的边界问题并做了服务端硬兜底。',
        },
      }),
      JSON.stringify({
        cwd: allowedWs,
        type: 'assistant',
        message: {
          content:
            '总结：1. 路由白名单拒绝所有高危与删除接口；2. 仅草稿权限要求文章 status=draft、闪念显式 isDraft=true；3. Idempotency-Key 防止 Mac 休眠唤醒补跑重复发文。',
        },
      }),
    ].join('\n'),
  )
  const leakSecret = ['sk', '-', 'proj-', 'SyntheticSecretMaterial1234567890'].join('')
  writeFileSync(
    join(claudeDir, 'session-leak.jsonl'),
    JSON.stringify({ cwd: allowedWs, type: 'user', message: { content: `千万别泄露 ${leakSecret}` } }),
  )

  const config = createDefaultDigestConfig()
  config.allowedWorkspaces = [allowedWs]
  config.includeGitLog = false
  config.sources = { claude: join(tempDir, 'claude'), codex: '', antigravity: '', cursor: '' }
  config.blog = { url: fixture.origin, token: pat }
  config.llm = { provider: 'mock' }

  // 3. 首次执行：应阻断泄漏片段、创建文章/朋友圈/闪念草稿，且文章带 7 天可用预览链接
  const state1 = { watermarks: {}, dailyCounts: {} }
  const first = await runDigestPipeline({ config, state: state1, dateKey: '2026-12-03' })
  assert.equal(first.decision, 'publish')
  assert.equal(first.blockedIncidents.length, 1)
  assert.equal(first.published.length, 3)

  const postItem = first.published.find((item) => item.kind === 'post')
  const momentItem = first.published.find((item) => item.kind === 'moment')
  const flashItem = first.published.find((item) => item.kind === 'flash')
  assert.equal(postItem.status, 'draft')
  assert.equal(momentItem.status, 'draft')
  assert.equal(flashItem.isDraft, true)
  assert.ok(postItem.previewUrl)

  const previewToken = new URL(postItem.previewUrl).searchParams.get('token')
  const previewResp = await fetch(`${fixture.origin}/api/v1/posts/preview?token=${encodeURIComponent(previewToken)}`)
  assert.equal(previewResp.status, 200)
  const previewBody = await previewResp.json()
  assert(!JSON.stringify(previewBody).includes('/Users/alice/'), '本机用户名路径必须已脱敏')
  assert(!JSON.stringify(previewBody).includes(leakSecret), '被阻断密钥绝不能进入内容')

  // 4. 模拟进程崩溃未保存 state 后重跑：依赖服务端 Idempotency-Key / requestId 返回原记录，不重复创建
  const replayState = { watermarks: {}, dailyCounts: {} }
  const replayed = await runDigestPipeline({ config, state: replayState, dateKey: '2026-12-03' })
  assert.equal(replayed.published.find((i) => i.kind === 'post').id, postItem.id)
  assert.equal(replayed.published.find((i) => i.kind === 'moment').id, momentItem.id)
  assert.equal(replayed.published.find((i) => i.kind === 'flash').id, flashItem.id)

  process.stdout.write(
    'Mac 会话总结器端到端验收通过：白名单采集、高危凭据阻断、路径脱敏、草稿入库、7天预览链接与崩溃重跑幂等去重\n',
  )
} finally {
  rmSync(tempDir, { recursive: true, force: true })
  await fixture.close()
}

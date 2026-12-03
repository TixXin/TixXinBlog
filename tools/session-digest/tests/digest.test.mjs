/**
 * @file digest.test.mjs
 * @description Mac 本机 Agent 会话总结器单元测试：4 类会话采集与降噪、白名单隔离、高危凭据阻断与 PII 脱敏、防流水账路由、每日上限、随机时间调度与 launchd plist。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { collectAndSanitizeSessions } from '../lib/collectors.mjs'
import { createDefaultDigestConfig, initDigestConfig, isWorkspaceAllowed } from '../lib/config.mjs'
import { scanAndRedact } from '../lib/redactor.mjs'
import { buildLaunchdPlist, ensureDailyTarget, runSchedulerTick } from '../lib/scheduler.mjs'
import { summarizeSessions } from '../lib/summarizer.mjs'

test('目录白名单严格前缀校验，空白名单默认拒绝一切路径', () => {
  assert.equal(isWorkspaceAllowed('/tmp/public-blog', []), false)
  assert.equal(isWorkspaceAllowed('/tmp/public-blog', ['/tmp/public-blog']), true)
  assert.equal(isWorkspaceAllowed('/tmp/public-blog/sub', ['/tmp/public-blog']), true)
  assert.equal(isWorkspaceAllowed('/tmp/public-blog-private', ['/tmp/public-blog']), false)
})

test('确定性脱敏引擎：高危凭据直接阻断，PII 与本机路径自动打码', () => {
  // 动态拼接构造测试凭据，避免源码本身命中仓库秘密扫描
  const fakePrivKey = ['-----BEGIN ', 'PRIVATE KEY-----\nMIIEvAIBADANBg\n-----END ', 'PRIVATE KEY-----'].join('')
  const fakeGh = ['ghp', '_', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6'].join('')
  const fakePat = ['txb', '_', 'SecretTokenPayload0123456789abcd'].join('')
  const fakeDb = ['postgres', '://admin:SuperSecretPass@10.0.0.5:5432/prod'].join('')

  assert.equal(scanAndRedact(fakePrivKey).blocked, true)
  assert.equal(scanAndRedact(`token=${fakeGh}`).blocked, true)
  assert.equal(scanAndRedact(`use ${fakePat}`).blocked, true)
  assert.equal(scanAndRedact(`url=${fakeDb}`).blocked, true)

  const pii = scanAndRedact(
    '本机文件在 /Users/alice/projects/demo/index.ts，内网 192.168.1.42，联系 alice@example.com 或 13800138000。',
  )
  assert.equal(pii.blocked, false)
  assert.ok(pii.text.includes('~/projects/demo/index.ts'))
  assert.ok(!pii.text.includes('/Users/alice/'))
  assert.ok(pii.text.includes('[PRIVATE_IP]'))
  assert.ok(pii.text.includes('[EMAIL_REDACTED]'))
  assert.ok(pii.text.includes('[PHONE_REDACTED]'))
})

test('4 类本机 Agent 会话合成采集、白名单隔离、增量游标与高危片段阻断', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tixxin-digest-collect-'))
  try {
    const allowedWs = join(dir, 'ws-open')
    const blockedWs = join(dir, 'ws-secret')
    mkdirSync(allowedWs, { recursive: true })
    mkdirSync(blockedWs, { recursive: true })

    // 1. Claude Code（1 条白名单，1 条非白名单，1 条含高危凭据）
    const claudeDir = join(dir, 'claude', 'proj')
    mkdirSync(claudeDir, { recursive: true })
    writeFileSync(
      join(claudeDir, 'ok.jsonl'),
      [
        JSON.stringify({ cwd: allowedWs, type: 'user', message: { content: '优化 Nuxt 静态构建缓存策略并复盘' } }),
        JSON.stringify({ cwd: allowedWs, type: 'assistant', message: { content: '已拆离中间目录，避免开发和生产产物互踩。' } }),
      ].join('\n'),
    )
    writeFileSync(
      join(claudeDir, 'private.jsonl'),
      JSON.stringify({ cwd: blockedWs, type: 'user', message: { content: '公司内部私有项目需求' } }),
    )
    const leakPat = ['txb', '_', 'LeakedTokenValue9876543210abcdef'].join('')
    writeFileSync(
      join(claudeDir, 'leak.jsonl'),
      JSON.stringify({ cwd: allowedWs, type: 'user', message: { content: `误贴了凭据 ${leakPat}` } }),
    )

    // 2. Codex CLI
    const codexDir = join(dir, 'codex', '2026', '12')
    mkdirSync(codexDir, { recursive: true })
    writeFileSync(
      join(codexDir, 'rollout-1.jsonl'),
      [
        JSON.stringify({ payload: { cwd: allowedWs, role: 'user', content: '排查 PostgreSQL 索引失效问题' } }),
        JSON.stringify({ payload: { role: 'assistant', content: '给 status + published_at 建了复合索引，查询耗时从 180ms 降到 3ms。' } }),
      ].join('\n'),
    )

    // 3. Antigravity（真实 USER_INPUT / PLANNER_RESPONSE + tool_calls 路径推断工作区）
    const agyDir = join(dir, 'agy', 'conv-1', '.system_generated', 'logs')
    mkdirSync(agyDir, { recursive: true })
    writeFileSync(
      join(agyDir, 'transcript.jsonl'),
      [
        JSON.stringify({ type: 'USER_INPUT', content: '设计个人博客 PAT 最小权限与草稿兜底' }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'read_file', args: { Path: join(allowedWs, 'README.md') } }],
        }),
        JSON.stringify({ type: 'PLANNER_RESPONSE', content: '采用白名单路由 + 草稿硬兜底策略，高危路由一律 403。' }),
      ].join('\n'),
    )

    // 4. Cursor
    const cursorDir = join(dir, 'cursor', 'hash-1')
    mkdirSync(cursorDir, { recursive: true })
    writeFileSync(join(cursorDir, 'workspace.json'), JSON.stringify({ folder: `file://${allowedWs}` }))
    writeFileSync(
      join(cursorDir, 'chat-history.json'),
      JSON.stringify([{ role: 'user', content: '核对 launchd 休眠补跑机制' }, { role: 'assistant', content: '每 15 分钟 tick 检查随机时间点最稳。' }]),
    )

    const config = createDefaultDigestConfig()
    config.allowedWorkspaces = [allowedWs]
    config.includeGitLog = false
    config.sources = {
      claude: join(dir, 'claude'),
      codex: join(dir, 'codex'),
      antigravity: join(dir, 'agy'),
      cursor: join(dir, 'cursor'),
    }

    const first = collectAndSanitizeSessions(config, { watermarks: {} })
    const agents = first.sessions.map((s) => s.agent).sort()
    assert.deepEqual(agents, ['antigravity', 'claude', 'codex', 'cursor'])
    assert.equal(first.blockedIncidents.length, 1, '命中敏感凭据的片段必须被阻断')
    assert.ok(first.sessions.every((s) => !s.text.includes('公司内部私有项目')), '非白名单工作区不得被采集')

    // 使用新 watermark 二次采集应无重复增量
    const second = collectAndSanitizeSessions(config, { watermarks: first.nextWatermarks })
    assert.equal(second.sessions.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('价值评估路由、防流水账 skip、长文强制草稿与每日限额', async () => {
  const config = createDefaultDigestConfig()
  config.llm = { provider: 'mock' }
  config.publish.allowDirectPublish = ['flash']
  config.publish.maxFlashesPerDay = 1

  // 无高价值内容时静默跳过
  const skipped = await summarizeSessions({
    sessions: [{ agent: 'claude', project: 'demo', text: '短记录' }],
    dateKey: '2026-12-03',
    config,
  })
  assert.equal(skipped.decision, 'skip')
  assert.equal(skipped.items.length, 0)

  // 有充实内容时分流，且文章始终 draft、闪念按配置直发、达到每日限额被截断
  const richText = '今天完成了 PAT 最小权限架构、CLI 幂等键、MCP 协议封装与本机脱敏流水线。'.repeat(6)
  const routed = await summarizeSessions({
    sessions: [{ agent: 'claude', project: 'TixXinBlog', text: richText }],
    dateKey: '2026-12-03',
    config,
    dailyCounts: { post: 0, moment: 0, flash: 0 },
  })
  assert.equal(routed.decision, 'publish')
  const post = routed.items.find((i) => i.kind === 'post')
  const moment = routed.items.find((i) => i.kind === 'moment')
  const flash = routed.items.find((i) => i.kind === 'flash')
  assert.equal(post.payload.status, 'draft', '文章永远只能是 draft')
  assert.equal(moment.payload.status, 'draft', '未放行朋友圈直发时必须为 draft')
  assert.equal(flash.payload.isDraft, false, '显式放行 flash 直发时允许公开')

  // 若今日闪念已达上限 1，则不再生成闪念
  const capped = await summarizeSessions({
    sessions: [{ agent: 'claude', project: 'TixXinBlog', text: richText }],
    dateKey: '2026-12-03',
    config,
    dailyCounts: { post: 1, moment: 2, flash: 1 },
  })
  assert.equal(capped.decision, 'skip')
  assert.equal(capped.items.length, 0)
})

test('随机时间调度状态机（未到点 / 断网推迟 / 合盖唤醒补跑 / 今日已完）与 launchd plist', async () => {
  const config = createDefaultDigestConfig()
  config.schedule = { windowStart: '19:00', windowEnd: '23:30' }
  const state = {}
  const fixedRandom = () => 21 * 60 + 15 // 21:15

  let runs = 0
  const runDigest = async () => {
    runs += 1
    return { decision: 'publish', published: [] }
  }

  // 1. 18:30 未到 21:15 -> waiting
  const early = await runSchedulerTick({
    now: new Date(2026, 11, 3, 18, 30),
    config,
    state,
    checkNetwork: async () => true,
    runDigest,
    randomFn: fixedRandom,
  })
  assert.equal(early.status, 'waiting')
  assert.equal(early.targetTime, '21:15')
  assert.equal(runs, 0)

  // 2. 21:30 到点但断网 -> offline_deferred
  const offline = await runSchedulerTick({
    now: new Date(2026, 11, 3, 21, 30),
    config,
    state,
    checkNetwork: async () => false,
    runDigest,
    randomFn: fixedRandom,
  })
  assert.equal(offline.status, 'offline_deferred')
  assert.equal(runs, 0)

  // 3. 22:40 唤醒恢复联网 -> executed 并补跑一次
  const woken = await runSchedulerTick({
    now: new Date(2026, 11, 3, 22, 40),
    config,
    state,
    checkNetwork: async () => true,
    runDigest,
    randomFn: fixedRandom,
  })
  assert.equal(woken.status, 'executed')
  assert.equal(runs, 1)

  // 4. 23:00 再次 tick -> already_completed
  const done = await runSchedulerTick({
    now: new Date(2026, 11, 3, 23, 0),
    config,
    state,
    checkNetwork: async () => true,
    runDigest,
    randomFn: fixedRandom,
  })
  assert.equal(done.status, 'already_completed')
  assert.equal(runs, 1)

  // 5. 次日重新生成目标时间
  const nextDay = ensureDailyTarget(state, { now: new Date(2026, 11, 4, 9, 0), windowStart: '19:00', windowEnd: '23:30' })
  assert.equal(nextDay.dateKey, '2026-12-04')
  assert.equal(nextDay.generated, true)
  assert.ok(nextDay.targetMinute >= 19 * 60 && nextDay.targetMinute <= 23 * 60 + 30)

  // 6. launchd plist XML 生成与 init-config
  const dir = mkdtempSync(join(tmpdir(), 'tixxin-digest-plist-'))
  try {
    const cfgPath = join(dir, 'config.json')
    const init = initDigestConfig(cfgPath)
    assert.equal(init.created, true)
    const plist = buildLaunchdPlist({
      nodePath: '/usr/local/bin/node',
      scriptPath: '/opt/tixxin/session-digest.mjs',
      configPath: cfgPath,
      statePath: join(dir, 'state.json'),
      logDir: join(dir, 'logs'),
    })
    assert.ok(plist.includes('<string>com.tixxin.session-digest</string>'))
    assert.ok(plist.includes('<integer>900</integer>'))
    assert.ok(plist.includes('<string>tick</string>'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('agy-cli 本地总结器可解析带尾标输出的 JSON 响应', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tixxin-agy-cli-'))
  try {
    const fakeBin = join(dir, 'fake-agy.mjs')
    writeFileSync(
      fakeBin,
      `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({decision:'publish',reason:'ok',items:[{kind:'flash',type:'idea',content:'通过 agy-cli 自动总结验证。',tags:['agy']}]}) + '\\n✓\\n')\n`,
      { mode: 0o755 },
    )
    const config = createDefaultDigestConfig()
    config.llm = { provider: 'agy-cli', binPath: fakeBin, timeoutSeconds: 15 }
    const res = await summarizeSessions({
      sessions: [{ agent: 'antigravity', project: 'TixXinBlog', text: '测试 agy-cli 集成总结。' }],
      dateKey: '2026-12-03',
      config,
    })
    assert.equal(res.decision, 'publish')
    assert.equal(res.items.length, 1)
    assert.equal(res.items[0].kind, 'flash')
    assert.equal(res.items[0].payload.isDraft, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

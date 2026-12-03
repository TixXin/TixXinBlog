/**
 * @file pipeline.mjs
 * @description 端到端会话总结与发布管线：采集脱敏 → LLM 路由 → 调 TixXinBlog CLI/API 写入草稿 → 预览链接与通知。
 */
import { loadCliConfig } from '../../tixxin-cli/lib/config.mjs'
import { TixXinBlogClient } from '../../tixxin-cli/lib/client.mjs'
import { collectAndSanitizeSessions } from './collectors.mjs'
import { sendDigestNotification } from './notifier.mjs'
import { localDateKey } from './scheduler.mjs'
import { summarizeSessions } from './summarizer.mjs'

function resolveBlogClient(config, { env = process.env, fetchImpl = fetch } = {}) {
  const cliCfg = loadCliConfig({
    url: config.blog?.url || undefined,
    token: config.blog?.token || undefined,
    configPath: config.blog?.cliConfigPath || undefined,
    env,
  })
  return new TixXinBlogClient({ url: cliCfg.url, token: cliCfg.token, fetchImpl })
}

export async function runDigestPipeline({
  config,
  state,
  dateKey = localDateKey(),
  dryRun = false,
  now = new Date(),
  env = process.env,
  fetchImpl = fetch,
  onProgress,
}) {
  const log = typeof onProgress === 'function' ? onProgress : () => {}
  const startedAt = Date.now()
  log('1/3 正在按白名单采集并脱敏近期会话…')
  const collected = collectAndSanitizeSessions(config, state, { now })
  if (collected.skippedReason === 'empty_allowlist') {
    return {
      dateKey,
      dryRun,
      decision: 'skip',
      reason: 'allowedWorkspaces 为空，安全起见不扫描任何本地目录，请先在配置文件中添加允许公开总结的项目白名单路径',
      sessionsScanned: 0,
      blockedIncidents: [],
      published: [],
    }
  }

  const collectSec = ((Date.now() - startedAt) / 1000).toFixed(1)
  log(
    `2/3 采集完成（${collectSec}s，有效会话 ${collected.sessions.length} 段，安全拦截 ${collected.blockedIncidents.length} 段），正在调用 ${config.llm?.provider ?? 'mock'} 总结…`,
  )
  const dayCounts = { ...(state.dailyCounts?.[dateKey] ?? { post: 0, moment: 0, flash: 0 }) }
  const summaryStart = Date.now()
  const summary = await summarizeSessions({
    sessions: collected.sessions,
    dateKey,
    config,
    dailyCounts: dayCounts,
    env,
    fetchImpl,
  })
  const summarySec = ((Date.now() - summaryStart) / 1000).toFixed(1)
  log(`3/3 总结完成（${summarySec}s，决策：${summary.decision}，待写入 ${summary.items.length} 条）…`)

  const published = []
  if (summary.decision === 'publish' && summary.items.length > 0) {
    const client = dryRun ? null : resolveBlogClient(config, { env, fetchImpl })
    for (const item of summary.items) {
      if (dryRun) {
        published.push({ kind: item.kind, dryRun: true, idempotencyKey: item.idempotencyKey, payload: item.payload })
        continue
      }
      if (item.kind === 'post') {
        const post = await client.createPost(item.payload, { idempotencyKey: item.idempotencyKey })
        const preview = await client.createPostPreviewLink(post.id)
        const previewUrl = `${client.baseUrl}/posts/preview?token=${encodeURIComponent(preview.token)}`
        dayCounts.post = (dayCounts.post ?? 0) + 1
        published.push({ kind: 'post', id: post.id, title: post.title, status: post.status, previewUrl })
      } else if (item.kind === 'moment') {
        const moment = await client.createMoment(item.payload)
        dayCounts.moment = (dayCounts.moment ?? 0) + 1
        published.push({ kind: 'moment', id: moment.id, status: moment.status })
      } else if (item.kind === 'flash') {
        const flash = await client.createFlash(item.payload, { idempotencyKey: item.idempotencyKey })
        dayCounts.flash = (dayCounts.flash ?? 0) + 1
        published.push({ kind: 'flash', id: flash.id, isDraft: flash.isDraft })
      }
    }
  }

  if (!dryRun) {
    state.watermarks = collected.nextWatermarks
    state.dailyCounts = { [dateKey]: dayCounts }
  }

  const report = {
    dateKey,
    dryRun,
    decision: summary.decision,
    reason: summary.reason,
    sessionsScanned: collected.sessions.length,
    blockedIncidents: collected.blockedIncidents,
    blockedOutputs: summary.blockedOutputs,
    published,
  }
  report.notification = await sendDigestNotification(config.notify, report, { fetchImpl, dryRun })
  return report
}

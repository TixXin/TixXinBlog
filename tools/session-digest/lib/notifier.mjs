/**
 * @file notifier.mjs
 * @description 可插拔草稿审核通知：支持 Bark / Telegram / 飞书 Webhook / 通用 Webhook / macOS 原生通知；未配置时静默跳过。
 */
import { execFileSync } from 'node:child_process'

function buildSummaryText(report) {
  const lines = [`TixXinBlog 会话总结（${report.dateKey}）`]
  if (report.decision === 'skip') {
    lines.push(`本次跳过：${report.reason || '无高价值沉淀'}`)
  } else {
    for (const item of report.published ?? []) {
      if (item.kind === 'post') {
        lines.push(`文章草稿：#${item.id} ${item.title}`)
        if (item.previewUrl) lines.push(`7 天预览：${item.previewUrl}`)
      } else if (item.kind === 'moment') {
        lines.push(`朋友圈（${item.status}）：${item.id}`)
      } else if (item.kind === 'flash') {
        lines.push(`闪念（${item.isDraft ? '草稿' : '已发布'}）：${item.id}`)
      }
    }
  }
  if ((report.blockedIncidents?.length ?? 0) > 0) {
    lines.push(`安全拦截：${report.blockedIncidents.length} 段会话因命中敏感凭据已阻断`)
  }
  return lines.join('\n')
}

export async function sendDigestNotification(notifyConfig, report, { fetchImpl = fetch, dryRun = false } = {}) {
  const provider = notifyConfig?.provider ?? 'none'
  const text = buildSummaryText(report)
  const title = 'TixXinBlog 会话总结'
  if (dryRun || (provider === 'none' && !notifyConfig?.macosNotification)) {
    return { sent: false, provider, skipped: true }
  }

  try {
    if (provider === 'bark' && notifyConfig.barkUrl) {
      const base = notifyConfig.barkUrl.replace(/\/+$/, '')
      await fetchImpl(`${base}/${encodeURIComponent(title)}/${encodeURIComponent(text)}`, { method: 'GET' })
    } else if (provider === 'feishu' && notifyConfig.feishuWebhookUrl) {
      await fetchImpl(notifyConfig.feishuWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ msg_type: 'text', content: { text } }),
      })
    } else if (provider === 'telegram' && notifyConfig.telegramBotToken && notifyConfig.telegramChatId) {
      await fetchImpl(`https://api.telegram.org/bot${notifyConfig.telegramBotToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: notifyConfig.telegramChatId, text }),
      })
    } else if (provider === 'webhook' && notifyConfig.webhookUrl) {
      await fetchImpl(notifyConfig.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, text, report }),
      })
    }
    if (notifyConfig.macosNotification && process.platform === 'darwin') {
      const escaped = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')
      execFileSync('osascript', ['-e', `display notification "${escaped.slice(0, 220)}" with title "${title}"`], {
        timeout: 3000,
        stdio: 'ignore',
      })
    }
    return { sent: true, provider }
  } catch (error) {
    return { sent: false, provider, error: error instanceof Error ? error.message : String(error) }
  }
}

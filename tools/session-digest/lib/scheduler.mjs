/**
 * @file scheduler.mjs
 * @description 每日随机目标时间调度状态机与 macOS launchd plist 生成：兼容合盖休眠唤醒补跑与断网重试。
 */
import { randomInt } from 'node:crypto'

export const LAUNCHD_LABEL = 'com.tixxin.session-digest'

/** 格式化本机日历日 YYYY-MM-DD（不使用 UTC 截日，避免凌晨跨天错位） */
export function localDateKey(date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function parseClockMinutes(clock, fallbackMinutes) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(clock ?? '').trim())
  if (!match) return fallbackMinutes
  return Number(match[1]) * 60 + Number(match[2])
}

export function formatClockMinutes(totalMinutes) {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.floor(totalMinutes)))
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0')
  const mm = String(clamped % 60).padStart(2, '0')
  return `${hh}:${mm}`
}

/** 确保当日已有随机目标分钟数（同一天内保持不变） */
export function ensureDailyTarget(state, { now = new Date(), windowStart = '19:00', windowEnd = '23:30', randomFn = randomInt } = {}) {
  const dateKey = localDateKey(now)
  if (state.dailySchedule?.date === dateKey && typeof state.dailySchedule.targetMinute === 'number') {
    return { dateKey, targetMinute: state.dailySchedule.targetMinute, generated: false }
  }
  const startMin = parseClockMinutes(windowStart, 19 * 60)
  const endMin = Math.max(startMin, parseClockMinutes(windowEnd, 23 * 60 + 30))
  const targetMinute = endMin === startMin ? startMin : randomFn(startMin, endMin + 1)
  state.dailySchedule = {
    date: dateKey,
    targetMinute,
    targetTime: formatClockMinutes(targetMinute),
  }
  return { dateKey, targetMinute, generated: true }
}

/**
 * 轻量每 15 分钟唤醒执行一次 tick：
 * - 今日已完成 -> already_completed
 * - 未到今日随机目标时间 -> waiting（毫秒级退出）
 * - 已到点或合盖唤醒已过点 -> 检查网络，离线返回 offline_deferred 等下次重试，在线则执行总结并标记完成
 */
export async function runSchedulerTick({
  now = new Date(),
  config,
  state,
  dryRun = false,
  checkNetwork,
  runDigest,
  randomFn = randomInt,
}) {
  const { dateKey, targetMinute } = ensureDailyTarget(state, {
    now,
    windowStart: config.schedule?.windowStart ?? '19:00',
    windowEnd: config.schedule?.windowEnd ?? '23:30',
    randomFn,
  })

  if (state.lastCompletedDate === dateKey) {
    return { status: 'already_completed', dateKey, targetTime: formatClockMinutes(targetMinute) }
  }

  const currentMinute = now.getHours() * 60 + now.getMinutes()
  if (currentMinute < targetMinute) {
    return {
      status: 'waiting',
      dateKey,
      nowTime: formatClockMinutes(currentMinute),
      targetTime: formatClockMinutes(targetMinute),
    }
  }

  if (!dryRun && checkNetwork) {
    const online = await checkNetwork()
    if (!online) {
      return { status: 'offline_deferred', dateKey, targetTime: formatClockMinutes(targetMinute) }
    }
  }

  const digestResult = await runDigest({ dateKey, dryRun })
  if (!dryRun) {
    state.lastCompletedDate = dateKey
  }
  return {
    status: 'executed',
    dateKey,
    targetTime: formatClockMinutes(targetMinute),
    digest: digestResult,
  }
}

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 生成标准 macOS LaunchAgent plist XML（使用绝对路径、每 15 分钟唤醒一次、带独立日志路径） */
export function buildLaunchdPlist({
  label = LAUNCHD_LABEL,
  nodePath,
  scriptPath,
  configPath,
  statePath,
  logDir,
  intervalSeconds = 900,
}) {
  const args = [nodePath, scriptPath, 'scheduler', 'tick', '--config', configPath, '--state', statePath]
  const outLog = `${logDir.replace(/\/+$/, '')}/${label}.out.log`
  const errLog = `${logDir.replace(/\/+$/, '')}/${label}.err.log`
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${xmlEscape(label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...args.map((arg) => `    <string>${xmlEscape(arg)}</string>`),
    '  </array>',
    '  <key>StartInterval</key>',
    `  <integer>${Math.max(60, Math.floor(intervalSeconds))}</integer>`,
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>StandardOutPath</key>',
    `  <string>${xmlEscape(outLog)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${xmlEscape(errLog)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n')
}

#!/usr/bin/env node
/**
 * @file session-digest.mjs
 * @description Mac 本机 Agent 会话随机定时总结与发布命令行入口（与博客后端完全解耦）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
  defaultDigestConfigPath,
  defaultDigestStatePath,
  initDigestConfig,
  loadDigestConfig,
  loadDigestState,
  saveDigestState,
} from '../lib/config.mjs'
import { runDigestPipeline } from '../lib/pipeline.mjs'
import { buildLaunchdPlist, LAUNCHD_LABEL, runSchedulerTick } from '../lib/scheduler.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)

function defaultLaunchAgentPath(env = process.env) {
  return env.TIXXIN_LAUNCHD_PLIST || join(homedir(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`)
}

function defaultLogDir(env = process.env) {
  return env.TIXXIN_DIGEST_LOG_DIR || join(homedir(), 'Library', 'Logs', 'tixxin-session-digest')
}

function printHelp() {
  process.stdout.write(
    [
      '用法：session-digest <命令> [子命令] [选项]',
      '',
      '选项：--config <路径>  --state <路径>  --dry-run  --json  --force',
      '',
      '命令：',
      '  init-config [--force]        初始化 ~/.config/tixxin-digest/config.json（默认空白名单）',
      '  run-now [--dry-run]          立即执行一次会话采集、脱敏与总结发布',
      '  scheduler tick [--dry-run]   检查今日随机目标时间；到点则执行，未到点/已跑则直接退出',
      '  launchd print-plist          输出 macOS LaunchAgent plist 内容供核对',
      '  launchd install              写入 plist 并注册到当前用户 launchd（每 15 分钟 tick）',
      '  launchd uninstall            卸载并移除 LaunchAgent plist',
      '  launchd status               查看 plist 文件与随机调度状态',
      '',
    ].join('\n'),
  )
}

async function checkBlogReachable(config, env, fetchImpl) {
  const url = (config.blog?.url || env.TIXXIN_BLOG_URL || '').replace(/\/+$/, '')
  if (!url) return true
  for (const probe of ['/api/v1/site', '/health']) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 5000)
      try {
        const res = await fetchImpl(`${url}${probe}`, { method: 'GET', signal: controller.signal })
        if (res.ok) return true
      } finally {
        clearTimeout(timer)
      }
    } catch {
      // 尝试下一个连通性探针路径。
    }
  }
  return false
}

export async function runDigestCli(argv = process.argv.slice(2), deps = {}) {
  const env = deps.env ?? process.env
  const fetchImpl = deps.fetchImpl ?? fetch
  if (!argv.length || argv[0] === '-h' || argv[0] === '--help' || argv[0] === 'help') {
    printHelp()
    return 0
  }

  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      state: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  if (parsed.values.help) {
    printHelp()
    return 0
  }

  const [group, subcommand] = parsed.positionals
  const configPath = parsed.values.config ?? defaultDigestConfigPath(env)
  const statePath = parsed.values.state ?? defaultDigestStatePath(env)
  const dryRun = Boolean(parsed.values['dry-run'])
  const asJson = Boolean(parsed.values.json)

  const emit = (obj, text) => {
    process.stdout.write(asJson ? `${JSON.stringify(obj, null, 2)}\n` : `${text}\n`)
  }

  if (group === 'init-config') {
    const res = initDigestConfig(configPath, { force: Boolean(parsed.values.force) })
    emit(
      res,
      res.created
        ? `已生成配置文件：${res.configPath}\n请先编辑 allowedWorkspaces 添加允许公开总结的项目路径，再执行 --dry-run 试跑。`
        : `配置文件已存在：${res.configPath}（如需覆盖请加 --force）`,
    )
    return 0
  }

  if (group === 'launchd') {
    const plistPath = defaultLaunchAgentPath(env)
    const logDir = defaultLogDir(env)
    const plistXml = buildLaunchdPlist({
      nodePath: process.execPath,
      scriptPath: SCRIPT_PATH,
      configPath,
      statePath,
      logDir,
    })

    if (subcommand === 'print-plist') {
      process.stdout.write(plistXml)
      return 0
    }
    if (subcommand === 'status') {
      const state = loadDigestState(statePath)
      const info = {
        label: LAUNCHD_LABEL,
        plistPath,
        installed: existsSync(plistPath),
        dailySchedule: state.dailySchedule,
        lastCompletedDate: state.lastCompletedDate,
      }
      emit(
        info,
        `LaunchAgent：${info.installed ? '已安装' : '未安装'}（${plistPath}）\n今日随机计划：${info.dailySchedule ? `${info.dailySchedule.date} ${info.dailySchedule.targetTime}` : '尚未生成'}\n最近完成日期：${info.lastCompletedDate ?? '无'}`,
      )
      return 0
    }
    if (subcommand === 'install') {
      mkdirSync(dirname(plistPath), { recursive: true })
      mkdirSync(logDir, { recursive: true })
      writeFileSync(plistPath, plistXml, 'utf8')
      if (process.platform === 'darwin' && !env.TIXXIN_LAUNCHD_SKIP_LOAD) {
        try {
          execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore' })
        } catch {
          // 首次安装时未加载属正常。
        }
        execFileSync('launchctl', ['load', plistPath], { stdio: 'inherit' })
      }
      emit({ installed: true, plistPath, logDir }, `已安装并加载 LaunchAgent：${plistPath}\n日志目录：${logDir}`)
      return 0
    }
    if (subcommand === 'uninstall') {
      if (existsSync(plistPath)) {
        if (process.platform === 'darwin' && !env.TIXXIN_LAUNCHD_SKIP_LOAD) {
          try {
            execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore' })
          } catch {
            // 忽略未加载错误。
          }
        }
        rmSync(plistPath, { force: true })
      }
      emit({ uninstalled: true, plistPath }, `已卸载并删除 LaunchAgent：${plistPath}`)
      return 0
    }
  }

  const { config } = loadDigestConfig(configPath)
  const state = loadDigestState(statePath)

  const onProgress = (msg) => {
    if (!asJson) process.stderr.write(`[digest] ${msg}\n`)
  }

  if (group === 'run-now') {
    const report = await runDigestPipeline({ config, state, dryRun, env, fetchImpl, onProgress })
    if (!dryRun) saveDigestState(statePath, state)
    const detailLines = (report.published ?? []).map((item) => {
      if (item.kind === 'post') return `  - 文章草稿 #${item.id ?? '(dry-run)'}：${item.title ?? item.payload?.title}${item.previewUrl ? `\n    预览链接：${item.previewUrl}` : ''}`
      if (item.kind === 'moment') return `  - 朋友圈（${item.status ?? item.payload?.status}）：${item.id ?? '(dry-run)'}`
      return `  - 闪念（${(item.isDraft ?? item.payload?.isDraft) ? '草稿' : '已发布'}）：${item.id ?? '(dry-run)'}`
    })
    emit(
      report,
      [
        `[${report.dateKey}] 决策：${report.decision}｜扫描会话：${report.sessionsScanned}｜产出：${report.published.length}｜安全拦截：${report.blockedIncidents.length}`,
        ...(report.reason ? [`说明：${report.reason}`] : []),
        ...detailLines,
      ].join('\n'),
    )
    return 0
  }

  if (group === 'scheduler' && subcommand === 'tick') {
    const tick = await runSchedulerTick({
      config,
      state,
      dryRun,
      checkNetwork: () => checkBlogReachable(config, env, fetchImpl),
      runDigest: ({ dateKey }) => runDigestPipeline({ config, state, dateKey, dryRun, env, fetchImpl }),
    })
    if (!dryRun) saveDigestState(statePath, state)
    emit(tick, `[scheduler] ${tick.dateKey} 状态：${tick.status}（今日随机目标：${tick.targetTime}）`)
    return 0
  }

  throw new Error(`未知命令：${argv.join(' ')}（运行 --help 查看用法）`)
}

const isMain = process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]
if (isMain) {
  runDigestCli().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}

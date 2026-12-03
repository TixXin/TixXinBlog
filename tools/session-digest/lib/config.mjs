/**
 * @file config.mjs
 * @description Mac 本机 Agent 会话总结器的配置与状态持久化：默认空白名单（严禁盲扫）、0600 权限与路径展开。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export function expandHome(input) {
  if (!input || typeof input !== 'string') return ''
  if (input === '~') return homedir()
  if (input.startsWith('~/')) return join(homedir(), input.slice(2))
  return input
}

export function defaultDigestConfigPath(env = process.env) {
  return env.TIXXIN_DIGEST_CONFIG || join(homedir(), '.config', 'tixxin-digest', 'config.json')
}

export function defaultDigestStatePath(env = process.env) {
  return env.TIXXIN_DIGEST_STATE || join(homedir(), '.config', 'tixxin-digest', 'state.json')
}

export function createDefaultDigestConfig() {
  return {
    /** 必须显式填写允许公开总结的项目目录前缀，默认为空（不扫描任何工作区） */
    allowedWorkspaces: [],
    sources: {
      claude: '~/.claude/projects',
      codex: '~/.codex/sessions',
      antigravity: '~/.gemini/antigravity/brain',
      cursor: '~/Library/Application Support/Cursor/User/workspaceStorage',
    },
    includeGitLog: true,
    /** 只扫描最近 N 小时内修改过的会话文件，避免首次全量读取历史大文件 */
    lookbackHours: 48,
    maxSessionsPerRun: 12,
    maxCharsPerSession: 4000,
    maxTotalChars: 24000,
    blog: {
      url: '',
      token: '',
      cliConfigPath: '',
    },
    llm: {
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKeyEnv: 'OPENAI_API_KEY',
    },
    publish: {
      /** 文章始终仅写草稿；此处仅允许显式填入 'moment' 或 'flash' 开启直发 */
      allowDirectPublish: [],
      maxPostsPerDay: 1,
      maxMomentsPerDay: 2,
      maxFlashesPerDay: 3,
      postFolder: '技术笔记',
      postCategory: 'tech',
      deviceLabel: 'MacBook',
    },
    schedule: {
      windowStart: '19:00',
      windowEnd: '23:30',
    },
    notify: {
      provider: 'none',
      webhookUrl: '',
      barkUrl: '',
      telegramBotToken: '',
      telegramChatId: '',
      feishuWebhookUrl: '',
      macosNotification: false,
    },
  }
}

function mergeConfig(base, override) {
  if (!override || typeof override !== 'object') return base
  const out = { ...base }
  for (const [key, value] of Object.entries(override)) {
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      base[key] &&
      typeof base[key] === 'object' &&
      !Array.isArray(base[key])
    ) {
      out[key] = mergeConfig(base[key], value)
    } else if (value !== undefined) {
      out[key] = value
    }
  }
  return out
}

export function loadDigestConfig(configPath = defaultDigestConfigPath()) {
  const defaults = createDefaultDigestConfig()
  if (!existsSync(configPath)) return { config: defaults, configPath, exists: false }
  const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
  return { config: mergeConfig(defaults, parsed), configPath, exists: true }
}

export function writeSecureJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 })
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
  try {
    chmodSync(filePath, 0o600)
  } catch {
    // 非 POSIX 文件系统忽略。
  }
}

export function initDigestConfig(configPath = defaultDigestConfigPath(), { force = false } = {}) {
  if (existsSync(configPath) && !force) {
    return { created: false, configPath }
  }
  writeSecureJson(configPath, createDefaultDigestConfig())
  return { created: true, configPath }
}

export function loadDigestState(statePath = defaultDigestStatePath()) {
  const empty = {
    watermarks: {},
    dailySchedule: null,
    lastCompletedDate: null,
    dailyCounts: {},
    recentFingerprints: [],
  }
  if (!existsSync(statePath)) return empty
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8'))
    return { ...empty, ...parsed }
  } catch {
    return empty
  }
}

export function saveDigestState(statePath, state) {
  writeSecureJson(statePath, state)
}

/** 严格目录前缀匹配，防止 /Users/a/proj 误匹配 /Users/a/proj-private */
export function isWorkspaceAllowed(workspacePath, allowedWorkspaces) {
  if (!workspacePath || !Array.isArray(allowedWorkspaces) || allowedWorkspaces.length === 0) return false
  const target = resolve(expandHome(workspacePath))
  return allowedWorkspaces.some((entry) => {
    if (!entry || typeof entry !== 'string') return false
    const allowed = resolve(expandHome(entry))
    return target === allowed || target.startsWith(`${allowed}/`)
  })
}

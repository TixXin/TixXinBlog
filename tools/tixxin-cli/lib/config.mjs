/**
 * @file config.mjs
 * @description TixXinBlog CLI 与 MCP 共用的配置读写：环境变量优先，本机配置文件默认 0600 权限。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export function defaultConfigPath(env = process.env) {
  if (env.TIXXIN_CLI_CONFIG) return env.TIXXIN_CLI_CONFIG
  return join(homedir(), '.config', 'tixxin-cli', 'config.json')
}

export function normalizeBaseUrl(raw) {
  if (!raw || typeof raw !== 'string') return ''
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  const parsed = new URL(trimmed)
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`站点地址仅支持 http/https：${raw}`)
  }
  return trimmed
}

export function loadCliConfig(options = {}) {
  const env = options.env ?? process.env
  const configPath = options.configPath ?? defaultConfigPath(env)
  let fileData = {}
  if (existsSync(configPath)) {
    try {
      const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
      if (parsed && typeof parsed === 'object') fileData = parsed
    } catch (error) {
      throw new Error(`无法解析配置文件 ${configPath}：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const url = normalizeBaseUrl(options.url ?? env.TIXXIN_BLOG_URL ?? fileData.url ?? '')
  const token = String(options.token ?? env.TIXXIN_API_TOKEN ?? fileData.token ?? '').trim()
  return { url, token, configPath }
}

export function saveCliConfig({ url, token, configPath = defaultConfigPath() }) {
  const normalizedUrl = normalizeBaseUrl(url)
  if (!normalizedUrl) throw new Error('必须提供有效的站点地址 --url')
  if (!token || !String(token).trim()) throw new Error('必须提供有效的 PAT 令牌 --token')
  mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 })
  const payload = `${JSON.stringify({ url: normalizedUrl, token: String(token).trim() }, null, 2)}\n`
  writeFileSync(configPath, payload, { mode: 0o600 })
  try {
    chmodSync(configPath, 0o600)
  } catch {
    // 非 POSIX 文件系统忽略权限调整。
  }
  return { url: normalizedUrl, configPath }
}

export function maskToken(token) {
  if (!token) return '(未配置)'
  if (token.length <= 12) return `${token.slice(0, 4)}…`
  return `${token.slice(0, 12)}…`
}

/**
 * @file collectors.mjs
 * @description 本机 4 类 AI Agent 会话只读增量采集器（Claude Code / Codex / Antigravity / Cursor）与白名单 Git 摘要。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { expandHome, isWorkspaceAllowed } from './config.mjs'
import { scanAndRedact } from './redactor.mjs'

function walkFiles(dir, predicate, results = [], maxDepth = 4, depth = 0) {
  if (!dir || !existsSync(dir) || depth > maxDepth) return results
  let entries = []
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return results
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, predicate, results, maxDepth, depth + 1)
    else if (entry.isFile() && predicate(full, entry.name)) results.push(full)
  }
  return results
}

function extractText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object') {
          if (part.type === 'text' && typeof part.text === 'string') return part.text
          if (typeof part.content === 'string') return part.content
        }
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

function compactTurn(role, text, maxLen = 600) {
  const cleaned = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!cleaned) return ''
  return `${role}: ${cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned}`
}

function parseJsonlLines(filePath) {
  const raw = readFileSync(filePath, 'utf8')
  const items = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      items.push(JSON.parse(trimmed))
    } catch {
      // 跳过截断或非 JSON 行。
    }
  }
  return items
}

function candidateFilesByMtime(files, watermarks, prefix, cutoffMs, maxCandidates = 40) {
  const ranked = []
  for (const file of files) {
    let mtime = 0
    try {
      const st = statSync(file)
      // 跳过超过 32MB 的异常超大日志，防止内存飙升
      if (st.size > 32 * 1024 * 1024) continue
      mtime = st.mtimeMs
    } catch {
      continue
    }
    if (cutoffMs && mtime < cutoffMs) continue
    const id = `${prefix}:${file}`
    if ((watermarks[id] ?? 0) >= mtime) continue
    ranked.push({ file, id, mtime })
  }
  ranked.sort((a, b) => b.mtime - a.mtime)
  return ranked.slice(0, maxCandidates)
}

export function collectClaudeSessions(rootDir, allowedWorkspaces, watermarks, cutoffMs = 0) {
  const dir = expandHome(rootDir)
  const files = walkFiles(dir, (_, name) => name.endsWith('.jsonl'), [], 3)
  const sessions = []
  for (const { file, id, mtime } of candidateFilesByMtime(files, watermarks, 'claude', cutoffMs)) {
    const entries = parseJsonlLines(file)
    let workspace = ''
    const turns = []
    for (const item of entries) {
      if (!workspace && typeof item.cwd === 'string') workspace = item.cwd
      if (item.type === 'user' || item.role === 'user') {
        const text = extractText(item.message?.content ?? item.content)
        const line = compactTurn('用户', text)
        if (line) turns.push(line)
      } else if (item.type === 'assistant' || item.role === 'assistant') {
        const text = extractText(item.message?.content ?? item.content)
        const line = compactTurn('助手', text)
        if (line) turns.push(line)
      }
    }
    if (!isWorkspaceAllowed(workspace, allowedWorkspaces) || turns.length === 0) continue
    sessions.push({ id, agent: 'claude', workspace, mtime, turns })
  }
  return sessions
}

export function collectCodexSessions(rootDir, allowedWorkspaces, watermarks, cutoffMs = 0) {
  const dir = expandHome(rootDir)
  const files = walkFiles(dir, (_, name) => name.endsWith('.jsonl'), [], 5)
  const sessions = []
  for (const { file, id, mtime } of candidateFilesByMtime(files, watermarks, 'codex', cutoffMs)) {
    const entries = parseJsonlLines(file)
    let workspace = ''
    const turns = []
    for (const item of entries) {
      if (!workspace) {
        workspace = item.payload?.cwd || item.cwd || item.meta?.cwd || ''
      }
      const role = item.payload?.role ?? item.role
      if (role === 'user' || role === 'assistant') {
        const text = extractText(item.payload?.content ?? item.content ?? item.message)
        const line = compactTurn(role === 'user' ? '用户' : '助手', text)
        if (line) turns.push(line)
      }
    }
    if (!isWorkspaceAllowed(workspace, allowedWorkspaces) || turns.length === 0) continue
    sessions.push({ id, agent: 'codex', workspace, mtime, turns })
  }
  return sessions
}

function findAllowedWorkspaceInObject(value, allowedWorkspaces) {
  if (!value) return ''
  if (typeof value === 'string') {
    for (const allowed of allowedWorkspaces) {
      const expanded = expandHome(allowed).replace(/\/+$/, '')
      if (expanded && (value === expanded || value.includes(`${expanded}/`) || value.includes(`${expanded}"`) || value.includes(`${expanded}'`))) {
        return expanded
      }
    }
    return ''
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const hit = findAllowedWorkspaceInObject(entry, allowedWorkspaces)
      if (hit) return hit
    }
    return ''
  }
  if (typeof value === 'object') {
    for (const entry of Object.values(value)) {
      const hit = findAllowedWorkspaceInObject(entry, allowedWorkspaces)
      if (hit) return hit
    }
  }
  return ''
}

export function collectAntigravitySessions(rootDir, allowedWorkspaces, watermarks, cutoffMs = 0) {
  const dir = expandHome(rootDir)
  const files = walkFiles(dir, (full, name) => name === 'transcript.jsonl' && full.includes('logs'), [], 4)
  const sessions = []
  for (const { file, id, mtime } of candidateFilesByMtime(files, watermarks, 'antigravity', cutoffMs)) {
    const entries = parseJsonlLines(file)
    let workspace = ''
    const turns = []
    for (const item of entries) {
      if (!workspace) {
        const candidate = item.workspace || item.cwd || (Array.isArray(item.workspaces) ? item.workspaces[0] : '')
        if (typeof candidate === 'string' && candidate) workspace = candidate
        else if (Array.isArray(item.tool_calls)) workspace = findAllowedWorkspaceInObject(item.tool_calls, allowedWorkspaces)
      }
      const role = item.role ?? item.author ?? item.type
      if (role === 'user' || role === 'USER_INPUT') {
        const text = extractText(item.content ?? item.text ?? item.message)
        const line = compactTurn('用户', text)
        if (line) turns.push(line)
      } else if (role === 'assistant' || role === 'model' || role === 'PLANNER_RESPONSE') {
        const text = extractText(item.content ?? item.text ?? item.message)
        const line = compactTurn('助手', text)
        if (line) turns.push(line)
      }
    }
    if (!isWorkspaceAllowed(workspace, allowedWorkspaces) || turns.length === 0) continue
    sessions.push({ id, agent: 'antigravity', workspace, mtime, turns })
  }
  return sessions
}

export function collectCursorSessions(rootDir, allowedWorkspaces, watermarks) {
  const dir = expandHome(rootDir)
  if (!dir || !existsSync(dir)) return []
  const workspaceFiles = walkFiles(dir, (_, name) => name === 'workspace.json', [], 2)
  const sessions = []
  for (const wsFile of workspaceFiles) {
    let workspace = ''
    try {
      const meta = JSON.parse(readFileSync(wsFile, 'utf8'))
      const folderUri = meta.folder || meta.workspace || ''
      if (typeof folderUri === 'string') {
        workspace = folderUri.startsWith('file://') ? decodeURIComponent(new URL(folderUri).pathname) : folderUri
      }
    } catch {
      continue
    }
    if (!isWorkspaceAllowed(workspace, allowedWorkspaces)) continue
    const wsDir = join(wsFile, '..')
    // 优先读取同目录合成/导出的 JSON 会话文件；若存在 state.vscdb 则尝试只读提取，失败静默降级
    const transcriptFile = join(wsDir, 'chat-history.json')
    const stateDb = join(wsDir, 'state.vscdb')
    const targetFile = existsSync(transcriptFile) ? transcriptFile : existsSync(stateDb) ? stateDb : null
    if (!targetFile) continue
    const mtime = statSync(targetFile).mtimeMs
    const id = `cursor:${targetFile}`
    if ((watermarks[id] ?? 0) >= mtime) continue
    const turns = []
    try {
      if (targetFile.endsWith('.json')) {
        const data = JSON.parse(readFileSync(targetFile, 'utf8'))
        const list = Array.isArray(data) ? data : Array.isArray(data.messages) ? data.messages : []
        for (const msg of list) {
          const line = compactTurn(msg.role === 'user' ? '用户' : '助手', extractText(msg.content ?? msg.text))
          if (line) turns.push(line)
        }
      }
    } catch {
      // Cursor 内部存储结构升级时安全跳过，不阻断整体流水线。
    }
    if (turns.length > 0) sessions.push({ id, agent: 'cursor', workspace, mtime, turns })
  }
  return sessions
}

function collectGitLog(workspacePath, sinceIso) {
  try {
    if (!existsSync(join(workspacePath, '.git'))) return ''
    const out = execFileSync(
      'git',
      ['-C', workspacePath, 'log', `--since=${sinceIso}`, '--stat', '--max-count=10', '--no-color'],
      { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim()
    return out.slice(0, 2000)
  } catch {
    return ''
  }
}

/** 汇总所有启用的本机 Agent 会话，并执行前置脱敏、阻断与上下文裁剪 */
export function collectAndSanitizeSessions(config, state, { now = new Date() } = {}) {
  const allowed = config.allowedWorkspaces ?? []
  if (allowed.length === 0) {
    return {
      sessions: [],
      blockedIncidents: [],
      skippedReason: 'empty_allowlist',
      nextWatermarks: { ...(state.watermarks ?? {}) },
    }
  }

  const watermarks = state.watermarks ?? {}
  const lookbackHours = config.lookbackHours ?? 48
  const cutoffMs = lookbackHours > 0 ? now.getTime() - lookbackHours * 60 * 60 * 1000 : 0
  const rawSessions = [
    ...collectClaudeSessions(config.sources?.claude, allowed, watermarks, cutoffMs),
    ...collectCodexSessions(config.sources?.codex, allowed, watermarks, cutoffMs),
    ...collectAntigravitySessions(config.sources?.antigravity, allowed, watermarks, cutoffMs),
    ...collectCursorSessions(config.sources?.cursor, allowed, watermarks),
  ]
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, config.maxSessionsPerRun ?? 12)

  const sinceIso = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString()
  const gitCache = new Map()
  const safeSessions = []
  const blockedIncidents = []
  const nextWatermarks = { ...watermarks }
  let totalChars = 0
  const maxTotal = config.maxTotalChars ?? 24000
  const maxPerSession = config.maxCharsPerSession ?? 4000

  for (const session of rawSessions) {
    nextWatermarks[session.id] = session.mtime
    let gitSummary = ''
    if (config.includeGitLog !== false) {
      if (!gitCache.has(session.workspace)) gitCache.set(session.workspace, collectGitLog(session.workspace, sinceIso))
      gitSummary = gitCache.get(session.workspace)
    }

    const joined = [
      `项目：${basename(session.workspace)}`,
      `来源：${session.agent}`,
      ...session.turns,
      ...(gitSummary ? [`近期 Git 变更：\n${gitSummary}`] : []),
    ]
      .join('\n')
      .slice(0, maxPerSession)

    const scanned = scanAndRedact(joined)
    if (scanned.blocked) {
      blockedIncidents.push({ sessionId: session.id, agent: session.agent, reasons: scanned.reasons })
      continue
    }
    if (totalChars + scanned.text.length > maxTotal) break
    totalChars += scanned.text.length
    safeSessions.push({
      id: session.id,
      agent: session.agent,
      project: basename(session.workspace),
      mtime: session.mtime,
      text: scanned.text,
      redactions: scanned.redactions,
    })
  }

  return { sessions: safeSessions, blockedIncidents, skippedReason: null, nextWatermarks }
}

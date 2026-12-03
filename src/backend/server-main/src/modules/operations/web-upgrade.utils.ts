/** @file web-upgrade.utils.ts @description 后台一键升级的 SemVer 比较、通信目录安全探测、状态读取与冷却计算 */
import { access, constants, lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve, sep } from 'node:path'

export const SEMVER_STRICT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/
export const UPGRADE_COOLDOWN_SECONDS = 600
const MAX_LOG_CHARS = 4000

export type WebUpgradeState = 'idle' | 'queued' | 'running' | 'succeeded' | 'failed'

export interface RawUpgradeStatus {
  requestId?: string
  state?: string
  stage?: string
  fromVersion?: string
  targetVersion?: string
  startedAt?: string | null
  updatedAt?: string | null
  finishedAt?: string | null
  lastSucceededAt?: string | null
  exitCode?: number | null
  error?: string
}

export interface PendingUpgradeRequest {
  requestId?: string
  targetVersion?: string
  fromVersion?: string
  requestedAt?: string
}

export interface WebUpgradeStatusResponse {
  enabled: boolean
  currentVersion: string | null
  state: WebUpgradeState
  stage: string
  requestId: string | null
  fromVersion: string | null
  targetVersion: string | null
  startedAt: string | null
  updatedAt: string | null
  finishedAt: string | null
  lastSucceededAt: string | null
  exitCode: number | null
  cooldownRemainingSeconds: number
  error: string | null
  logTail: string
}

export function isStrictSemver(value: string): boolean {
  return SEMVER_STRICT.test(value)
}

function comparePreRelease(a: string, b: string): number {
  if (!a && !b) return 0
  if (!a) return 1
  if (!b) return -1
  const pa = a.split('.')
  const pb = b.split('.')
  const len = Math.min(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const xa = pa[i]!
    const xb = pb[i]!
    if (xa === xb) continue
    const da = /^\d+$/.test(xa)
    const db = /^\d+$/.test(xb)
    if (da && db) return Number(xa) > Number(xb) ? 1 : -1
    if (da !== db) return da ? -1 : 1
    return xa > xb ? 1 : -1
  }
  return pa.length === pb.length ? 0 : pa.length > pb.length ? 1 : -1
}

/** 严格 SemVer 2.0.0 大于判断：target > current 时返回 true。 */
export function isSemverGreater(target: string, current: string): boolean {
  if (!isStrictSemver(target) || !isStrictSemver(current)) return false
  const [tMain, tPre = ''] = target.split('-', 2)
  const [cMain, cPre = ''] = current.split('-', 2)
  const tm = tMain!.split('.').map(Number)
  const cm = cMain!.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (tm[i]! !== cm[i]!) return tm[i]! > cm[i]!
  }
  return comparePreRelease(tPre, cPre) > 0
}

export function computeCooldownRemaining(lastSucceededAt: string | null, nowMs = Date.now()): number {
  if (!lastSucceededAt) return 0
  const parsed = Date.parse(lastSucceededAt)
  if (!Number.isFinite(parsed)) return 0
  const elapsedSeconds = Math.floor((nowMs - parsed) / 1000)
  if (elapsedSeconds < 0) return 0
  return Math.max(0, UPGRADE_COOLDOWN_SECONDS - elapsedSeconds)
}

async function readJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    const stat = await lstat(filePath)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) return null
    return JSON.parse(await readFile(filePath, 'utf8')) as T
  } catch {
    return null
  }
}

async function readLogTail(filePath: string): Promise<string> {
  try {
    const stat = await lstat(filePath)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024) return ''
    const text = await readFile(filePath, 'utf8')
    return text.length > MAX_LOG_CHARS ? text.slice(-MAX_LOG_CHARS) : text
  } catch {
    return ''
  }
}

export async function resolveUpgradeDirectory(rawDir?: string): Promise<{ root: string; requestDir: string } | null> {
  const trimmed = (rawDir ?? '').trim()
  if (!trimmed || !isAbsolute(trimmed)) return null
  try {
    const stat = await lstat(trimmed)
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null
    const root = await realpath(resolve(trimmed))
    const requestDir = join(root, 'request')
    const reqStat = await lstat(requestDir)
    if (!reqStat.isDirectory() || reqStat.isSymbolicLink()) return null
    if (!(await realpath(requestDir)).startsWith(root + sep)) return null
    await access(requestDir, constants.W_OK | constants.R_OK)
    return { root, requestDir }
  } catch {
    return null
  }
}

function normalizeState(value?: string): WebUpgradeState {
  if (value === 'queued' || value === 'running' || value === 'succeeded' || value === 'failed') return value
  return 'idle'
}

function nonEmpty(value: unknown, fallback: string | null = null): string | null {
  return typeof value === 'string' && value ? value : fallback
}

function buildQueuedSnapshot(
  pending: PendingUpgradeRequest,
  meta: {
    currentVersion: string | null
    lastSucceededAt: string | null
    cooldownRemainingSeconds: number
    logTail: string
  },
): WebUpgradeStatusResponse {
  return {
    enabled: true,
    currentVersion: meta.currentVersion,
    state: 'queued',
    stage: 'queued',
    requestId: pending.requestId ?? null,
    fromVersion: nonEmpty(pending.fromVersion, meta.currentVersion),
    targetVersion: nonEmpty(pending.targetVersion),
    startedAt: nonEmpty(pending.requestedAt),
    updatedAt: nonEmpty(pending.requestedAt),
    finishedAt: null,
    lastSucceededAt: meta.lastSucceededAt,
    exitCode: null,
    cooldownRemainingSeconds: meta.cooldownRemainingSeconds,
    error: null,
    logTail: meta.logTail,
  }
}

function buildStatusSnapshot(
  status: RawUpgradeStatus | null,
  meta: {
    currentVersion: string | null
    lastSucceededAt: string | null
    cooldownRemainingSeconds: number
    logTail: string
  },
): WebUpgradeStatusResponse {
  const raw = status ?? {}
  return {
    enabled: true,
    currentVersion: meta.currentVersion,
    state: normalizeState(raw.state),
    stage: nonEmpty(raw.stage, 'idle') ?? 'idle',
    requestId: nonEmpty(raw.requestId),
    fromVersion: nonEmpty(raw.fromVersion, meta.currentVersion),
    targetVersion: nonEmpty(raw.targetVersion),
    startedAt: nonEmpty(raw.startedAt),
    updatedAt: nonEmpty(raw.updatedAt),
    finishedAt: nonEmpty(raw.finishedAt),
    lastSucceededAt: meta.lastSucceededAt,
    exitCode: typeof raw.exitCode === 'number' ? raw.exitCode : null,
    cooldownRemainingSeconds: meta.cooldownRemainingSeconds,
    error: nonEmpty(raw.error),
    logTail: meta.logTail,
  }
}

export async function readUpgradeSnapshot(
  dir: { root: string; requestDir: string },
  currentVersion: string | null,
  nowMs = Date.now(),
): Promise<WebUpgradeStatusResponse> {
  const status = await readJsonFile<RawUpgradeStatus>(join(dir.root, 'status.json'))
  const pending = await readJsonFile<PendingUpgradeRequest>(join(dir.requestDir, 'request.json'))
  const logTail = await readLogTail(join(dir.root, 'upgrade.log'))
  const lastSucceededAt = nonEmpty(status?.lastSucceededAt)
  const meta = {
    currentVersion,
    lastSucceededAt,
    cooldownRemainingSeconds: computeCooldownRemaining(lastSucceededAt, nowMs),
    logTail,
  }
  if (pending?.requestId && pending.requestId !== status?.requestId) return buildQueuedSnapshot(pending, meta)
  return buildStatusSnapshot(status, meta)
}

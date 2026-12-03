/** @file operation-config.ts @description 运行任务的显式配置与安全状态；默认关闭，不在响应中返回秘密或磁盘路径 */
import { isAbsolute, resolve } from 'node:path'

export type BackupTransferDriver = 'none' | 'receiver' | 's3'

export interface BackupS3Config {
  endpoint: string
  region: string
  bucket: string
  prefix: string
  accessKeyId: string
  secretAccessKey: string
  forcePathStyle: boolean
}

export interface OperationConfig {
  workerEnabled: boolean
  email: {
    enabled: boolean
    host: string
    port: number
    secure: boolean
    localPlain: boolean
    user: string
    password: string
    from: string
    to: string
    siteUrl: string
    intervalSeconds: number
    missing: string[]
  }
  backup: {
    enabled: boolean
    directory: string
    ownerId: string
    mode: 'docker' | 'native'
    container: string
    intervalMinutes: number
    retentionDays: number
    transferDriver: BackupTransferDriver
    transferUrl: string
    transferToken: string
    s3: BackupS3Config
    missing: string[]
  }
}

const loopback = (host: string) => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host)
const EMAIL_ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function integer(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number) {
  if (env[key] === undefined || env[key] === '') return fallback
  const value = Number(env[key])
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`运行配置 ${key} 范围不合法`)
  return value
}

function enabled(env: NodeJS.ProcessEnv, key: string, fallback = false) {
  if (env[key] === undefined || env[key] === '') return fallback
  if (!['true', 'false'].includes(env[key]!)) throw new Error(`运行配置 ${key} 必须为 true 或 false`)
  return env[key] === 'true'
}

function isSafeHttpsOrLoopback(raw: string, rootOnly = false) {
  try {
    const url = new URL(raw)
    const schemeOk = url.protocol === 'https:' || (url.protocol === 'http:' && loopback(url.hostname))
    const pathOk = !rootOnly || url.pathname === '/'
    return schemeOk && pathOk && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

function readEmailConfig(env: NodeJS.ProcessEnv): OperationConfig['email'] {
  const host = env.NOTIFICATION_SMTP_HOST ?? ''
  const localPlain = enabled(env, 'NOTIFICATION_SMTP_ALLOW_LOCAL_PLAIN')
  if (localPlain && !loopback(host)) throw new Error('明文 SMTP 仅允许显式配置的本机捕获服务')
  const from = env.NOTIFICATION_EMAIL_FROM ?? ''
  const to = env.NOTIFICATION_EMAIL_TO ?? ''
  const siteUrl = env.NOTIFICATION_SITE_URL ?? ''
  const missing = [
    !host && 'NOTIFICATION_SMTP_HOST',
    !EMAIL_ADDRESS.test(from) && 'NOTIFICATION_EMAIL_FROM',
    !EMAIL_ADDRESS.test(to) && 'NOTIFICATION_EMAIL_TO',
    !isSafeHttpsOrLoopback(siteUrl, true) && 'NOTIFICATION_SITE_URL',
    !!env.NOTIFICATION_SMTP_USER !== !!env.NOTIFICATION_SMTP_PASSWORD && 'NOTIFICATION_SMTP_USER/PASSWORD',
  ].filter(Boolean) as string[]
  return {
    enabled: enabled(env, 'NOTIFICATION_EMAIL_ENABLED'),
    host,
    port: integer(env, 'NOTIFICATION_SMTP_PORT', 587, 1, 65535),
    secure: enabled(env, 'NOTIFICATION_SMTP_SECURE'),
    localPlain,
    user: env.NOTIFICATION_SMTP_USER ?? '',
    password: env.NOTIFICATION_SMTP_PASSWORD ?? '',
    from,
    to,
    siteUrl,
    intervalSeconds: integer(env, 'NOTIFICATION_MAIL_INTERVAL_SECONDS', 60, 1, 86400),
    missing,
  }
}

function readS3Fields(env: NodeJS.ProcessEnv): BackupS3Config {
  const rawPrefix = (env.BACKUP_S3_PREFIX ?? '').trim()
  return {
    endpoint: (env.BACKUP_S3_ENDPOINT ?? '').trim().replace(/\/+$/, ''),
    region: (env.BACKUP_S3_REGION ?? '').trim() || 'auto',
    bucket: (env.BACKUP_S3_BUCKET ?? '').trim(),
    prefix: rawPrefix === '' ? 'backups' : rawPrefix.replace(/^\/+|\/+$/g, ''),
    accessKeyId: (env.BACKUP_S3_ACCESS_KEY_ID ?? '').trim(),
    secretAccessKey: (env.BACKUP_S3_SECRET_ACCESS_KEY ?? '').trim(),
    forcePathStyle: enabled(env, 'BACKUP_S3_FORCE_PATH_STYLE', true),
  }
}

function resolveTransferDriver(rawDriver: string, hasReceiver: boolean, hasS3: boolean): BackupTransferDriver {
  if (rawDriver && !['none', 'receiver', 's3'].includes(rawDriver))
    throw new Error('BACKUP_TRANSFER_DRIVER 只能为 none、receiver 或 s3')
  const conflict =
    (rawDriver === '' && hasReceiver && hasS3) ||
    (rawDriver === 'receiver' && hasS3) ||
    (rawDriver === 's3' && hasReceiver)
  if (conflict) throw new Error('备份传输方式不能同时配置 receiver 与 s3')
  if (rawDriver === 'none') return 'none'
  if (rawDriver === 'receiver' || (!rawDriver && hasReceiver)) return 'receiver'
  if (rawDriver === 's3' || (!rawDriver && hasS3)) return 's3'
  return 'none'
}

function validateS3Transfer(s3: BackupS3Config): string[] {
  const validPrefix =
    !s3.prefix || (/^[A-Za-z0-9/_-]+$/.test(s3.prefix) && !s3.prefix.includes('..') && !s3.prefix.includes('//'))
  const validBucket = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(s3.bucket) && !s3.bucket.includes('..')
  return [
    (!s3.endpoint || !isSafeHttpsOrLoopback(s3.endpoint)) && 'BACKUP_S3_ENDPOINT',
    !/^[a-z0-9][a-z0-9-]{0,62}$/.test(s3.region) && 'BACKUP_S3_REGION',
    !validBucket && 'BACKUP_S3_BUCKET',
    !validPrefix && 'BACKUP_S3_PREFIX',
    (!s3.accessKeyId || /\s/.test(s3.accessKeyId)) && 'BACKUP_S3_ACCESS_KEY_ID',
    (!s3.secretAccessKey || /\s/.test(s3.secretAccessKey)) && 'BACKUP_S3_SECRET_ACCESS_KEY',
  ].filter(Boolean) as string[]
}

function readBackupTransfer(env: NodeJS.ProcessEnv) {
  const transferUrl = (env.BACKUP_TRANSFER_URL ?? '').trim()
  const transferToken = env.BACKUP_TRANSFER_TOKEN ?? ''
  const s3 = readS3Fields(env)
  const hasReceiver = !!(transferUrl || transferToken)
  // 仅依据目标端点、桶名与凭据判断是否配置了 S3，避免 region/prefix 缺省值误触发 S3 模式。
  const hasS3 = !!(s3.endpoint || s3.bucket || s3.accessKeyId || s3.secretAccessKey)
  const transferDriver = resolveTransferDriver((env.BACKUP_TRANSFER_DRIVER ?? '').trim(), hasReceiver, hasS3)
  let missing: string[] = []
  if (transferDriver === 'receiver') {
    const ok = !!transferUrl && isSafeHttpsOrLoopback(transferUrl) && transferToken.length >= 32
    missing = ok ? [] : ['BACKUP_TRANSFER_URL/TOKEN']
  } else if (transferDriver === 's3') {
    missing = validateS3Transfer(s3)
  }
  return { transferDriver, transferUrl, transferToken, s3, missing }
}

function readBackupConfig(env: NodeJS.ProcessEnv): OperationConfig['backup'] {
  const directory = env.BACKUP_DIRECTORY ?? ''
  const ownerId = env.BACKUP_OWNER_ID ?? ''
  const mode = env.BACKUP_EXECUTION_MODE ?? 'docker'
  if (!['docker', 'native'].includes(mode)) throw new Error('BACKUP_EXECUTION_MODE 只能为 docker 或 native')
  const transfer = readBackupTransfer(env)
  return {
    enabled: enabled(env, 'BACKUP_SCHEDULE_ENABLED'),
    directory: directory ? resolve(directory) : '',
    ownerId,
    mode: mode as 'docker' | 'native',
    container: env.BACKUP_POSTGRES_CONTAINER ?? 'tixxin-blog-postgres',
    intervalMinutes: integer(env, 'BACKUP_INTERVAL_MINUTES', 1440, 1, 525600),
    retentionDays: integer(env, 'BACKUP_RETENTION_DAYS', 30, 1, 3650),
    transferDriver: transfer.transferDriver,
    transferUrl: transfer.transferUrl,
    transferToken: transfer.transferToken,
    s3: transfer.s3,
    missing: [
      (!directory || !isAbsolute(directory)) && 'BACKUP_DIRECTORY',
      !UUID_V4.test(ownerId) && 'BACKUP_OWNER_ID',
      ...transfer.missing,
    ].filter(Boolean) as string[],
  }
}

export function readOperationConfig(env: NodeJS.ProcessEnv = process.env): OperationConfig {
  return {
    workerEnabled: enabled(env, 'OPERATIONS_WORKER_ENABLED'),
    email: readEmailConfig(env),
    backup: readBackupConfig(env),
  }
}

export function operationConfigStatus(config = readOperationConfig()) {
  const transferConfigured =
    config.backup.transferDriver === 'receiver'
      ? !!config.backup.transferUrl && !config.backup.missing.includes('BACKUP_TRANSFER_URL/TOKEN')
      : config.backup.transferDriver === 's3'
        ? !config.backup.missing.some((item) => item.startsWith('BACKUP_S3_'))
        : false
  return {
    email: {
      enabled: config.email.enabled,
      configured: config.email.missing.length === 0,
      missing: config.email.missing,
    },
    backup: {
      enabled: config.backup.enabled,
      configured: config.backup.missing.length === 0,
      transferConfigured,
      transferDriver: transferConfigured ? config.backup.transferDriver : ('none' as BackupTransferDriver),
      missing: config.backup.missing,
    },
    workerEnabled: config.workerEnabled,
  }
}

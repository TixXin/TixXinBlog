/** @file s3-sigv4.ts @description 零依赖 S3 兼容配置校验、URL 构建与 AWS Signature V4 请求签名 */
import { createReadStream } from 'node:fs'
import { createHash, createHmac } from 'node:crypto'
import type { BackupS3Config } from './operation-config'

export const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const REQUEST_TIMEOUT_MS = 300_000
const loopback = (host: string) => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host)

export interface NormalizedS3Config {
  endpoint: URL
  region: string
  bucket: string
  prefix: string
  accessKeyId: string
  secretAccessKey: string
  forcePathStyle: boolean
}

export interface S3SignOptions {
  method: string
  key?: string
  query?: Record<string, string | number | undefined>
  payloadHash?: string
  headers?: Record<string, string | undefined>
  now?: Date
}

export interface S3FetchOptions extends S3SignOptions {
  body?: Buffer | ReturnType<typeof createReadStream>
  timeoutMs?: number
}

const rfc3986 = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
export const sha256Hex = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest()

function parseS3Endpoint(raw: string): URL {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new Error('S3 端点地址不合法')
  }
  const schemeOk = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && loopback(parsed.hostname))
  if (!schemeOk || parsed.username || parsed.password || parsed.search || parsed.hash)
    throw new Error('S3 备份传输要求 HTTPS 端点或明确的本机测试服务')
  return parsed
}

function assertS3Fields(region: string, bucket: string, prefix: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(region)) throw new Error('S3 区域名称不合法')
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes('..'))
    throw new Error('S3 存储桶名称不合法')
  if (prefix && (!/^[A-Za-z0-9/_-]+$/.test(prefix) || prefix.includes('..') || prefix.includes('//')))
    throw new Error('S3 路径前缀不合法')
}

export function validateS3Config(s3: BackupS3Config): NormalizedS3Config {
  const endpoint = parseS3Endpoint((s3.endpoint ?? '').trim().replace(/\/+$/, ''))
  const region = (s3.region ?? '').trim() || 'auto'
  const bucket = (s3.bucket ?? '').trim()
  const prefix = (s3.prefix ?? '').trim().replace(/^\/+|\/+$/g, '')
  const accessKeyId = (s3.accessKeyId ?? '').trim()
  const secretAccessKey = (s3.secretAccessKey ?? '').trim()
  assertS3Fields(region, bucket, prefix)
  if (!accessKeyId || /\s/.test(accessKeyId) || !secretAccessKey || /\s/.test(secretAccessKey))
    throw new Error('S3 访问凭据不合法')
  return { endpoint, region, bucket, prefix, accessKeyId, secretAccessKey, forcePathStyle: s3.forcePathStyle !== false }
}

function buildTargetUrl(
  config: NormalizedS3Config,
  key: string,
  query: Record<string, string | number | undefined> = {},
) {
  const target = new URL(config.endpoint.toString())
  const basePath = target.pathname.replace(/\/+$/, '')
  const encodedKey = key ? key.split('/').map(rfc3986).join('/') : ''
  if (config.forcePathStyle) {
    target.pathname = encodedKey
      ? `${basePath}/${rfc3986(config.bucket)}/${encodedKey}`
      : `${basePath}/${rfc3986(config.bucket)}`
  } else {
    target.hostname = `${config.bucket}.${target.hostname}`
    target.pathname = encodedKey ? `${basePath}/${encodedKey}` : basePath || '/'
  }
  const entries = Object.entries(query)
    .filter(([, value]) => value !== undefined)
    .map(([k, v]) => [rfc3986(k), rfc3986(String(v))] as const)
    .sort(([aKey, aVal], [bKey, bVal]) =>
      aKey === bKey ? (aVal < bVal ? -1 : aVal > bVal ? 1 : 0) : aKey < bKey ? -1 : 1,
    )
  const canonicalQuery = entries.map(([k, v]) => `${k}=${v}`).join('&')
  target.search = canonicalQuery ? `?${canonicalQuery}` : ''
  return { url: target, canonicalUri: target.pathname || '/', canonicalQuery }
}

export function signNormalizedS3Request(config: NormalizedS3Config, options: S3SignOptions) {
  const payloadHash = options.payloadHash ?? EMPTY_SHA256
  const { url, canonicalUri, canonicalQuery } = buildTargetUrl(config, options.key ?? '', options.query)
  const amzDate = (options.now ?? new Date()).toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const lowerHeaders: Record<string, string> = {
    host: url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  }
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value !== undefined && value !== '') lowerHeaders[name.toLowerCase()] = value.trim()
  }
  const sortedNames = Object.keys(lowerHeaders).sort()
  const canonicalHeaders = sortedNames.map((name) => `${name}:${lowerHeaders[name]}\n`).join('')
  const signedHeaders = sortedNames.join(';')
  const canonicalRequest = [
    options.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')
  const scope = `${dateStamp}/${config.region}/s3/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')
  const kDate = hmac(`AWS4${config.secretAccessKey}`, dateStamp)
  const kRegion = hmac(kDate, config.region)
  const kService = hmac(kRegion, 's3')
  const kSigning = hmac(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')
  const requestHeaders = { ...lowerHeaders }
  delete requestHeaders.host
  requestHeaders.authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  return { url: url.toString(), headers: requestHeaders }
}

export function signS3Request(s3: BackupS3Config, options: S3SignOptions) {
  return signNormalizedS3Request(validateS3Config(s3), options)
}

export async function s3Fetch(config: NormalizedS3Config, options: S3FetchOptions) {
  const signed = signNormalizedS3Request(config, options)
  const init: RequestInit & { duplex?: 'half' } = {
    method: options.method,
    headers: signed.headers,
    redirect: 'error',
    signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
  }
  if (options.body !== undefined) {
    init.body = options.body as unknown as RequestInit['body']
    if (!Buffer.isBuffer(options.body)) init.duplex = 'half'
  }
  return fetch(signed.url, init)
}

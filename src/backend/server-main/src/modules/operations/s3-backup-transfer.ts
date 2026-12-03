/** @file s3-backup-transfer.ts @description S3/Cloudflare R2 兼容备份传输器；SHA-256 校验、大文件分片上传、失败自动中止与原子完成标记 */
import { createReadStream } from 'node:fs'
import { lstat, open, readFile, realpath, type FileHandle } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, resolve, sep } from 'node:path'
import type { BackupS3Config } from './operation-config'
import { s3Fetch, sha256Hex, signS3Request, validateS3Config, type NormalizedS3Config } from './s3-sigv4'

export { signS3Request }

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const taskPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}-[1-9][0-9]*$/i
const DEFAULT_MULTIPART_THRESHOLD = 64 * 1024 * 1024
const DEFAULT_PART_SIZE = 16 * 1024 * 1024

export interface BackupManifestSummary {
  database: { file: string; bytes: number; sha256: string }
  media: { id: string; key: string; bytes: number; sha256: string }[]
}

interface PutObjectParams {
  key: string
  body: Buffer | ReturnType<typeof createReadStream>
  contentLength: number
  payloadHash: string
  contentType?: string
}

interface MultipartParams {
  key: string
  filePath: string
  size: number
  partSize: number
}

async function digestFile(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk)
  return hash.digest('hex')
}

async function putSmallObject(config: NormalizedS3Config, params: PutObjectParams) {
  const response = await s3Fetch(config, {
    method: 'PUT',
    key: params.key,
    payloadHash: params.payloadHash,
    headers: {
      'content-type': params.contentType ?? 'application/octet-stream',
      'content-length': String(params.contentLength),
    },
    body: params.body,
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`S3 对象上传失败（HTTP ${response.status}）`)
  }
  await response.body?.cancel()
}

const escapeXml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

async function readExactChunk(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length)
  let filled = 0
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled)
    if (bytesRead <= 0) throw new Error('读取备份文件分片意外结束')
    filled += bytesRead
  }
  return buffer
}

async function uploadMultipartPart(
  config: NormalizedS3Config,
  params: { key: string; uploadId: string; partNumber: number; buffer: Buffer },
): Promise<string> {
  const response = await s3Fetch(config, {
    method: 'PUT',
    key: params.key,
    query: { partNumber: params.partNumber, uploadId: params.uploadId },
    payloadHash: sha256Hex(params.buffer),
    headers: { 'content-length': String(params.buffer.length) },
    body: params.buffer,
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`S3 分片 #${params.partNumber} 上传失败（HTTP ${response.status}）`)
  }
  const etag = response.headers.get('etag')?.trim()
  await response.body?.cancel()
  if (!etag) throw new Error(`S3 分片 #${params.partNumber} 缺少 ETag`)
  return etag
}

async function completeMultipartUpload(
  config: NormalizedS3Config,
  params: { key: string; uploadId: string; parts: { partNumber: number; etag: string }[] },
) {
  const xml =
    '<CompleteMultipartUpload>' +
    params.parts
      .map((part) => `<Part><PartNumber>${part.partNumber}</PartNumber><ETag>${escapeXml(part.etag)}</ETag></Part>`)
      .join('') +
    '</CompleteMultipartUpload>'
  const body = Buffer.from(xml, 'utf8')
  const response = await s3Fetch(config, {
    method: 'POST',
    key: params.key,
    query: { uploadId: params.uploadId },
    payloadHash: sha256Hex(body),
    headers: { 'content-type': 'application/xml', 'content-length': String(body.length) },
    body,
  })
  const text = await response.text()
  if (!response.ok || /<Error>/.test(text)) throw new Error(`S3 分片合并失败（HTTP ${response.status}）`)
}

async function abortMultipartQuietly(config: NormalizedS3Config, key: string, uploadId: string) {
  try {
    const response = await s3Fetch(config, { method: 'DELETE', key, query: { uploadId }, timeoutMs: 30_000 })
    await response.body?.cancel()
  } catch {
    /* 中止残留分片失败时不覆盖主错误。 */
  }
}

async function uploadMultipartFile(config: NormalizedS3Config, params: MultipartParams) {
  const initResp = await s3Fetch(config, {
    method: 'POST',
    key: params.key,
    query: { uploads: '' },
    headers: { 'content-type': 'application/octet-stream' },
  })
  const initXml = await initResp.text()
  if (!initResp.ok) throw new Error(`S3 分片上传初始化失败（HTTP ${initResp.status}）`)
  const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(initXml)?.[1]?.trim()
  if (!uploadId) throw new Error('S3 分片上传未返回 UploadId')
  const parts: { partNumber: number; etag: string }[] = []
  const handle = await open(params.filePath, 'r')
  try {
    for (let offset = 0, partNumber = 1; offset < params.size; offset += params.partSize, partNumber++) {
      const buffer = await readExactChunk(handle, offset, Math.min(params.partSize, params.size - offset))
      const etag = await uploadMultipartPart(config, { key: params.key, uploadId, partNumber, buffer })
      parts.push({ partNumber, etag })
    }
    await completeMultipartUpload(config, { key: params.key, uploadId, parts })
  } catch (error) {
    await abortMultipartQuietly(config, params.key, uploadId)
    throw error
  } finally {
    await handle.close()
  }
}

async function resolveBackupFiles(directory: string, provided?: BackupManifestSummary) {
  const root = await realpath(resolve(directory))
  const manifest: BackupManifestSummary =
    provided ?? (JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8')) as BackupManifestSummary)
  const expected = [
    { relative: 'database.dump', bytes: manifest.database.bytes, sha256: manifest.database.sha256 },
    ...manifest.media.map((item) => ({ relative: `media/${item.key}`, bytes: item.bytes, sha256: item.sha256 })),
  ]
  for (const item of expected) {
    const target = resolve(root, item.relative)
    if (!target.startsWith(root + sep)) throw new Error('备份文件路径越界')
    const stat = await lstat(target)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== item.bytes) throw new Error('备份文件校验不一致')
    if (!provided && (await digestFile(target)) !== item.sha256) throw new Error('备份文件摘要校验失败')
  }
  return { root, files: [...expected.map((item) => item.relative), 'manifest.json'] }
}

export async function checkS3BackupAccess(s3: BackupS3Config) {
  const config = validateS3Config(s3)
  const response = await s3Fetch(config, { method: 'HEAD', key: '', timeoutMs: 30_000 })
  await response.body?.cancel()
  if (!response.ok) throw new Error(`S3 存储桶连通性检查失败（HTTP ${response.status}）`)
  return { ok: true, driver: 's3' as const, region: config.region, forcePathStyle: config.forcePathStyle }
}

async function verifyAndWriteMarker(
  config: NormalizedS3Config,
  params: { root: string; baseKey: string; ownerId: string; taskId: string; totalBytes: number; fileCount: number },
) {
  const manifestPath = join(params.root, 'manifest.json')
  const manifestBytes = (await lstat(manifestPath)).size
  const manifestSha256 = sha256Hex(await readFile(manifestPath))
  // 先确认 manifest.json 已落盘且大小一致，再写入原子完成标记 complete.json。
  const headResp = await s3Fetch(config, { method: 'HEAD', key: `${params.baseKey}/manifest.json`, timeoutMs: 30_000 })
  await headResp.body?.cancel()
  if (!headResp.ok || Number(headResp.headers.get('content-length')) !== manifestBytes)
    throw new Error('S3 远端清单文件校验不一致')
  const marker = Buffer.from(
    JSON.stringify(
      {
        version: 1,
        ownerId: params.ownerId,
        backupId: params.taskId,
        manifestSha256,
        totalBytes: params.totalBytes,
        fileCount: params.fileCount,
        completedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    'utf8',
  )
  await putSmallObject(config, {
    key: `${params.baseKey}/complete.json`,
    body: marker,
    contentLength: marker.length,
    payloadHash: sha256Hex(marker),
    contentType: 'application/json',
  })
  return manifestSha256
}

export async function transferBackupToS3(
  directory: string,
  options: {
    s3: BackupS3Config
    ownerId: string
    taskId: string
    manifest?: BackupManifestSummary
    multipartThresholdBytes?: number
    partSizeBytes?: number
  },
) {
  if (!UUID.test(options.ownerId) || !taskPattern.test(options.taskId)) throw new Error('S3 备份归属标识不合法')
  const config = validateS3Config(options.s3)
  const { root, files } = await resolveBackupFiles(directory, options.manifest)
  const multipartThreshold = options.multipartThresholdBytes ?? DEFAULT_MULTIPART_THRESHOLD
  const partSize = options.partSizeBytes ?? DEFAULT_PART_SIZE
  const baseKey = [config.prefix, options.ownerId, options.taskId].filter(Boolean).join('/')
  let totalBytes = 0
  for (const relative of files) {
    const filePath = join(root, relative)
    const bytes = (await lstat(filePath)).size
    totalBytes += bytes
    const objectKey = `${baseKey}/${relative}`
    if (bytes >= multipartThreshold && bytes > 0) {
      await uploadMultipartFile(config, { key: objectKey, filePath, size: bytes, partSize })
    } else {
      const contentType = relative === 'manifest.json' ? 'application/json' : 'application/octet-stream'
      const payloadHash = await digestFile(filePath)
      const body = bytes === 0 ? Buffer.alloc(0) : createReadStream(filePath)
      await putSmallObject(config, { key: objectKey, body, contentLength: bytes, payloadHash, contentType })
    }
  }
  const manifestSha256 = await verifyAndWriteMarker(config, {
    root,
    baseKey,
    ownerId: options.ownerId,
    taskId: options.taskId,
    totalBytes,
    fileCount: files.length,
  })
  return { verified: true, driver: 's3' as const, manifestSha256, totalBytes, fileCount: files.length }
}

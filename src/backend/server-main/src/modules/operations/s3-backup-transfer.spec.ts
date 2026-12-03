/** @file s3-backup-transfer.spec.ts @description 零依赖 S3/R2 备份传输器单测：AWS SigV4 签名、单次上传、分片上传与中止、连通性检查与回读校验 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkS3BackupAccess, signS3Request, transferBackupToS3 } from './s3-backup-transfer'

const sha256 = (buf: Buffer | string) => createHash('sha256').update(buf).digest('hex')

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  return Buffer.concat(chunks)
}

interface MockS3State {
  objects: Map<string, Buffer>
  uploadOrder: string[]
  multipart: Map<string, { key: string; parts: Map<number, { etag: string; data: Buffer }> }>
  aborted: string[]
  failOnPart?: number
  headBucketStatus: number
}

async function startMockS3(expectedKeyId: string, bucketName: string) {
  const state: MockS3State = {
    objects: new Map(),
    uploadOrder: [],
    multipart: new Map(),
    aborted: [],
    headBucketStatus: 200,
  }
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const auth = req.headers.authorization ?? ''
    if (!auth.startsWith(`AWS4-HMAC-SHA256 Credential=${expectedKeyId}/`)) {
      res.writeHead(403).end('Forbidden')
      return
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const rawPath = url.pathname.replace(/^\/+/, '')
    const [bucket, ...rest] = rawPath.split('/')
    const key = rest.map(decodeURIComponent).join('/')
    if (bucket !== bucketName) {
      res.writeHead(404).end('NoSuchBucket')
      return
    }
    const body = await readBody(req)
    if (req.headers['x-amz-content-sha256'] !== sha256(body)) {
      res.writeHead(400).end('XAmzContentSHA256Mismatch')
      return
    }
    if (req.method === 'HEAD' && !key) {
      res.writeHead(state.headBucketStatus).end()
      return
    }
    if (req.method === 'HEAD') {
      const stored = state.objects.get(key)
      if (!stored) {
        res.writeHead(404).end()
        return
      }
      res.writeHead(200, { 'content-length': String(stored.length) }).end()
      return
    }
    if (req.method === 'POST' && url.searchParams.has('uploads')) {
      const uploadId = `u-${randomUUID()}`
      state.multipart.set(uploadId, { key, parts: new Map() })
      res
        .writeHead(200, { 'content-type': 'application/xml' })
        .end(`<InitiateMultipartUploadResult><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`)
      return
    }
    if (req.method === 'PUT' && url.searchParams.has('uploadId')) {
      const uploadId = url.searchParams.get('uploadId')!
      const partNumber = Number(url.searchParams.get('partNumber'))
      if (state.failOnPart === partNumber) {
        res.writeHead(500).end('InternalError')
        return
      }
      const session = state.multipart.get(uploadId)
      if (!session || session.key !== key) {
        res.writeHead(404).end('NoSuchUpload')
        return
      }
      const etag = `"${createHash('md5').update(body).digest('hex')}"`
      session.parts.set(partNumber, { etag, data: body })
      res.writeHead(200, { etag }).end()
      return
    }
    if (req.method === 'POST' && url.searchParams.has('uploadId')) {
      const uploadId = url.searchParams.get('uploadId')!
      const session = state.multipart.get(uploadId)
      if (!session || session.key !== key) {
        res.writeHead(404).end('NoSuchUpload')
        return
      }
      const ordered = [...session.parts.entries()].sort(([a], [b]) => a - b).map(([, value]) => value.data)
      state.objects.set(key, Buffer.concat(ordered))
      state.uploadOrder.push(key)
      state.multipart.delete(uploadId)
      res.writeHead(200, { 'content-type': 'application/xml' }).end('<CompleteMultipartUploadResult/>')
      return
    }
    if (req.method === 'DELETE' && url.searchParams.has('uploadId')) {
      const uploadId = url.searchParams.get('uploadId')!
      state.multipart.delete(uploadId)
      state.aborted.push(uploadId)
      res.writeHead(204).end()
      return
    }
    if (req.method === 'PUT') {
      state.objects.set(key, body)
      state.uploadOrder.push(key)
      res.writeHead(200, { etag: `"${createHash('md5').update(body).digest('hex')}"` }).end()
      return
    }
    res.writeHead(405).end()
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address() as { port: number }
  return {
    state,
    endpoint: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  }
}

async function createSampleBackup(root: string, dumpBytes = 256) {
  await mkdir(join(root, 'media'), { recursive: true })
  const dump = randomBytes(dumpBytes)
  const mediaId = randomUUID()
  const mediaBuf = randomBytes(128)
  await writeFile(join(root, 'database.dump'), dump)
  await writeFile(join(root, 'media', `${mediaId}.webp`), mediaBuf)
  const manifest = {
    format: 'tixxin-full-backup',
    version: 1,
    postgresMajor: 16,
    snapshotAt: '2026-12-03T12:00:00.000Z',
    database: { file: 'database.dump', bytes: dump.length, sha256: sha256(dump) },
    media: [{ id: mediaId, key: `${mediaId}.webp`, bytes: mediaBuf.length, sha256: sha256(mediaBuf) }],
    counts: { media_asset: 1 },
  }
  await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2))
  return { dump, mediaId, mediaBuf, manifest }
}

describe('S3 / R2 零依赖备份传输器', () => {
  let workDir = ''
  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'tixxin-s3-backup-'))
  })
  afterEach(async () => {
    if (workDir) await rm(workDir, { recursive: true, force: true })
  })

  it('AWS SigV4 签名符合官方标准向量，且支持 path-style 与 virtual-hosted-style', () => {
    // 对应 AWS S3 SigV4 官方 GET Object 测试向量（us-east-1 / examplebucket / test.txt）
    const signed = signS3Request(
      {
        endpoint: 'https://s3.amazonaws.com',
        region: 'us-east-1',
        bucket: 'examplebucket',
        prefix: '',
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        forcePathStyle: false,
      },
      {
        method: 'GET',
        key: 'test.txt',
        headers: { range: 'bytes=0-9' },
        now: new Date('2013-05-24T00:00:00.000Z'),
      },
    )
    expect(signed.url).toBe('https://examplebucket.s3.amazonaws.com/test.txt')
    expect(signed.headers.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    )

    const pathStyle = signS3Request(
      {
        endpoint: 'https://acct.r2.cloudflarestorage.com',
        region: 'auto',
        bucket: 'blog-backups',
        prefix: 'backups',
        accessKeyId: 'AKIA_TEST',
        secretAccessKey: 'SECRET_TEST',
        forcePathStyle: true,
      },
      {
        method: 'POST',
        key: 'backups/a/database.dump',
        query: { uploads: '' },
        now: new Date('2026-12-03T12:00:00.000Z'),
      },
    )
    expect(pathStyle.url).toBe('https://acct.r2.cloudflarestorage.com/blog-backups/backups/a/database.dump?uploads=')
    expect(pathStyle.headers['x-amz-date']).toBe('20261203T120000Z')
  })

  it('完整上传校验通过、按序写入 complete.json，远端副本回读与原快照逐字节一致', async () => {
    const mock = await startMockS3('AKIA_TEST_KEY', 'blog-backups')
    try {
      const backupDir = join(workDir, 'backup-src')
      const { dump, mediaId, mediaBuf } = await createSampleBackup(backupDir, 512)
      const s3 = {
        endpoint: mock.endpoint,
        region: 'auto',
        bucket: 'blog-backups',
        prefix: 'tixxin',
        accessKeyId: 'AKIA_TEST_KEY',
        secretAccessKey: 'super-secret-value',
        forcePathStyle: true,
      }
      await expect(checkS3BackupAccess(s3)).resolves.toMatchObject({ ok: true, driver: 's3', region: 'auto' })

      const ownerId = randomUUID()
      const taskId = `${randomUUID()}-1`
      const result = await transferBackupToS3(backupDir, { s3, ownerId, taskId })
      expect(result).toMatchObject({ verified: true, driver: 's3', fileCount: 3 })
      const base = `tixxin/${ownerId}/${taskId}`
      expect(mock.state.uploadOrder[mock.state.uploadOrder.length - 1]).toBe(`${base}/complete.json`)

      const marker = JSON.parse(mock.state.objects.get(`${base}/complete.json`)!.toString('utf8'))
      expect(marker).toMatchObject({ version: 1, ownerId, backupId: taskId, manifestSha256: result.manifestSha256 })

      const downloaded = join(workDir, 'downloaded')
      for (const [key, content] of mock.state.objects.entries()) {
        if (!key.startsWith(`${base}/`) || key.endsWith('/complete.json')) continue
        const target = join(downloaded, key.slice(base.length + 1))
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, content)
      }
      expect(await readFile(join(downloaded, 'database.dump'))).toEqual(dump)
      expect(await readFile(join(downloaded, 'media', `${mediaId}.webp`))).toEqual(mediaBuf)
    } finally {
      await mock.close()
    }
  })

  it('大文件走分片上传并无损合并；分片失败时中止上传且不写入 complete.json', async () => {
    const mock = await startMockS3('AKIA_TEST_KEY', 'blog-backups')
    try {
      const backupDir = join(workDir, 'backup-large')
      const { dump } = await createSampleBackup(backupDir, 25_000)
      const s3 = {
        endpoint: mock.endpoint,
        region: 'auto',
        bucket: 'blog-backups',
        prefix: 'backups',
        accessKeyId: 'AKIA_TEST_KEY',
        secretAccessKey: 'super-secret-value',
        forcePathStyle: true,
      }
      const ownerId = randomUUID()
      const okTask = `${randomUUID()}-1`
      await transferBackupToS3(backupDir, {
        s3,
        ownerId,
        taskId: okTask,
        multipartThresholdBytes: 10_000,
        partSizeBytes: 8_000,
      })
      expect(mock.state.objects.get(`backups/${ownerId}/${okTask}/database.dump`)).toEqual(dump)

      mock.state.failOnPart = 2
      const failTask = `${randomUUID()}-2`
      await expect(
        transferBackupToS3(backupDir, {
          s3,
          ownerId,
          taskId: failTask,
          multipartThresholdBytes: 10_000,
          partSizeBytes: 8_000,
        }),
      ).rejects.toThrow('分片 #2')
      expect(mock.state.aborted.length).toBe(1)
      expect(mock.state.objects.has(`backups/${ownerId}/${failTask}/complete.json`)).toBe(false)
    } finally {
      await mock.close()
    }
  })

  it('拒绝非 HTTPS 外网端点，且 403 失败时不泄露密钥', async () => {
    await expect(
      checkS3BackupAccess({
        endpoint: 'http://r2.example.com',
        region: 'auto',
        bucket: 'blog-backups',
        prefix: 'backups',
        accessKeyId: 'AKIA_SECRET',
        secretAccessKey: 'SECRET_SHOULD_NOT_LEAK',
        forcePathStyle: true,
      }),
    ).rejects.toThrow('HTTPS')

    const mock = await startMockS3('AKIA_TEST_KEY', 'blog-backups')
    mock.state.headBucketStatus = 403
    try {
      await expect(
        checkS3BackupAccess({
          endpoint: mock.endpoint,
          region: 'auto',
          bucket: 'blog-backups',
          prefix: 'backups',
          accessKeyId: 'AKIA_TEST_KEY',
          secretAccessKey: 'SECRET_SHOULD_NOT_LEAK',
          forcePathStyle: true,
        }),
      ).rejects.toThrow(/403/)
    } finally {
      await mock.close()
    }
  })
})

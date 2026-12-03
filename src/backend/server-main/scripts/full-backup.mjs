/**
 * @file full-backup.mjs
 * @description 本机 PostgreSQL 一致性备份与新容器恢复；所有恢复目标新建，绝不覆盖开发数据库。
 */
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, join, dirname, sep } from 'node:path'
import { mkdir, readFile, writeFile, lstat, realpath, copyFile, chmod } from 'node:fs/promises'
import { createReadStream, createWriteStream, constants } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const require = createRequire(import.meta.url)
export const backendRoot = fileURLToPath(new URL('../', import.meta.url))
const repoRoot = resolve(backendRoot, '../../..')
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const identifier = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/
const quote = (name) => `"${name.replaceAll('"', '""')}"`
const digest = async (path) => {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
async function directory(path) {
  const target = resolve(path)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  await mkdir(target, { mode: 0o700 })
  if ((await lstat(target)).isSymbolicLink() || (await realpath(target)) !== target)
    throw new Error('目标目录必须为新建的真实目录')
  return target
}
async function safeFile(root, relative) {
  const target = resolve(root, relative)
  if (!target.startsWith(root + sep)) throw new Error('备份路径越界')
  const stat = await lstat(target)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('备份仅允许普通文件')
  const physical = await realpath(target)
  if (!physical.startsWith(root + sep)) throw new Error('备份文件越界')
  return target
}
function environment(extra = {}) {
  const env = { ...process.env }
  for (const key of Object.keys(env))
    if (/JWT|API_KEY|ACCESS_TOKEN|DEFAULT_PASSWORD|^NOTIFICATION_|BACKUP_TRANSFER_TOKEN|DATABASE_URL/i.test(key))
      delete env[key]
  return { ...env, ...extra }
}
async function command(args, { output, env, input, program = 'docker' } = {}) {
  const child = spawn(program, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: environment(env) })
  let text = ''
  child.stderr.on('data', () => {
    /* 不将数据库行或连接凭据写入操作日志。 */
  })
  const operation =
    ['pg_dump', 'pg_restore', 'psql', 'pg_isready', 'sha256sum'].find((name) => args.includes(name)) || args[0]
  const done = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`${program === 'docker' ? 'Docker ' : ''}${operation} 操作失败（退出码 ${code}）`)),
    )
  })
  const writing = output
    ? pipeline(child.stdout, createWriteStream(output, { flags: 'wx', mode: 0o600 }))
    : new Promise((resolve) => {
        child.stdout.on('data', (data) => {
          text += data.toString()
          if (text.length > 64 * 1024 * 1024) child.kill()
        })
        child.stdout.once('end', resolve)
      })
  if (input) child.stdin.end(input)
  else child.stdin.end()
  await Promise.all([done, writing])
  return text.trim()
}
async function psql(container, database, user, password, sql) {
  return command(
    [
      'exec',
      '-e',
      'PGPASSWORD',
      container,
      'psql',
      '-X',
      '-v',
      'ON_ERROR_STOP=1',
      '-A',
      '-t',
      '-h',
      '127.0.0.1',
      '-U',
      user,
      '-d',
      database,
      '-c',
      sql,
    ],
    { env: { PGPASSWORD: password } },
  )
}
function localConfig(mode = 'docker', overrides = {}) {
  process.chdir(backendRoot)
  require('../dist/config/environment.js').loadLocalEnvironment(backendRoot)
  const url = new URL(overrides.databaseUrl ?? process.env.DATABASE_URL)
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    (mode === 'docker' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw new Error('此维护命令仅处理本机数据库')
  const database = decodeURIComponent(url.pathname.slice(1)),
    user = decodeURIComponent(url.username)
  if (!identifier.test(database) || !identifier.test(user)) throw new Error('数据库或用户名格式不支持')
  return {
    url,
    database,
    user,
    password: decodeURIComponent(url.password),
    media: resolve(overrides.mediaDirectory ?? process.env.MEDIA_DIRECTORY ?? './var/media'),
  }
}
export async function createFullBackup({
  output,
  container = process.env.BACKUP_POSTGRES_CONTAINER || 'tixxin-blog-postgres',
  onSnapshot,
  onProgress = () => {},
  mode = 'docker',
  databaseUrl,
  mediaDirectory,
  recordOperation = false,
} = {}) {
  if (!['docker', 'native'].includes(mode)) throw new Error('备份执行模式不支持')
  if (typeof recordOperation !== 'boolean') throw new Error('备份运行记录选项不合法')
  const source = localConfig(mode, { databaseUrl, mediaDirectory })
  if (!/^[a-zA-Z0-9_.-]+$/.test(container)) throw new Error('容器名称不合法')
  if (mode === 'docker') {
    const ports = JSON.parse(await command(['inspect', '--format', '{{json .NetworkSettings.Ports}}', container]))
    if (!(ports['5432/tcp'] ?? []).some((binding) => Number(binding.HostPort) === Number(source.url.port || 5432)))
      throw new Error('指定容器与本机数据库端口不匹配')
  } else {
    const version = await command(['--version'], { program: 'pg_dump' })
    if (!/PostgreSQL\) 16\./.test(version)) throw new Error('原生备份需要 PostgreSQL 16 的 pg_dump')
  }
  const root = await directory(output || join(repoRoot, '.backups', `backup-${Date.now()}-${randomUUID().slice(0, 8)}`))
  await mkdir(join(root, 'media'), { mode: 0o700 })
  const { MikroORM } = require('@mikro-orm/postgresql')
  const { IsolationLevel } = require('@mikro-orm/core')
  const { mikroOrmOptions } = require('../dist/config/mikro-orm.options.js')
  const orm = await MikroORM.init({ ...mikroOrmOptions, clientUrl: source.url.toString(), debug: false })
  try {
    const manifest = await orm.em.fork().transactional(
      async (em) => {
        await em.execute("set local time zone 'UTC'")
        const [snapshot] = await em.execute(
          "select pg_export_snapshot() as id, current_setting('server_version_num') as version, clock_timestamp() as captured_at",
        )
        if (Math.floor(Number(snapshot.version) / 10000) !== 16) throw new Error('当前维护恢复流程需要 PostgreSQL 16')
        const tables = await em.execute("select tablename from pg_tables where schemaname='public' order by tablename")
        const counts = Object.create(null),
          rowDigests = Object.create(null)
        for (const { tablename } of tables) {
          const [value] = await em.execute(
            `select count(*)::text as count, md5(coalesce(string_agg(md5(row_to_json(t)::text),'' order by md5(row_to_json(t)::text)),'')) as digest from public.${quote(tablename)} t`,
          )
          counts[tablename] = Number(value.count)
          rowDigests[tablename] = value.digest
        }
        const assets = await em.execute(
          'select id,storage_key as key,sha256,byte_size as bytes from media_asset order by id',
        )
        const migrations = await em.execute('select name from mikro_orm_migrations order by id')
        onProgress({ stage: 'database', tables: tables.length })
        await onSnapshot?.()
        await command(
          [
            ...(mode === 'docker' ? ['exec', '-e', 'PGPASSWORD', container, 'pg_dump'] : []),
            '-h',
            mode === 'docker' ? '127.0.0.1' : source.url.hostname.replace(/^\[|\]$/g, ''),
            ...(mode === 'native' ? ['-p', source.url.port || '5432'] : []),
            '-U',
            source.user,
            '-d',
            source.database,
            '--format=custom',
            '--no-owner',
            '--no-privileges',
            `--snapshot=${snapshot.id}`,
          ],
          {
            env: {
              PGPASSWORD: source.password,
              ...(source.url.searchParams.get('sslmode') ? { PGSSLMODE: source.url.searchParams.get('sslmode') } : {}),
            },
            output: join(root, 'database.dump'),
            program: mode === 'docker' ? 'docker' : 'pg_dump',
          },
        )
        const media = []
        for (const asset of assets) {
          if (!uuid.test(asset.id) || asset.key !== `${asset.id}.webp`) throw new Error('媒体记录包含不支持的资源键')
          const original = await safeFile(await realpath(source.media), asset.key)
          if ((await lstat(original)).size !== asset.bytes || (await digest(original)) !== asset.sha256)
            throw new Error(`媒体完整性不符：${asset.id}`)
          const copied = join(root, 'media', asset.key)
          await copyFile(original, copied, constants.COPYFILE_EXCL)
          await chmod(copied, 0o600)
          if ((await digest(copied)) !== asset.sha256) throw new Error('复制后的媒体校验失败')
          media.push({ id: asset.id, key: asset.key, sha256: asset.sha256, bytes: asset.bytes })
          onProgress({ stage: 'media', done: media.length, total: assets.length })
        }
        return {
          format: 'tixxin-full-backup',
          version: 1,
          createdAt: new Date().toISOString(),
          snapshotAt: new Date(snapshot.captured_at).toISOString(),
          postgresMajor: 16,
          sourceDatabase: source.database,
          database: {
            file: 'database.dump',
            sha256: await digest(join(root, 'database.dump')),
            bytes: (await lstat(join(root, 'database.dump'))).size,
          },
          counts,
          rowDigests,
          migrations: migrations.map((item) => item.name),
          media,
        }
      },
      { isolationLevel: IsolationLevel.REPEATABLE_READ },
    )
    await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 })
    if (!recordOperation) return { directory: root, manifest }
    await verifyFullBackup(root)
    // 只登记本次函数刚从已核对来源生成的备份，不接受导入陌生目录进行补登记。
    const operationRecord = await recordManualBackup(orm, root, manifest)
    return { directory: root, manifest, operationRecord }
  } finally {
    await orm.close(true)
  }
}
async function recordManualBackup(orm, root, manifest) {
  try {
    const [tables] = await orm.em
      .fork()
      .execute(
        "select to_regclass('public.operation_control') is not null as control,to_regclass('public.background_task') is not null as tasks",
      )
    if (!tables?.control || !tables.tasks) return { recorded: false, errorCode: 'operation_tables_missing' }
    const manifestSha256 = await digest(join(root, 'manifest.json'))
    const dedupeKey = `manual-backup:${manifestSha256}`
    const result = {
      generated: true,
      integrityVerified: true,
      manual: true,
      directory: root,
      manifestVersion: manifest.version,
      manifestSha256,
      snapshotAt: manifest.snapshotAt,
      databaseBytes: manifest.database.bytes,
      mediaFiles: manifest.media.length,
    }
    // 数据库可能已提交但响应中断；重试使用同一清单键，不重复登记，更不重做备份或发送通知。
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const em = orm.em.fork()
        const [inserted] = await em.execute(
          `insert into background_task
          (id,dedupe_key,kind,state,generation,payload,result,attempts,max_attempts,available_at,started_at,finished_at,created_at)
          select ?,?,'backup','succeeded',generation,'{}'::jsonb,?::jsonb,1,1,now(),?,now(),now()
          from operation_control where id='default' on conflict(dedupe_key) do nothing returning id`,
          [randomUUID(), dedupeKey, JSON.stringify(result), new Date(manifest.snapshotAt)],
        )
        if (inserted) return { recorded: true, taskId: inserted.id }
        const [existing] = await em.execute(
          "select id from background_task where dedupe_key=? and kind='backup' and state='succeeded' and result->>'manifestSha256'=?",
          [dedupeKey, manifestSha256],
        )
        if (existing) return { recorded: true, taskId: existing.id }
        return { recorded: false, errorCode: 'operation_control_missing' }
      } catch {
        if (attempt === 1) return { recorded: false, errorCode: 'operation_record_failed' }
      }
    }
  } catch {
    return { recorded: false, errorCode: 'operation_record_failed' }
  }
}
export async function verifyFullBackup(path) {
  const root = await realpath(resolve(path))
  const manifestPath = await safeFile(root, 'manifest.json')
  if ((await lstat(manifestPath)).size > 64 * 1024 * 1024) throw new Error('备份清单过大')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (
    manifest.format !== 'tixxin-full-backup' ||
    manifest.version !== 1 ||
    manifest.postgresMajor !== 16 ||
    manifest.database?.file !== 'database.dump' ||
    !Array.isArray(manifest.media) ||
    !manifest.counts ||
    typeof manifest.counts !== 'object' ||
    Array.isArray(manifest.counts)
  )
    throw new Error('备份格式或版本不支持')
  if (
    !/^[a-f0-9]{64}$/.test(manifest.database.sha256) ||
    !Number.isSafeInteger(manifest.database.bytes) ||
    manifest.database.bytes < 1
  )
    throw new Error('数据库清单不合法')
  const database = await safeFile(root, 'database.dump')
  if ((await lstat(database)).size !== manifest.database.bytes || (await digest(database)) !== manifest.database.sha256)
    throw new Error('数据库备份校验失败')
  const ids = new Set()
  for (const media of manifest.media) {
    if (
      !uuid.test(media.id) ||
      media.key !== `${media.id}.webp` ||
      ids.has(media.id) ||
      !/^[a-f0-9]{64}$/.test(media.sha256) ||
      !Number.isSafeInteger(media.bytes) ||
      media.bytes < 1
    )
      throw new Error('媒体清单不合法')
    ids.add(media.id)
    const file = await safeFile(root, `media/${media.key}`)
    if ((await lstat(file)).size !== media.bytes || (await digest(file)) !== media.sha256)
      throw new Error(`媒体备份校验失败：${media.id}`)
  }
  for (const [table, count] of Object.entries(manifest.counts))
    if (!identifier.test(table) || !Number.isSafeInteger(count) || count < 0) throw new Error('表计数不合法')
  if (
    Object.hasOwn(manifest.counts, 'media_asset')
      ? manifest.counts.media_asset !== manifest.media.length
      : manifest.media.length !== 0
  )
    throw new Error('媒体清单数量与数据库记录计数不一致')
  return { root, manifest }
}
export async function restoreFullBackup(path, { output } = {}) {
  const { root, manifest } = await verifyFullBackup(path)
  const target = await directory(
    output || join(repoRoot, '.backups', `restored-${Date.now()}-${randomUUID().slice(0, 8)}`),
  )
  const id = randomUUID()
  const container = `tixxin-restore-${id}`
  const volume = `tixxin-restore-data-${id}`
  const user = 'tixxin_restore',
    database = 'tixxin_restore',
    password = randomBytes(32).toString('base64url')
  let createdVolume = false,
    createdContainer = false
  const cleanup = async () => {
    if (createdContainer) {
      const label = await command([
        'inspect',
        '--format',
        '{{index .Config.Labels "tixxin.restore.id"}}',
        container,
      ]).catch(() => '')
      if (label === id) await command(['rm', '-f', container])
    }
    if (createdVolume) {
      const label = await command([
        'volume',
        'inspect',
        '--format',
        '{{index .Labels "tixxin.restore.id"}}',
        volume,
      ]).catch(() => '')
      if (label === id) await command(['volume', 'rm', volume])
    }
  }
  try {
    let image
    for (const candidate of ['postgres:16-alpine', 'postgres:16']) {
      try {
        await command(['image', 'inspect', candidate, '--format', '{{.Id}}'])
        image = candidate
        break
      } catch {
        /* 仅选择已在本机的官方 PostgreSQL 16 镜像。 */
      }
    }
    if (!image) throw new Error('请先准备本机 postgres:16-alpine 或 postgres:16 镜像')
    createdVolume = true
    await command(['volume', 'create', '--label', `tixxin.restore.id=${id}`, volume])
    createdContainer = true
    await command(
      [
        'run',
        '-d',
        '--pull=never',
        '--name',
        container,
        '--label',
        `tixxin.restore.id=${id}`,
        '-e',
        'POSTGRES_PASSWORD',
        '-e',
        `POSTGRES_USER=${user}`,
        '-e',
        `POSTGRES_DB=${database}`,
        '--network',
        'none',
        '-v',
        `${volume}:/var/lib/postgresql/data`,
        image,
      ],
      { env: { POSTGRES_PASSWORD: password } },
    )
    let ready = false
    for (let i = 0; i < 60; i++) {
      try {
        // 官方镜像初始化时先起只监听 socket 的临时服务、随后重启；走 TCP 检查才能等到恢复连接实际使用的正式服务。
        await command(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', user, '-d', database])
        ready = true
        break
      } catch {
        await delay(500)
      }
    }
    if (!ready) throw new Error('隔离恢复数据库未能就绪')
    await command(['cp', join(root, 'database.dump'), `${container}:/tmp/tixxin-restore.dump`])
    const copiedHash = (await command(['exec', container, 'sha256sum', '/tmp/tixxin-restore.dump'])).split(/\s/)[0]
    if (copiedHash !== manifest.database.sha256) throw new Error('容器中的数据库备份校验失败')
    await command(
      [
        'exec',
        '-e',
        'PGPASSWORD',
        container,
        'pg_restore',
        '-h',
        '127.0.0.1',
        '-U',
        user,
        '-d',
        database,
        '--exit-on-error',
        '--single-transaction',
        '--no-owner',
        '--no-privileges',
        '/tmp/tixxin-restore.dump',
      ],
      { env: { PGPASSWORD: password } },
    )
    // 清单也是输入数据；不能以遗漏清单键的方式跳过实际恢复表或运行安全检查。
    const restoredTables = JSON.parse(
      await psql(
        container,
        database,
        user,
        password,
        "select coalesce(json_agg(tablename order by tablename),'[]'::json) from pg_tables where schemaname='public';",
      ),
    )
    if (JSON.stringify(restoredTables.sort()) !== JSON.stringify(Object.keys(manifest.counts).sort()))
      throw new Error('恢复后的实际数据表集合与备份清单不一致')
    const actualTables = new Set(restoredTables)
    const operationTables = ['operation_control', 'background_task', 'owner_notification']
    if (
      operationTables.some((table) => actualTables.has(table)) &&
      !operationTables.every((table) => actualTables.has(table))
    )
      throw new Error('恢复后的运行表集合不完整')
    const counts = Object.create(null)
    for (const [table, expected] of Object.entries(manifest.counts)) {
      counts[table] = Number(
        await psql(container, database, user, password, `select count(*) from public.${quote(table)}`),
      )
      if (counts[table] !== expected) throw new Error(`恢复后表计数不符：${table}`)
      if (!/^[a-f0-9]{32}$/.test(manifest.rowDigests?.[table] ?? '')) throw new Error('缺少表内容摘要')
      const digest = (
        await psql(
          container,
          database,
          user,
          password,
          `set time zone 'UTC'; select md5(coalesce(string_agg(md5(row_to_json(t)::text),'' order by md5(row_to_json(t)::text)),'')) from public.${quote(table)} t`,
        )
      )
        .split('\n')
        .at(-1)
      if (digest !== manifest.rowDigests[table]) throw new Error(`恢复后表内容摘要不符：${table}`)
    }
    const actualMedia = actualTables.has('media_asset')
      ? JSON.parse(
          await psql(
            container,
            database,
            user,
            password,
            "select coalesce(json_agg(json_build_object('id',id::text,'key',storage_key,'sha256',sha256,'bytes',byte_size) order by id),'[]'::json) from media_asset;",
          ),
        )
      : []
    const declaredMedia = new Map(manifest.media.map((item) => [item.id, item]))
    if (
      actualMedia.length !== declaredMedia.size ||
      actualMedia.some((item) => {
        const declared = declaredMedia.get(item.id)
        return (
          !declared || item.key !== declared.key || item.sha256 !== declared.sha256 || item.bytes !== declared.bytes
        )
      })
    )
      throw new Error('恢复后的实际媒体库存与备份清单不一致')
    let galleryIntegrity
    if (Object.hasOwn(manifest.counts, 'gallery_photo')) {
      // 行摘要之外显式核对作品与引用索引，归属账本允许保留已经删除的资源编号。
      const invalid = Number(
        await psql(
          container,
          database,
          user,
          password,
          `
        select
          (select count(*) from gallery_photo g left join media_asset a on a.id=g.media_id where g.media_id is not null and a.id is null)
          + (select count(*) from gallery_photo g where (g.media_id is null) = (nullif(to_jsonb(g)->>'external_url','') is null))
          + (select count(*) from gallery_photo g where g.deleted_at is null and g.media_id is not null and not exists
              (select 1 from media_reference r where r.gallery_photo_id=g.id and r.asset_id=g.media_id and r.kind='gallery' and r.source_key='gallery:'||g.id::text))
          + (select count(*) from media_reference r left join gallery_photo g on g.id=r.gallery_photo_id
              where (r.kind='gallery' or r.gallery_photo_id is not null) and
                (g.id is null or g.deleted_at is not null or g.media_id is null or r.kind<>'gallery' or r.asset_id<>g.media_id or r.source_key<>'gallery:'||g.id::text))
          + (select count(*) from development_fixture where kind='gallery' and (resource_id !~ '^[1-9][0-9]*$' or snapshot_hash !~ '^[a-f0-9]{64}$'))
          + case when exists(select 1 from gallery_settings where id='default') then 0 else 1 end;
      `,
        ),
      )
      if (invalid) throw new Error('恢复后的图库作品、媒体引用、配置或样本归属校验失败')
      galleryIntegrity = {
        photos: counts.gallery_photo,
        settings: counts.gallery_settings,
        mediaReferences: Number(
          await psql(container, database, user, password, "select count(*) from media_reference where kind='gallery'"),
        ),
        fixtures: Number(
          await psql(
            container,
            database,
            user,
            password,
            "select count(*) from development_fixture where kind='gallery'",
          ),
        ),
        verified: true,
      }
    }
    let projectIntegrity
    if (Object.hasOwn(manifest.counts, 'project')) {
      const invalid = Number(
        await psql(
          container,
          database,
          user,
          password,
          `
        select
          (select count(*) from project p left join media_asset a on a.id=p.cover_media_id where p.cover_media_id is not null and a.id is null)
          + (select count(*) from project p where p.deleted_at is null and p.cover_media_id is not null and not exists
              (select 1 from media_reference r where r.project_id=p.id and r.asset_id=p.cover_media_id and r.kind='project' and r.source_key='project:'||p.id::text))
          + (select count(*) from media_reference r left join project p on p.id=r.project_id
              where (r.kind='project' or r.project_id is not null) and
                (p.id is null or p.deleted_at is not null or p.cover_media_id is null or r.kind<>'project' or r.asset_id<>p.cover_media_id or r.source_key<>'project:'||p.id::text))
          + (select count(*) from project where progress not in ('active','dev','archived') or status not in ('draft','published','withdrawn') or revision<0
              or sort_order not between -1000000 and 1000000 or jsonb_typeof(tags)<>'array' or jsonb_typeof(links)<>'array')
          + (select count(*) from development_fixture where kind='project' and (resource_id !~ '^[1-9][0-9]*$' or snapshot_hash !~ '^[a-f0-9]{64}$'));
      `,
        ),
      )
      if (invalid) throw new Error('恢复后的项目进展、发布状态、封面引用或样本归属校验失败')
      projectIntegrity = {
        projects: counts.project,
        withCover: Number(
          await psql(
            container,
            database,
            user,
            password,
            'select count(*) from project where cover_media_id is not null',
          ),
        ),
        mediaReferences: Number(
          await psql(container, database, user, password, "select count(*) from media_reference where kind='project'"),
        ),
        fixtures: Number(
          await psql(
            container,
            database,
            user,
            password,
            "select count(*) from development_fixture where kind='project'",
          ),
        ),
        verified: true,
      }
    }
    let linkIntegrity
    if (Object.hasOwn(manifest.counts, 'friend_link')) {
      const invalid = Number(
        await psql(
          container,
          database,
          user,
          password,
          `
        select
          (select count(*) from friend_link l left join media_asset a on a.id=l.logo_media_id where l.logo_media_id is not null and a.id is null)
          + (select count(*) from friend_link where logo_media_id is not null and logo_url is not null)
          + (select count(*) from friend_link l where l.deleted_at is null and l.logo_media_id is not null and not exists
              (select 1 from media_reference r where r.friend_link_id=l.id and r.asset_id=l.logo_media_id and r.kind='link' and r.source_key='link:'||l.id::text))
          + (select count(*) from media_reference r left join friend_link l on l.id=r.friend_link_id
              where (r.kind='link' or r.friend_link_id is not null) and
                (l.id is null or l.deleted_at is not null or l.logo_media_id is null or r.kind<>'link' or r.asset_id<>l.logo_media_id or r.source_key<>'link:'||l.id::text))
          + (select count(*) from friend_link where status not in ('draft','published','withdrawn') or revision<0 or sort_order not between -1000000 and 1000000)
          + (select count(*) from (select url from friend_link where status='published' and deleted_at is null group by url having count(*)>1) duplicates)
          + (select count(*) from development_fixture where kind='link' and (resource_id !~ '^[1-9][0-9]*$' or snapshot_hash !~ '^[a-f0-9]{64}$'))
          + case when exists(select 1 from link_settings where id='default' and revision>=0 and jsonb_typeof(rules)='array') then 0 else 1 end;
      `,
        ),
      )
      if (invalid) throw new Error('恢复后的友链状态、公开地址唯一性、Logo引用、规则或样本归属校验失败')
      linkIntegrity = {
        links: counts.friend_link,
        settings: counts.link_settings,
        managedLogos: Number(
          await psql(
            container,
            database,
            user,
            password,
            'select count(*) from friend_link where logo_media_id is not null',
          ),
        ),
        externalLogos: Number(
          await psql(
            container,
            database,
            user,
            password,
            'select count(*) from friend_link where logo_url is not null',
          ),
        ),
        mediaReferences: Number(
          await psql(container, database, user, password, "select count(*) from media_reference where kind='link'"),
        ),
        fixtures: Number(
          await psql(container, database, user, password, "select count(*) from development_fixture where kind='link'"),
        ),
        verified: true,
      }
    }
    let promptIntegrity
    if (actualTables.has('image_prompt')) {
      const invalid = Number(
        await psql(
          container,
          database,
          user,
          password,
          `select
            (select count(*) from image_prompt p left join media_asset a on a.id=p.media_id
              where p.media_id is not null and (a.id is null or a.deleted_at is not null))
            + (select count(*) from image_prompt where (media_id is null) = (nullif(external_image_url,'') is null))
            + (select count(*) from image_prompt p where p.media_id is not null and not exists
                (select 1 from media_reference r where r.image_prompt_id=p.id and r.asset_id=p.media_id
                  and r.kind='image-prompt' and r.source_key='image-prompt:'||p.id::text))
            + (select count(*) from media_reference r left join image_prompt p on p.id=r.image_prompt_id
                where (r.kind='image-prompt' or r.image_prompt_id is not null) and
                  (p.id is null or p.media_id is null or r.kind<>'image-prompt' or r.asset_id<>p.media_id
                    or r.source_key<>'image-prompt:'||p.id::text))
            + (select count(*) from image_prompt where status not in ('draft','published') or revision<0
                or jsonb_typeof(tags)<>'array' or btrim(title)='' or btrim(prompt)='')
            + (select count(*) from development_fixture where kind='prompt'
                and (resource_id !~ '^[1-9][0-9]*$' or snapshot_hash !~ '^[a-f0-9]{64}$'));`,
        ),
      )
      if (invalid) throw new Error('恢复后的图片提示词、图片来源、媒体引用或样本归属校验失败')
      promptIntegrity = {
        prompts: counts.image_prompt,
        fixtures: Number(
          await psql(
            container,
            database,
            user,
            password,
            "select count(*) from development_fixture where kind='prompt'",
          ),
        ),
        mediaReferences: Number(
          await psql(
            container,
            database,
            user,
            password,
            "select count(*) from media_reference where kind='image-prompt'",
          ),
        ),
        verified: true,
      }
    }
    let subscriptionIntegrity
    if (actualTables.has('subscription')) {
      const invalid = Number(
        await psql(
          container,
          database,
          user,
          password,
          `select
        (select count(*) from subscription s left join media_asset a on a.id=s.icon_media_id
          where s.icon_media_id is not null and (a.id is null or (s.deleted_at is null and a.deleted_at is not null)))
        + (select count(*) from subscription s where s.deleted_at is null and s.icon_media_id is not null and not exists
          (select 1 from media_reference r where r.subscription_id=s.id and r.asset_id=s.icon_media_id
            and r.kind='subscription' and r.source_key='subscription:'||s.id::text))
        + (select count(*) from media_reference r left join subscription s on s.id=r.subscription_id
          where (r.kind='subscription' or r.subscription_id is not null) and
            (s.id is null or s.deleted_at is not null or s.icon_media_id is null or r.kind<>'subscription'
              or r.asset_id<>s.icon_media_id or r.source_key<>'subscription:'||s.id::text))
        + (select count(*) from subscription where revision<0
          or (request_id is null) <> (request_hash is null)
          or (request_hash is not null and request_hash !~ '^[a-f0-9]{64}$'))
        + (select count(*) from development_fixture where kind='subscription'
          and (resource_id !~ '^[1-9][0-9]*$' or snapshot_hash !~ '^[a-f0-9]{64}$'));`,
        ),
      )
      if (invalid) throw new Error('恢复后的订阅图标引用、提交身份或样本归属校验失败')
      // 全表摘要证明字节一致；再逐批验证每条业务值和完整历史，不能只抽验当前价格。
      const { parsePackageSubscriptions, SUBSCRIPTION_SCHEDULE_VERSION, SUBSCRIPTION_PLAN_VERSION } = require(
        '../dist/modules/backup/content-package-subscriptions.js',
      )
      // 已迁移到含试用到期日与结束日的库按新格式逐条校验；恢复较旧的备份时这两列尚不存在。
      const scheduleColumns =
        (
          await psql(
            container,
            database,
            user,
            password,
            "select count(*) from information_schema.columns where table_schema='public' and table_name='subscription' and column_name in ('trial_end_date','end_date');",
          )
        ).trim() === '2'
      const planColumns =
        (
          await psql(
            container,
            database,
            user,
            password,
            "select count(*) from information_schema.columns where table_schema='public' and table_name='subscription' and column_name in ('paused_periods','plan_name','payment_method');",
          )
        ).trim() === '3'
      const packageVersion = planColumns
        ? SUBSCRIPTION_PLAN_VERSION
        : scheduleColumns
          ? SUBSCRIPTION_SCHEDULE_VERSION
          : SUBSCRIPTION_SCHEDULE_VERSION - 1
      let lastId = 0,
        verifiedRecords = 0,
        historyEvents = 0
      for (;;) {
        const rows = JSON.parse(
          await psql(
            container,
            database,
            user,
            password,
            `select coalesce(json_agg(s),'[]'::json) from (
          select id as "sourceId",created_at as "createdAt",published_at as "publishedAt",deleted_at is not null as deleted,
            json_build_object('name',name,'description',description,'url',url,'platform',platform,'category',category,
              'currency',currency,'amount',amount,'billingCycle',billing_cycle,'startDate',start_date,'nextBillingDate',next_billing_date,${
                scheduleColumns ? "'trialEndDate',trial_end_date,'endDate',end_date," : ''
              }${planColumns ? "'pausedPeriods',paused_periods,'planName',plan_name,'paymentMethod',payment_method," : ''}
              'subscriptionStatus',subscription_status,'notes',notes,'iconMediaId',icon_media_id,'faviconDomain',favicon_domain,
              'priceHistory',price_history,'status',status,'sortOrder',sort_order) as values
          from subscription where id>${lastId} order by id limit 8) s;`,
          ),
        )
        if (!rows.length) break
        try {
          parsePackageSubscriptions(rows, packageVersion)
        } catch {
          throw new Error('恢复后的订阅金额、日期、状态或价格历史校验失败')
        }
        lastId = rows.at(-1).sourceId
        verifiedRecords += rows.length
        historyEvents += rows.reduce((sum, row) => sum + row.values.priceHistory.length, 0)
      }
      if (verifiedRecords !== counts.subscription) throw new Error('恢复后的订阅逐条校验计数不符')
      subscriptionIntegrity = {
        subscriptions: counts.subscription,
        historyEvents,
        mediaReferences: Number(
          await psql(
            container,
            database,
            user,
            password,
            "select count(*) from media_reference where kind='subscription'",
          ),
        ),
        fixtures: Number(
          await psql(
            container,
            database,
            user,
            password,
            "select count(*) from development_fixture where kind='subscription'",
          ),
        ),
        verified: true,
      }
    }
    // 闪念评论审核状态已计入全表行摘要；这里额外核对取值与所属闪念，旧备份没有该列时只报告缺列。
    let flashCommentIntegrity
    if (actualTables.has('flash_comment')) {
      const statusColumn =
        Number(
          await psql(
            container,
            database,
            user,
            password,
            "select count(*) from information_schema.columns where table_schema='public' and table_name='flash_comment' and column_name='status'",
          ),
        ) === 1
      const invalid = Number(
        await psql(
          container,
          database,
          user,
          password,
          `select (select count(*) from flash_comment c left join flash_note n on n.id=c.flash_note_id where n.id is null)${
            statusColumn
              ? " + (select count(*) from flash_comment where status not in ('published','pending','hidden'))"
              : ''
          };`,
        ),
      )
      if (invalid) throw new Error('恢复后的闪念评论审核状态或所属闪念校验失败')
      const statusCount = async (status) =>
        Number(
          await psql(
            container,
            database,
            user,
            password,
            `select count(*) from flash_comment where status='${status}'`,
          ),
        )
      flashCommentIntegrity = {
        comments: counts.flash_comment,
        statusColumn,
        ...(statusColumn
          ? {
              published: await statusCount('published'),
              pending: await statusCount('pending'),
              hidden: await statusCount('hidden'),
            }
          : {}),
        verified: true,
      }
    }
    await mkdir(join(target, 'media'), { mode: 0o700 })
    for (const media of manifest.media) {
      const file = join(target, 'media', media.key)
      await copyFile(await safeFile(root, `media/${media.key}`), file, constants.COPYFILE_EXCL)
      await chmod(file, 0o600)
      if ((await digest(file)) !== media.sha256) throw new Error('恢复媒体校验失败')
    }
    // 完整恢复不能复活备份时的登录授权，旧页面也必须重新读取恢复后的数据。
    await psql(
      container,
      database,
      user,
      password,
      "update admin_user set session_version=session_version+1; update refresh_token set revoked_at=now() where revoked_at is null; update admin_session set revoked_at=now() where revoked_at is null; do $$ begin if to_regclass('public.admin_api_token') is not null then update admin_api_token set revoked_at=now() where revoked_at is null; end if; end $$; update content_context set generation=gen_random_uuid(),require_context=true where id='default';",
    )
    let operationSafety = {
      present: false,
      externalDeliveryPaused: true,
      automaticBackupPaused: true,
      restoredMailTasks: 0,
      interruptedBackupTasks: 0,
      generationRotated: false,
      recoveryRecordId: null,
    }
    if (actualTables.has('operation_control')) {
      const tasks = JSON.parse(
        await psql(
          container,
          database,
          user,
          password,
          `select json_build_object('mail',count(*) filter(where kind='mail' and state in ('queued','retry','running','paused')),'backup',count(*) filter(where kind='backup' and state='running')) from background_task;`,
        ),
      )
      // 原始全表摘要已经通过，此处才轮换运行代次并暂停恢复出来的外部副作用。
      await psql(
        container,
        database,
        user,
        password,
        `begin;
        update operation_control set generation=gen_random_uuid(),external_paused=true,backup_paused=true,revision=revision+1,reason='restored',last_mail_at=null,updated_at=now() where id='default';
        update background_task set state='restored',error_code='restored_delivery_paused',lease_token=null,lease_until=null,finished_at=now() where kind='mail' and state in ('queued','retry','running','paused');
        update background_task set state='failed',error_code='restored_backup_interrupted',lease_token=null,lease_until=null,finished_at=now() where kind='backup' and state='running';
        update background_task set state='restored',error_code='restored_backup_paused',lease_token=null,lease_until=null,finished_at=now() where kind='backup' and state in ('queued','retry','paused');
        commit;`,
      )
      const recoveryRecordId = randomUUID()
      await psql(
        container,
        database,
        user,
        password,
        `insert into background_task
        (id,dedupe_key,kind,state,generation,payload,result,attempts,max_attempts,available_at,started_at,finished_at,created_at)
        select '${recoveryRecordId}','restore:${id}','backup','succeeded',generation,'{}'::jsonb,
          json_build_object('recoveryVerified',true,'sourceManifestVersion',${manifest.version},'mediaFiles',${manifest.media.length},'verifiedTables',${Object.keys(counts).length})::jsonb,
          1,1,now(),now(),now(),now() from operation_control where id='default';`,
      )
      operationSafety = {
        present: true,
        externalDeliveryPaused: true,
        automaticBackupPaused: true,
        restoredMailTasks: tasks.mail,
        interruptedBackupTasks: tasks.backup,
        generationRotated: true,
        recoveryRecordId,
      }
    }
    const connection = {
      databaseUrl: `postgresql://${user}:${password}@127.0.0.1:5432/${database}`,
      mediaDirectory: join(target, 'media'),
      container,
      volume,
      network: 'none',
    }
    await writeFile(join(target, 'connection.json'), JSON.stringify(connection, null, 2), { flag: 'wx', mode: 0o600 })
    const report = {
      restoredAt: new Date().toISOString(),
      source: root,
      container,
      network: 'none',
      counts,
      tableInventoryVerified: true,
      mediaInventoryVerified: true,
      rowDigestsVerified: true,
      galleryIntegrity,
      projectIntegrity,
      linkIntegrity,
      promptIntegrity,
      subscriptionIntegrity,
      flashCommentIntegrity,
      mediaFiles: manifest.media.length,
      revokedRestoredSessions: true,
      requireFreshContentContext: true,
      operationSafety,
      connectionFile: 'connection.json',
    }
    await writeFile(join(target, 'restore-report.json'), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
    return { directory: target, report, connection, cleanup }
  } catch (error) {
    await cleanup().catch(() => undefined)
    throw error
  }
}

export async function verifyRestoredApplication(
  restored,
  image,
  accessSecret = randomBytes(48).toString('hex'),
  oldToken = '',
  credentials = {},
) {
  if (!/^[a-z0-9][a-z0-9./:_-]+$/.test(image)) throw new Error('后端镜像名称不合法')
  const id = randomUUID(),
    container = `tixxin-restore-api-${id}`
  const connection = new URL(restored.connection.databaseUrl)
  const database = connection.pathname.slice(1),
    user = connection.username,
    password = connection.password
  const expected = Number(
    await psql(
      restored.connection.container,
      database,
      user,
      password,
      "select count(*) from post where status='published' and deleted_at is null",
    ),
  )
  const media = JSON.parse(
    await psql(
      restored.connection.container,
      database,
      user,
      password,
      "select coalesce(json_agg(x),'[]'::json) from (select id,sha256 from media_asset where deleted_at is null order by id limit 1) x",
    ),
  )
  const gallery = Object.hasOwn(restored.report.counts, 'gallery_photo')
    ? JSON.parse(
        await psql(
          restored.connection.container,
          database,
          user,
          password,
          `select json_build_object('photos',(select count(*) from gallery_photo where status='published' and deleted_at is null),
            'gear',(select gear from gallery_settings where id='default'),
            'external',coalesce((select json_agg(x) from (select id,to_jsonb(g)->>'external_url' as url,status from gallery_photo g where deleted_at is null and to_jsonb(g)->>'external_url' is not null) x),'[]'::json),
            'photo',(select row_to_json(g) from (select id,title,taken_on as "takenOn",media_id as "mediaId",status,sort_order as "sortOrder",revision
              from gallery_photo where deleted_at is null order by id limit 1) g))`,
        ),
      )
    : null
  const projects = Object.hasOwn(restored.report.counts, 'project')
    ? JSON.parse(
        await psql(
          restored.connection.container,
          database,
          user,
          password,
          `
        with public_projects as (select * from project where status='published' and deleted_at is null),
        tag_counts as (select lower(tag->>'label') as label,count(distinct p.id)::int as count
          from public_projects p cross join lateral jsonb_array_elements(p.tags) tag group by lower(tag->>'label'))
        select json_build_object(
          'total',(select count(*) from project where deleted_at is null),
          'stats',(select json_build_object('projects',count(*),'active',count(*) filter(where progress='active'),
            'dev',count(*) filter(where progress='dev'),'archived',count(*) filter(where progress='archived'),'tags',(select count(*) from tag_counts)) from public_projects),
          'tags',coalesce((select json_agg(t) from tag_counts t),'[]'::json),
          'items',coalesce((select json_agg(p) from (select id,title,md5(description) as "descriptionHash",cover_media_id as "coverMediaId",progress,status,tags,
            (select coalesce(jsonb_agg(jsonb_build_object('kind',link->>'kind','hrefHash',md5(link->>'href')) order by position),'[]'::jsonb)
              from jsonb_array_elements(project.links) with ordinality as entry(link,position)) as links,sort_order as "sortOrder",revision
            from project where deleted_at is null order by id limit 5) p),'[]'::json),
          'deletedIds',coalesce((select json_agg(id) from (select id from project where deleted_at is not null order by id limit 5) p),'[]'::json));
      `,
        ),
      )
    : null
  const friends = Object.hasOwn(restored.report.counts, 'friend_link')
    ? JSON.parse(
        await psql(
          restored.connection.container,
          database,
          user,
          password,
          `
        select json_build_object(
          'total',(select count(*) from friend_link where deleted_at is null),
          'stats',(select json_build_object('links',count(*),'featured',count(*) filter(where is_featured),
            'domains',count(distinct substring(url from '^https?://([^/]+)'))) from friend_link where status='published' and deleted_at is null),
          'rules',(select rules from link_settings where id='default'),
          'items',coalesce((select json_agg(l) from (select id,name,md5(description) as "descriptionHash",md5(url) as "urlHash",
            substring(url from '^https?://([^/]+)') as domain,logo_media_id as "logoMediaId",md5(logo_url) as "logoUrlHash",
            status,is_featured as "isFeatured",sort_order as "sortOrder",revision from friend_link where deleted_at is null order by id limit 8) l),'[]'::json),
          'deletedIds',coalesce((select json_agg(id) from (select id from friend_link where deleted_at is not null order by id limit 5) l),'[]'::json));
      `,
        ),
      )
    : null
  const prompts = Object.hasOwn(restored.report.counts, 'image_prompt')
    ? JSON.parse(
        await psql(
          restored.connection.container,
          database,
          user,
          password,
          `select json_build_object(
            'total',(select count(*) from image_prompt),
            'published',(select count(*) from image_prompt where status='published'),
            'items',coalesce((select json_agg(p) from (
              select id,title,md5(description) as "descriptionHash",md5(prompt) as "promptHash",
                md5(negative_prompt) as "negativePromptHash",model,tags,media_id as "mediaId",
                md5(external_image_url) as "externalImageUrlHash",image_alt as "imageAlt",
                md5(source_url) as "sourceUrlHash",status,revision from image_prompt order by id limit 5
              ) p),'[]'::json));`,
        ),
      )
    : null
  const subscriptions = Object.hasOwn(restored.report.counts, 'subscription')
    ? JSON.parse(
        await psql(
          restored.connection.container,
          database,
          user,
          password,
          `select json_build_object(
      'total',(select count(*) from subscription where deleted_at is null),
      'published',(select count(*) from subscription where status='published' and deleted_at is null),
      'items',coalesce((select json_agg(s) from (select id,name,md5(description) as "descriptionHash",md5(notes) as "notesHash",
        md5(url) as "urlHash",platform,category,currency,amount,billing_cycle as "billingCycle",start_date as "startDate",
        next_billing_date as "nextBillingDate",subscription_status as "subscriptionStatus",icon_media_id as "iconMediaId",
        price_history as "priceHistory",status,sort_order as "sortOrder",revision
        from subscription where deleted_at is null order by id limit 8) s),'[]'::json),
      'deletedIds',coalesce((select json_agg(id) from subscription where deleted_at is not null),'[]'::json));`,
        ),
      )
    : null
  try {
    await command(
      [
        'create',
        '--pull=never',
        '--name',
        container,
        '--label',
        `tixxin.restore.id=${id}`,
        '--network',
        `container:${restored.connection.container}`,
        '--user',
        String(process.getuid?.() ?? 1000),
        '-e',
        'DATABASE_URL',
        '-e',
        'JWT_ACCESS_SECRET',
        '-e',
        'NODE_ENV=production',
        '-e',
        'MEDIA_DIRECTORY=/app/var/media',
        image,
      ],
      { env: { DATABASE_URL: restored.connection.databaseUrl, JWT_ACCESS_SECRET: accessSecret } },
    )
    // 媒体复制到本次专用容器，避免依赖宿主 Docker 文件共享；原恢复目录始终保持不变。
    await command(['cp', '-a', `${restored.connection.mediaDirectory}/.`, `${container}:/app/var/media`])
    await command(['start', container])
    const source = `
      const crypto = require('node:crypto');
      (async()=>{
        // 使用生产限流规则，超过窗口时按真实 Retry-After 等待；仍保留所有业务断言。
        const nativeFetch=globalThis.fetch;
        let throttleRetries=0;
        globalThis.fetch=async(...args)=>{
          const response=await nativeFetch(...args);
          if(response.status!==429)return response;
          const seconds=Number(response.headers.get('retry-after'));
          if(!Number.isInteger(seconds)||seconds<1||seconds>60)throw Error('invalid restore rate-limit retry');
          throttleRetries++;
          await new Promise(resolve=>setTimeout(resolve,seconds*1000+100));
          return nativeFetch(...args);
        };
        const ready=await fetch('http://127.0.0.1:3000/ready'); if(!ready.ok)throw Error('ready');
        const response=await fetch('http://127.0.0.1:3000/api/v1/posts?pageSize=1'); const body=await response.json();
        if(response.status!==200||body.data.total!==${expected})throw Error('posts');
        const media=${JSON.stringify(media)};
        if(media.length){
          const image=await fetch('http://127.0.0.1:3000/api/v1/media/'+media[0].id+'.webp');
          if(!image.ok||crypto.createHash('sha256').update(Buffer.from(await image.arrayBuffer())).digest('hex')!==media[0].sha256)throw Error('media');
        }
        const gallery=${JSON.stringify(gallery)};
        const projects=${JSON.stringify(projects)};
        const friends=${JSON.stringify(friends)};
        const prompts=${JSON.stringify(prompts)};
        const subscriptions=${JSON.stringify(subscriptions)};
        let subscriptionPublicVerified=false,subscriptionAdminVerified=false,subscriptionOldContextRejected=false,subscriptionFreshWriteAllowed=false;
        if(subscriptions){
          const list=await fetch('http://127.0.0.1:3000/api/v1/subscriptions?pageSize=1');
          const values=(await list.json()).data;
          if(!list.ok||values.total!==subscriptions.published||values.items.some(item=>['notes','status','revision','requestId','requestHash'].some(key=>key in item)))throw Error('restored public subscriptions');
          const stats=await fetch('http://127.0.0.1:3000/api/v1/subscriptions/stats');
          if(!stats.ok||(await stats.json()).data.total!==subscriptions.published)throw Error('restored subscription stats');
          for(const expected of subscriptions.items){
            const detail=await fetch('http://127.0.0.1:3000/api/v1/subscriptions/'+expected.id);
            if(expected.status!=='published'){
              if(detail.status!==404)throw Error('restored subscription visibility');
            }else{
              const value=(await detail.json()).data;
              if(!detail.ok||value.amount!==expected.amount||JSON.stringify(value.priceHistory)!==JSON.stringify(expected.priceHistory)||'notes' in value)throw Error('restored subscription history');
            }
          }
          subscriptionPublicVerified=true;
        }
        let promptAdminVerified=false, promptOldContextRejected=false, promptFreshWriteAllowed=false;
        if(prompts){
          const list=await fetch('http://127.0.0.1:3000/api/v1/prompts?pageSize=1');
          const values=(await list.json()).data;
          if(!list.ok||values.total!==prompts.published||values.items.some(item=>'status' in item||'revision' in item||'requestId' in item))throw Error('public prompts');
        }
        let linkMetadataVerified=false, linkAdminVerified=false, linkOldContextRejected=false, linkFreshWriteAllowed=false;
        let projectMetadataVerified=false, projectAdminVerified=false, projectOldContextRejected=false, projectFreshWriteAllowed=false;
        if(gallery){
          const list=await fetch('http://127.0.0.1:3000/api/v1/gallery?pageSize=1');
          if(!list.ok||(await list.json()).data.total!==gallery.photos)throw Error('gallery');
          const metadata=await fetch('http://127.0.0.1:3000/api/v1/gallery/metadata');
          const values=(await metadata.json()).data;
          if(!metadata.ok||values.stats.photos!==gallery.photos||JSON.stringify(values.gear)!==JSON.stringify(gallery.gear))throw Error('gallery settings');
        }
        if(projects){
          const list=await fetch('http://127.0.0.1:3000/api/v1/projects?pageSize=1');
          const values=(await list.json()).data;
          if(!list.ok||values.total!==projects.stats.projects||values.items.some(item=>'stars' in item||'forks' in item))throw Error('projects');
          const metadata=await fetch('http://127.0.0.1:3000/api/v1/projects/metadata');
          const details=(await metadata.json()).data;
          if(!metadata.ok||Object.entries(projects.stats).some(([key,value])=>details.stats[key]!==value))throw Error('project statistics');
          for(const tag of projects.tags){
            const found=details.tags.find(item=>item.label.toLowerCase()===tag.label);
            if(!found||found.count!==tag.count||found.percent!==Math.round(tag.count*100/projects.stats.projects))throw Error('project tags');
          }
          projectMetadataVerified=true;
        }
        if(friends){
          const list=await fetch('http://127.0.0.1:3000/api/v1/links?pageSize=1');
          const values=(await list.json()).data;
          if(!list.ok||values.total!==friends.stats.links||values.items.some(item=>'status' in item||'requestId' in item||'verified' in item))throw Error('public links');
          const metadata=await fetch('http://127.0.0.1:3000/api/v1/links/metadata');
          const details=(await metadata.json()).data;
          if(!metadata.ok||Object.entries(friends.stats).some(([key,value])=>details.stats[key]!==value)||JSON.stringify(details.rules)!==JSON.stringify(friends.rules))throw Error('link metadata');
          linkMetadataVerified=true;
        }
        if(process.env.VERIFY_OLD_ACCESS_TOKEN){
          const denied=await fetch('http://127.0.0.1:3000/api/v1/admin/posts',{headers:{Authorization:'Bearer '+process.env.VERIFY_OLD_ACCESS_TOKEN}});
          if(denied.status!==401)throw Error('old token');
        }
        let freshLoginVerified=false, galleryAdminVerified=false, galleryOldContextRejected=false, galleryFreshWriteAllowed=false, externalGalleryVerified=false;
        if(process.env.VERIFY_RESTORED_USERNAME && process.env.VERIFY_RESTORED_PASSWORD){
          const login=await fetch('http://127.0.0.1:3000/api/v1/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:process.env.VERIFY_RESTORED_USERNAME,password:process.env.VERIFY_RESTORED_PASSWORD})});
          if(!login.ok)throw Error('fresh login');
          const token=(await login.json()).data.accessToken;
          freshLoginVerified=true;
          if(subscriptions){
            const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
            const list=await fetch('http://127.0.0.1:3000/api/v1/admin/subscriptions?pageSize=1',{headers});
            if(!list.ok||(await list.json()).data.total!==subscriptions.total)throw Error('restored subscription count');
            const hash=value=>value===null?null:crypto.createHash('md5').update(value).digest('hex');
            for(const expected of subscriptions.items){
              const response=await fetch('http://127.0.0.1:3000/api/v1/admin/subscriptions/'+expected.id,{headers});
              const current=(await response.json()).data;
              if(!response.ok)throw Error('restored subscription admin');
              const normalized={...current,descriptionHash:hash(current.description),notesHash:hash(current.notes),urlHash:hash(current.url)};
              if(Object.entries(expected).some(([key,value])=>JSON.stringify(normalized[key])!==JSON.stringify(value)))throw Error('restored subscription fields');
            }
            for(const id of subscriptions.deletedIds){
              const response=await fetch('http://127.0.0.1:3000/api/v1/admin/subscriptions/'+id,{headers});
              if(response.status!==404)throw Error('restored deleted subscription');
            }
            subscriptionAdminVerified=true;
            if(subscriptions.items.length){
              const expected=subscriptions.items[0],path='http://127.0.0.1:3000/api/v1/admin/subscriptions/'+expected.id;
              const input=JSON.stringify({revision:expected.revision,name:expected.name});
              const missing=await fetch(path,{method:'PATCH',headers:{...headers,'Content-Type':'application/json'},body:input});
              if(missing.status!==428)throw Error('missing restored subscription context');
              if(process.env.VERIFY_OLD_CONTENT_CONTEXT){
                const stale=await fetch(path,{method:'PATCH',headers:{...headers,'Content-Type':'application/json','X-Content-Context':process.env.VERIFY_OLD_CONTENT_CONTEXT},body:input});
                if(stale.status!==409)throw Error('stale restored subscription context');
                subscriptionOldContextRejected=true;
              }
              const state=await fetch('http://127.0.0.1:3000/api/v1/site');
              const freshContext=state.headers.get('x-content-context');
              if(!freshContext||freshContext===process.env.VERIFY_OLD_CONTENT_CONTEXT)throw Error('restored subscription context generation');
              const saved=await fetch(path,{method:'PATCH',headers:{...headers,'Content-Type':'application/json','X-Content-Context':freshContext},body:input});
              const result=(await saved.json()).data;
              if(!saved.ok||result.revision!==expected.revision+1||JSON.stringify(result.priceHistory)!==JSON.stringify(expected.priceHistory))throw Error('fresh restored subscription write');
              subscriptionFreshWriteAllowed=true;
            }
          }
          if(prompts){
            const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
            const list=await fetch('http://127.0.0.1:3000/api/v1/admin/prompts?pageSize=1',{headers});
            if(!list.ok||(await list.json()).data.total!==prompts.total)throw Error('restored prompt admin count');
            for(const expected of prompts.items){
              const response=await fetch('http://127.0.0.1:3000/api/v1/admin/prompts/'+expected.id,{headers});
              const current=(await response.json()).data;
              if(!response.ok)throw Error('restored prompt admin');
              const hash=value=>value===null?null:crypto.createHash('md5').update(value).digest('hex');
              const normalized={...current,descriptionHash:hash(current.description),promptHash:hash(current.prompt),
                negativePromptHash:hash(current.negativePrompt),sourceUrlHash:hash(current.sourceUrl),externalImageUrlHash:hash(current.externalImageUrl)};
              if(Object.entries(expected).some(([key,value])=>JSON.stringify(normalized[key])!==JSON.stringify(value)))throw Error('restored prompt fields');
              if(current.imageUrl!==(current.mediaId?'/api/v1/media/'+current.mediaId+'.webp':current.externalImageUrl))throw Error('restored prompt image');
              if(expected.status!=='published'){
                const hidden=await fetch('http://127.0.0.1:3000/api/v1/prompts/'+expected.id);
                if(hidden.status!==404)throw Error('restored prompt visibility');
              }
            }
            promptAdminVerified=true;
            if(prompts.items.length){
              const expected=prompts.items[0],path='http://127.0.0.1:3000/api/v1/admin/prompts/'+expected.id;
              const payload=JSON.stringify({revision:expected.revision,title:expected.title});
              const missing=await fetch(path,{method:'PATCH',headers,body:payload});
              if(missing.status!==428)throw Error('missing restored prompt context');
              if(process.env.VERIFY_OLD_CONTENT_CONTEXT){
                const stale=await fetch(path,{method:'PATCH',headers:{...headers,'X-Content-Context':process.env.VERIFY_OLD_CONTENT_CONTEXT},body:payload});
                if(stale.status!==409)throw Error('stale restored prompt context');
                promptOldContextRejected=true;
              }
              const site=await fetch('http://127.0.0.1:3000/api/v1/site');
              const freshContext=site.headers.get('x-content-context');
              if(!freshContext||freshContext===process.env.VERIFY_OLD_CONTENT_CONTEXT)throw Error('restored prompt context generation');
              const saved=await fetch(path,{method:'PATCH',headers:{...headers,'X-Content-Context':freshContext},body:payload});
              if(!saved.ok||(await saved.json()).data.revision!==expected.revision+1)throw Error('fresh restored prompt write');
              promptFreshWriteAllowed=true;
              await new Promise(resolve=>setTimeout(resolve,1100));
            }
          }
          if(gallery?.photo){
            const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
            for(const photo of gallery.external ?? []) {
              const response=await fetch('http://127.0.0.1:3000/api/v1/admin/gallery/'+photo.id,{headers});
              const value=(await response.json()).data;
              if(!response.ok||value.externalUrl!==photo.url||value.mediaId!==null||value.src!==photo.url||value.width!==undefined||value.height!==undefined)throw Error('restored external gallery');
            }
            externalGalleryVerified=!!gallery.external?.length;
            const path='http://127.0.0.1:3000/api/v1/admin/gallery/'+gallery.photo.id;
            const response=await fetch(path,{headers});
            const current=(await response.json()).data;
            if(!response.ok||Object.entries(gallery.photo).some(([key,value])=>current[key]!==value))throw Error('restored gallery admin');
            const settings=await fetch('http://127.0.0.1:3000/api/v1/admin/gallery/settings',{headers});
            if(!settings.ok||JSON.stringify((await settings.json()).data.gear)!==JSON.stringify(gallery.gear))throw Error('restored gallery admin settings');
            galleryAdminVerified=true;
            const payload=JSON.stringify({revision:current.revision,sortOrder:current.sortOrder});
            const missing=await fetch(path,{method:'PATCH',headers,body:payload});
            if(missing.status!==428)throw Error('missing restored context');
            if(process.env.VERIFY_OLD_CONTENT_CONTEXT){
              const stale=await fetch(path,{method:'PATCH',headers:{...headers,'X-Content-Context':process.env.VERIFY_OLD_CONTENT_CONTEXT},body:payload});
              if(stale.status!==409)throw Error('stale restored context');
              galleryOldContextRejected=true;
            }
            const site=await fetch('http://127.0.0.1:3000/api/v1/site');
            const freshContext=site.headers.get('x-content-context');
            if(!freshContext||freshContext===process.env.VERIFY_OLD_CONTENT_CONTEXT)throw Error('restored context generation');
            const saved=await fetch(path,{method:'PATCH',headers:{...headers,'X-Content-Context':freshContext},body:payload});
            if(!saved.ok||(await saved.json()).data.revision!==current.revision+1)throw Error('fresh restored write');
            galleryFreshWriteAllowed=true;
          }
          if(projects){
            const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
            const list=await fetch('http://127.0.0.1:3000/api/v1/admin/projects?pageSize=1',{headers});
            if(!list.ok||(await list.json()).data.total!==projects.total)throw Error('restored project admin count');
            for(const expected of projects.items){
              const response=await fetch('http://127.0.0.1:3000/api/v1/admin/projects/'+expected.id,{headers});
              const current=(await response.json()).data;
              if(!response.ok)throw Error('restored project admin');
              const normalized={...current,descriptionHash:crypto.createHash('md5').update(current.description).digest('hex'),links:current.links.map(({kind,href})=>({kind,hrefHash:crypto.createHash('md5').update(href).digest('hex')}))};
              for(const [key,value] of Object.entries(expected)){
                if(key==='links'){
                  if(JSON.stringify(normalized.links)!==JSON.stringify(value.map(({kind,hrefHash})=>({kind,hrefHash}))))throw Error('restored project links');
                }else if(JSON.stringify(normalized[key])!==JSON.stringify(value))throw Error('restored project '+key);
              }
              if(expected.status!=='published'){
                const hidden=await fetch('http://127.0.0.1:3000/api/v1/projects/'+expected.id);
                if(hidden.status!==404)throw Error('restored project visibility');
              }
            }
            for(const id of projects.deletedIds){
              const hidden=await fetch('http://127.0.0.1:3000/api/v1/admin/projects/'+id,{headers});
              if(hidden.status!==404)throw Error('restored deleted project');
            }
            projectAdminVerified=true;
            if(projects.items.length){
              await new Promise(resolve=>setTimeout(resolve,1100));
              const expected=projects.items[0],path='http://127.0.0.1:3000/api/v1/admin/projects/'+expected.id;
              const payload=JSON.stringify({revision:expected.revision,sortOrder:expected.sortOrder});
              const missing=await fetch(path,{method:'PATCH',headers,body:payload});
              if(missing.status!==428)throw Error('missing restored project context');
              if(process.env.VERIFY_OLD_CONTENT_CONTEXT){
                const stale=await fetch(path,{method:'PATCH',headers:{...headers,'X-Content-Context':process.env.VERIFY_OLD_CONTENT_CONTEXT},body:payload});
                if(stale.status!==409)throw Error('stale restored project context');
                projectOldContextRejected=true;
              }
              const site=await fetch('http://127.0.0.1:3000/api/v1/site');
              const freshContext=site.headers.get('x-content-context');
              if(!freshContext||freshContext===process.env.VERIFY_OLD_CONTENT_CONTEXT)throw Error('restored project context generation');
              const saved=await fetch(path,{method:'PATCH',headers:{...headers,'X-Content-Context':freshContext},body:payload});
              if(!saved.ok||(await saved.json()).data.revision!==expected.revision+1)throw Error('fresh restored project write');
              projectFreshWriteAllowed=true;
            }
          }
          if(friends){
            const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
            const list=await fetch('http://127.0.0.1:3000/api/v1/admin/links?pageSize=1',{headers});
            if(!list.ok||(await list.json()).data.total!==friends.total)throw Error('restored link admin count');
            const settings=await fetch('http://127.0.0.1:3000/api/v1/admin/links/settings',{headers});
            if(!settings.ok||JSON.stringify((await settings.json()).data.rules)!==JSON.stringify(friends.rules))throw Error('restored link rules');
            for(const expected of friends.items){
              const response=await fetch('http://127.0.0.1:3000/api/v1/admin/links/'+expected.id,{headers});
              const current=(await response.json()).data;
              if(!response.ok)throw Error('restored link admin');
              const normalized={...current,descriptionHash:crypto.createHash('md5').update(current.description).digest('hex'),urlHash:crypto.createHash('md5').update(current.url).digest('hex'),logoUrlHash:current.logoUrl?crypto.createHash('md5').update(current.logoUrl).digest('hex'):null};
              if(Object.entries(expected).some(([key,value])=>normalized[key]!==value))throw Error('restored link fields');
              const avatar=expected.logoMediaId?'/api/v1/media/'+expected.logoMediaId+'.webp':current.logoUrl??null;
              if(current.avatar!==avatar)throw Error('restored link logo projection');
              if(expected.status!=='published'){
                const hidden=await fetch('http://127.0.0.1:3000/api/v1/links/'+expected.id);
                if(hidden.status!==404)throw Error('restored link visibility');
              }
            }
            for(const id of friends.deletedIds){
              const hidden=await fetch('http://127.0.0.1:3000/api/v1/admin/links/'+id,{headers});
              if(hidden.status!==404)throw Error('restored deleted link');
            }
            linkAdminVerified=true;
            if(friends.items.length){
              await new Promise(resolve=>setTimeout(resolve,1100));
              const expected=friends.items[0],path='http://127.0.0.1:3000/api/v1/admin/links/'+expected.id;
              const payload=JSON.stringify({revision:expected.revision,sortOrder:expected.sortOrder});
              const missing=await fetch(path,{method:'PATCH',headers,body:payload});
              if(missing.status!==428)throw Error('missing restored link context');
              if(process.env.VERIFY_OLD_CONTENT_CONTEXT){
                const stale=await fetch(path,{method:'PATCH',headers:{...headers,'X-Content-Context':process.env.VERIFY_OLD_CONTENT_CONTEXT},body:payload});
                if(stale.status!==409)throw Error('stale restored link context');
                linkOldContextRejected=true;
              }
              const site=await fetch('http://127.0.0.1:3000/api/v1/site');
              const freshContext=site.headers.get('x-content-context');
              if(!freshContext||freshContext===process.env.VERIFY_OLD_CONTENT_CONTEXT)throw Error('restored link context generation');
              const saved=await fetch(path,{method:'PATCH',headers:{...headers,'X-Content-Context':freshContext},body:payload});
              if(!saved.ok||(await saved.json()).data.revision!==expected.revision+1)throw Error('fresh restored link write');
              linkFreshWriteAllowed=true;
            }
          }
        }
        process.stdout.write(JSON.stringify({ready:true,throttleRetries,publicSubscriptions:subscriptions?.published??null,subscriptionPublicVerified,subscriptionAdminVerified,subscriptionOldContextRejected,subscriptionFreshWriteAllowed,publicPrompts:prompts?.published??null,promptAdminVerified,promptOldContextRejected,promptFreshWriteAllowed,publicPosts:body.data.total,publicGalleryPhotos:gallery?.photos??null,galleryGearVerified:!!gallery,publicProjects:projects?.stats.projects??null,projectMetadataVerified,projectAdminVerified,projectOldContextRejected,projectFreshWriteAllowed,publicLinks:friends?.stats.links??null,linkMetadataVerified,linkAdminVerified,linkOldContextRejected,linkFreshWriteAllowed,mediaVerified:media.length,oldAuthorizationChecked:!!process.env.VERIFY_OLD_ACCESS_TOKEN,oldAuthorizationRejected:process.env.VERIFY_OLD_ACCESS_TOKEN?true:null,freshLoginVerified,galleryAdminVerified,galleryOldContextRejected,galleryFreshWriteAllowed,externalGalleryVerified}));
      })().catch((error)=>process.stdout.write(JSON.stringify({errorStage:error.message})))`
    let ready = false
    for (let i = 0; i < 50; i++) {
      try {
        await command([
          'exec',
          container,
          'node',
          '-e',
          "fetch('http://127.0.0.1:3000/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))",
        ])
        ready = true
        break
      } catch {
        await delay(500)
      }
    }
    if (!ready) throw new Error('恢复后的后端就绪探测未通过')
    // 只重复就绪探测；业务校验只运行一次，防止失败重试意外重复登录或写入。
    const output = await command(
      [
        'exec',
        '-i',
        '-e',
        'VERIFY_OLD_ACCESS_TOKEN',
        '-e',
        'VERIFY_RESTORED_USERNAME',
        '-e',
        'VERIFY_RESTORED_PASSWORD',
        '-e',
        'VERIFY_OLD_CONTENT_CONTEXT',
        container,
        'node',
      ],
      {
        // 验证程序走标准输入，避免字段边界样本超出 Windows 命令行长度。
        input: source,
        env: {
          VERIFY_OLD_ACCESS_TOKEN: oldToken,
          VERIFY_RESTORED_USERNAME: credentials.username ?? '',
          VERIFY_RESTORED_PASSWORD: credentials.password ?? '',
          VERIFY_OLD_CONTENT_CONTEXT: credentials.oldContext ?? '',
        },
      },
    )
    const result = JSON.parse(output)
    if (result.errorStage) throw new Error(`恢复后的后端接口验证未通过：${String(result.errorStage).slice(0, 100)}`)
    return result
  } finally {
    const label = await command([
      'inspect',
      '--format',
      '{{index .Config.Labels "tixxin.restore.id"}}',
      container,
    ]).catch(() => '')
    if (label === id) await command(['rm', '-f', container])
  }
}

async function main() {
  const [action, ...args] = process.argv.slice(2)
  const option = (name) => {
    const index = args.indexOf(name)
    return index >= 0 ? args[index + 1] : undefined
  }
  if (action === 'create') {
    const result = await createFullBackup({
      recordOperation: true,
      output: option('--output'),
      container: option('--container'),
      mode: option('--mode') ?? 'docker',
      onProgress: (value) => {
        if (value.stage === 'database') process.stdout.write('一致快照已固定，正在导出数据库…\n')
        else if (value.done % 25 === 0 || value.done === value.total)
          process.stdout.write(`已复制校验媒体 ${value.done}/${value.total}\n`)
      },
    })
    process.stdout.write(
      `完整备份已生成：${result.directory}\n受管媒体 ${result.manifest.media.length} 个，数据库与文件校验通过\n`,
    )
    process.stdout.write(
      result.operationRecord.recorded
        ? `运行工作台已登记本次手动备份：${result.operationRecord.taskId}\n`
        : `完整备份产物已保留，但运行工作台未确认登记（${result.operationRecord.errorCode}）；未启用任务或修改控制开关。\n`,
    )
  } else if (action === 'verify' && option('--directory')) {
    const result = await verifyFullBackup(option('--directory'))
    process.stdout.write(`校验通过：${result.root}\n`)
  } else if (action === 'restore' && option('--directory')) {
    const result = await restoreFullBackup(option('--directory'), { output: option('--output') })
    process.stdout.write(
      `已恢复到新建隔离容器（无外部网络）：${result.report.container}\n报告与本地连接配置：${result.directory}\n原数据库与媒体目录保留，尚未切换应用连接\n`,
    )
  } else
    throw new Error(
      '用法：full-backup.mjs create [--mode docker|native] [--output 新目录] [--container 本机PG容器] | verify --directory 备份目录 | restore --directory 备份目录 [--output 新目录]',
    )
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  })

/**
 * @file backup-site-rebuild-integration.mjs
 * @description 端到端验证「内容包导出 → Git 内容仓库展开 → 本地 media-add 新增图片与 Markdown 文章 →
 *              一次性空库站点重建（withRepoBackend）→ 公开接口/地址/变体与非空库拦截」。
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { main as repoCli, readRepo } from '../../../../scripts/content-repo/cli.mjs'
import { filesToPack } from '../../../../scripts/content-repo/layout.mjs'
import { writeMarkdown } from '../../../../scripts/content-repo/markdown.mjs'
import { addRepoMedia } from '../../../../scripts/content-repo/media-add.mjs'
import { createBrowserTestApp } from './test-app.mjs'

const rootDir = fileURLToPath(new URL('../../../../', import.meta.url))

// 子进程模式：在独立干净进程内启动一次性仓库后端并核对公开接口、静态路由与图片变体
if (process.env.VERIFY_REPO_DIR) {
  const { withRepoBackend } = await import('../../../../scripts/static/repo-backend.mjs')
  const { createApiReader, staticRoutes } = await import('../../../../scripts/static/routes.mjs')
  const expected = JSON.parse(process.env.VERIFY_EXPECTED_JSON)
  await withRepoBackend(process.env.VERIFY_REPO_DIR, async (rebuiltApi) => {
    const read = createApiReader(rebuiltApi)
    const routes = await staticRoutes(read)
    assert.ok(routes.includes('/articles/git-repo-static-guide'))
    assert.ok(routes.includes('/articles/written-in-git'))
    assert.ok(!routes.includes('/articles/unpublished-draft-note'))
    assert.ok(!routes.includes(`/articles/${expected.draftPostId}`))

    const rebuiltCustom = await read('/posts/by-slug/git-repo-static-guide')
    assert.equal(rebuiltCustom.id, String(expected.customPostId))
    assert.equal(rebuiltCustom.relatedContent.length, 1)
    assert.equal(rebuiltCustom.relatedContent[0].id, expected.projectId)

    const rebuiltGitPost = await read('/posts/by-slug/written-in-git')
    assert.equal(rebuiltGitPost.id, String(expected.newRepoPostId))
    assert.equal(rebuiltGitPost.date, '2026-12-05T06:30:00.000Z')
    assert.equal(rebuiltGitPost.updatedAt, '2026-12-05T06:30:00.000Z')
    assert.equal(rebuiltGitPost.relatedContent.length, 1)
    assert.equal(rebuiltGitPost.relatedContent[0].id, expected.customPostId)

    const draftCheck = await fetch(`${rebuiltApi}/posts/${expected.draftPostId}`)
    assert.equal(draftCheck.status, 404)

    const baseOrigin = rebuiltApi.replace(/\/api\/v1$/, '')
    const originImg = await fetch(`${baseOrigin}${expected.addedMediaUrl}`)
    assert.equal(originImg.status, 200)
    const variantImg = await fetch(`${baseOrigin}/api/v1/media/${expected.addedMediaId}.webp?w=640`)
    assert.equal(variantImg.status, 200)
  })
  process.exit(0)
}

const originalDatabaseUrl = process.env.DATABASE_URL
const fixture = await createBrowserTestApp('http://localhost')
const scratch = mkdtempSync(join(tmpdir(), 'site-rebuild-e2e-'))

try {
  let token = ''
  let writes = 0
  async function request(path, method = 'GET', body) {
    if (method !== 'GET' && ++writes % 6 === 0) await delay(1100)
    const response = await fetch(`${fixture.origin}/api/v1${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Visitor-Id': 'rebuild-e2e-visitor',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: response.status, body: await response.json() }
  }

  const login = await request('/auth/login', 'POST', { username: fixture.username, password: fixture.password })
  assert.equal(login.status, 200)
  token = login.body.data.accessToken

  const upload = new FormData()
  upload.append(
    'file',
    new Blob([Buffer.from(fixture.mediaSample, 'base64')], { type: 'image/png' }),
    'origin-cover.png',
  )
  const mediaRes = await fetch(`${fixture.origin}/api/v1/admin/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: upload,
  })
  assert.equal(mediaRes.status, 201)
  const mediaAsset = (await mediaRes.json()).data

  const projectRes = await request('/admin/projects', 'POST', {
    requestId: '7f111111-2222-4333-8444-555555555555',
    title: 'TixXin 静态构建器',
    description: '仓库为准 CI 静态发布验证项目',
    coverMediaId: mediaAsset.id,
    tags: [{ label: 'Node', color: 'emerald' }],
    links: [{ kind: 'source', href: 'https://github.com/TixXin/TixXinBlog' }],
    progress: 'active',
    status: 'published',
    sortOrder: 1,
  })
  assert.equal(projectRes.status, 201)
  const projectId = projectRes.body.data.id

  const customPostRes = await request('/admin/posts', 'POST', {
    slug: 'git-repo-static-guide',
    title: '从 Git 内容仓库构建静态站',
    summary: '保留原编号与自定义地址',
    cover: `/api/v1/media/${mediaAsset.id}.webp`,
    category: 'tech',
    folder: '工程架构',
    contentRaw: '## 核心思路\n\n一次性空库载入后复用静态构建。',
    readTimeMinutes: 4,
    status: 'published',
    pinned: true,
    tags: ['静态发布'],
    relatedContent: [{ type: 'project', id: projectId }],
  })
  assert.equal(customPostRes.status, 201)
  const customPost = customPostRes.body.data

  const draftPostRes = await request('/admin/posts', 'POST', {
    slug: 'unpublished-draft-note',
    title: '尚未公开的草稿',
    summary: '静态站不应暴露草稿',
    category: 'tech',
    folder: '工程架构',
    contentRaw: '草稿正文',
    readTimeMinutes: 1,
    status: 'draft',
    pinned: false,
    tags: [],
  })
  assert.equal(draftPostRes.status, 201)
  const draftPost = draftPostRes.body.data

  // 1. 导出含媒体的完整内容包并展开为 Git 内容仓库
  const exportedRes = await fetch(`${fixture.origin}/api/v1/admin/backup/export`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mediaIncluded: true }),
  })
  assert.equal(exportedRes.status, 201)
  const packPath = join(scratch, 'exported-pack.json')
  writeFileSync(packPath, Buffer.from(await exportedRes.arrayBuffer()))

  const repoDir = join(scratch, 'content-repo')
  repoCli(['export', '--pack', packPath, '--out', repoDir])

  // 2. 在仓库目录直接用 media-add 登记本地 PNG，并手写一篇新公开 Markdown 文章
  const localPng = join(scratch, 'repo-added.png')
  writeFileSync(
    localPng,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
      'base64',
    ),
  )
  const addedMedia = await addRepoMedia({ dir: repoDir, file: localPng, alt: '仓库直加封面' })
  assert.equal(addedMedia.reused, false)

  const newRepoPostId = Number(customPost.id) + 50
  writeFileSync(
    join(repoDir, 'posts/written-in-git.md'),
    writeMarkdown(
      {
        sourceId: newRepoPostId,
        createdAt: '2026-12-05T06:00:00.000Z',
        publishedAt: '2026-12-05T06:30:00.000Z',
        deleted: false,
        slug: 'written-in-git',
        title: '直接在 Git 仓库编写的文章',
        summary: '验证无需常驻后台即可构建公开页与图片变体',
        cover: addedMedia.url,
        folder: '工程架构',
        category: 'tech',
        readTimeMinutes: 2,
        status: 'published',
        pinned: false,
        tags: ['静态发布'],
        relatedContent: [{ type: 'post', id: Number(customPost.id) }],
      },
      `## Git 写作\n\n![封面](${addedMedia.url})\n`,
    ),
  )
  repoCli(['check', '--dir', repoDir])

  // 3. 非空数据库必须拒绝执行站点重建
  const { executeSiteRebuild } = await import('../dist/modules/backup/site-rebuild.js')
  const validPackBuf = Buffer.from(JSON.stringify(filesToPack(readRepo(repoDir))), 'utf8')
  await assert.rejects(() => executeSiteRebuild(fixture.testOrm.em, null, validPackBuf), /目标数据库非空/)

  // 4. 在独立进程中启动 withRepoBackend，在全新空库重建并校验全部公开接口、静态路由与图片变体
  const childEnv = { ...process.env }
  if (originalDatabaseUrl) childEnv.DATABASE_URL = originalDatabaseUrl
  else delete childEnv.DATABASE_URL
  childEnv.VERIFY_REPO_DIR = repoDir
  childEnv.VERIFY_EXPECTED_JSON = JSON.stringify({
    customPostId: Number(customPost.id),
    draftPostId: Number(draftPost.id),
    projectId,
    newRepoPostId,
    addedMediaUrl: addedMedia.url,
    addedMediaId: addedMedia.item.id,
  })
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
    cwd: rootDir,
    env: childEnv,
    encoding: 'utf8',
  })
  assert.equal(child.status, 0, `子进程校验失败：\n${child.stdout}\n${child.stderr}`)
} finally {
  await fixture.close().catch(() => undefined)
  rmSync(scratch, { recursive: true, force: true })
}

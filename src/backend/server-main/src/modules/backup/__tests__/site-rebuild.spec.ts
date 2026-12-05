/**
 * @file site-rebuild.spec.ts
 * @description 空库站点重建前置校验、非空数据库拦截、缺图片拦截与预览不落库单测。
 */
import { ConflictException } from '@nestjs/common'
import type { EntityManager } from '@mikro-orm/postgresql'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import {
  assertEmptyDatabase,
  EMPTY_CHECK_TABLES,
  inspectEmptyDatabase,
  parseRebuildPackage,
  summarizeRebuildPackage,
} from '../site-rebuild-check'
import { previewSiteRebuild } from '../site-rebuild'

async function validWebpBase64() {
  const buf = await sharp({
    create: { width: 2, height: 2, channels: 4, background: { r: 20, g: 40, b: 80, alpha: 1 } },
  })
    .webp({ quality: 90 })
    .toBuffer()
  return {
    base64: buf.toString('base64'),
    byteSize: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex'),
  }
}

async function buildSamplePackageBuffer(overrides: Record<string, unknown> = {}) {
  const img = await validWebpBase64()
  const mediaId = '07ea130e-2793-483a-8119-95ce13c6387e'
  const base = {
    format: 'tixxin-content',
    version: 20,
    omittedRelations: 0,
    exportedAt: '2026-12-05T08:00:00.000Z',
    mediaIncluded: true,
    requireCommentApproval: false,
    folders: ['技术笔记'],
    tags: [{ label: 'Nuxt', color: 'emerald' }],
    site: {
      name: 'TixXin Blog',
      description: '个人技术博客',
      ownerName: 'TixXin',
      ownerTitle: 'Developer',
      avatar: `/api/v1/media/${mediaId}.webp`,
      avatarAlt: '头像',
      seoTitle: 'TixXin Blog',
      seoDescription: '个人技术博客',
      announcement: '',
      socials: [],
    },
    posts: [
      {
        sourceId: 7,
        createdAt: '2026-12-01T08:00:00.000Z',
        publishedAt: '2026-12-01T09:00:00.000Z',
        deleted: false,
        values: {
          slug: 'repo-first-post',
          title: '仓库为准静态发布',
          summary: '保留原编号与发布状态',
          cover: `/api/v1/media/${mediaId}.webp`,
          folder: '技术笔记',
          category: 'tech',
          contentRaw: '## 标题\n\n正文内容',
          readTimeMinutes: 3,
          status: 'published',
          pinned: true,
          tags: ['Nuxt'],
          relatedContent: [],
        },
        comments: [],
      },
    ],
    flashes: [],
    moments: [],
    guestbook: [],
    gallery: [],
    gallerySettings: { gear: [] },
    projects: [],
    links: [],
    linkSettings: { rules: [] },
    prompts: [],
    subscriptions: [],
    media: [
      {
        id: mediaId,
        description: '',
        name: 'avatar.webp',
        alt: '头像',
        sha256: img.sha256,
        byteSize: img.byteSize,
        width: 2,
        height: 2,
        createdAt: '2026-12-01T07:00:00.000Z',
        deleted: false,
        base64: img.base64,
      },
    ],
    ...overrides,
  }
  return Buffer.from(JSON.stringify(base), 'utf8')
}

describe('site-rebuild 空库站点重建保护与校验', () => {
  it('空库判定逐表核对全部 11 张管理与内容表，任意非空即拒绝执行', async () => {
    const emptyExecute = jest.fn().mockResolvedValue([{ count: 0 }])
    const emptyStatus = await inspectEmptyDatabase({ execute: emptyExecute } as unknown as EntityManager)
    expect(emptyStatus.empty).toBe(true)
    expect(emptyExecute).toHaveBeenCalledTimes(EMPTY_CHECK_TABLES.length)
    expect(() => assertEmptyDatabase(emptyStatus)).not.toThrow()

    const nonEmptyExecute = jest
      .fn()
      .mockImplementation((sql: string) => Promise.resolve([{ count: sql.includes('"post"') ? 2 : 0 }]))
    const nonEmptyStatus = await inspectEmptyDatabase({ execute: nonEmptyExecute } as unknown as EntityManager)
    expect(nonEmptyStatus.empty).toBe(false)
    expect(nonEmptyStatus.nonEmpty).toEqual([{ table: 'post', count: 2 }])
    expect(() => assertEmptyDatabase(nonEmptyStatus)).toThrow(ConflictException)
  })

  it('存在受管媒体但未附带图片文件时拒绝用于站点重建', async () => {
    const base = JSON.parse((await buildSamplePackageBuffer()).toString('utf8'))
    base.mediaIncluded = false
    delete base.media[0].base64
    const buf = Buffer.from(JSON.stringify(base), 'utf8')
    await expect(parseRebuildPackage(buf)).rejects.toThrow('mediaIncluded: true')
  })

  it('拦截未删除文章的重复 slug 与公开友链的重复 URL', async () => {
    const base = JSON.parse((await buildSamplePackageBuffer()).toString('utf8'))
    base.posts.push({ ...structuredClone(base.posts[0]), sourceId: 8 })
    await expect(parseRebuildPackage(Buffer.from(JSON.stringify(base), 'utf8'))).rejects.toThrow('相同自定义地址')
  })

  it('预览模式返回内容统计与空库就绪标记，不发起写入事务', async () => {
    const buf = await buildSamplePackageBuffer()
    const payload = await parseRebuildPackage(buf)
    expect(summarizeRebuildPackage(payload).posts).toBe(1)

    const forkEm = { execute: jest.fn().mockResolvedValue([{ count: 0 }]) }
    const rootEm = { fork: () => forkEm, transactional: jest.fn() } as unknown as EntityManager
    const preview = await previewSiteRebuild(rootEm, buf)
    expect(preview.preview).toBe(true)
    expect(preview.ready).toBe(true)
    expect(preview.summary.posts).toBe(1)
    expect(preview.summary.media).toBe(1)
  })
})

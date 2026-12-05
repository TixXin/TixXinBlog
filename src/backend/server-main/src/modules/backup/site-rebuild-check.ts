/**
 * @file site-rebuild-check.ts
 * @description 仅限空库的站点重建前置检查、内容包唯一性校验与 PostgreSQL 自增序列同步。
 */
import type { EntityManager } from '@mikro-orm/postgresql'
import { BadRequestException, ConflictException } from '@nestjs/common'
import type { ContentPackage } from './content-package'
import { parseContentPackage } from './content-package'

export const EMPTY_CHECK_TABLES = [
  'admin_user',
  'post',
  'flash_note',
  'moment',
  'guestbook_message',
  'gallery_photo',
  'project',
  'friend_link',
  'image_prompt',
  'subscription',
  'media_asset',
] as const

export const SERIAL_TABLES = [
  'post',
  'post_revision',
  'comment',
  'guestbook_message',
  'gallery_photo',
  'project',
  'friend_link',
  'image_prompt',
  'subscription',
  'post_tag',
] as const

export interface EmptyDatabaseStatus {
  empty: boolean
  nonEmpty: { table: string; count: number }[]
}

export interface SiteRebuildSummary {
  version: number
  exportedAt: string
  posts: number
  flashes: number
  moments: number
  guestbook: number
  gallery: number
  projects: number
  links: number
  prompts: number
  subscriptions: number
  media: number
  comments: number
}

export async function inspectEmptyDatabase(em: EntityManager): Promise<EmptyDatabaseStatus> {
  const nonEmpty: { table: string; count: number }[] = []
  for (const table of EMPTY_CHECK_TABLES) {
    const rows = await em.execute<{ count: number }[]>(`select count(*)::int as count from "${table}"`)
    const count = rows[0]?.count ?? 0
    if (count > 0) nonEmpty.push({ table, count })
  }
  return { empty: nonEmpty.length === 0, nonEmpty }
}

export function assertEmptyDatabase(status: EmptyDatabaseStatus): void {
  if (status.empty) return
  const detail = status.nonEmpty.map((item) => `${item.table}(${item.count})`).join(', ')
  throw new ConflictException(`目标数据库非空（${detail}），站点重建仅允许在全新空库执行`)
}

function assertUniqueSourceIds<T extends { sourceId: number | string }>(items: T[], domain: string): void {
  const seen = new Set<number | string>()
  for (const item of items) {
    if (seen.has(item.sourceId)) throw new BadRequestException(`${domain} 存在重复的 sourceId：${item.sourceId}`)
    seen.add(item.sourceId)
  }
}

function assertUniquePublicKeys(payload: ContentPackage): void {
  const slugs = new Set<string>()
  for (const post of payload.posts) {
    if (post.deleted || !post.values.slug) continue
    if (slugs.has(post.values.slug))
      throw new BadRequestException(`内容包中多篇未删除文章使用了相同自定义地址：${post.values.slug}`)
    slugs.add(post.values.slug)
  }
  const urls = new Set<string>()
  for (const link of payload.links) {
    if (link.deleted || link.values.status !== 'published') continue
    if (urls.has(link.values.url))
      throw new BadRequestException(`内容包中多条公开友链使用了相同地址：${link.values.url}`)
    urls.add(link.values.url)
  }
  const pinnedCount = payload.guestbook.filter(
    (msg) => !msg.deleted && msg.status === 'published' && msg.isPinned,
  ).length
  if (pinnedCount > 1) throw new BadRequestException('内容包中至多允许一条公开置顶留言')
}

export async function parseRebuildPackage(buffer: Buffer): Promise<ContentPackage> {
  const payload = await parseContentPackage(buffer)
  if (payload.media.length > 0 && !payload.mediaIncluded)
    throw new BadRequestException('站点重建要求内容包附带全部受管图片原文件（mediaIncluded: true）')
  assertUniqueSourceIds(payload.posts, 'posts')
  assertUniqueSourceIds(payload.flashes, 'flashes')
  assertUniqueSourceIds(payload.moments, 'moments')
  assertUniqueSourceIds(payload.guestbook, 'guestbook')
  assertUniqueSourceIds(payload.gallery, 'gallery')
  assertUniqueSourceIds(payload.projects, 'projects')
  assertUniqueSourceIds(payload.links, 'links')
  assertUniqueSourceIds(payload.prompts, 'prompts')
  assertUniqueSourceIds(payload.subscriptions, 'subscriptions')
  assertUniquePublicKeys(payload)
  return payload
}

export function summarizeRebuildPackage(payload: ContentPackage): SiteRebuildSummary {
  const comments =
    payload.posts.reduce((sum, item) => sum + item.comments.length, 0) +
    payload.flashes.reduce((sum, item) => sum + item.comments.length, 0) +
    payload.moments.reduce((sum, item) => sum + item.comments.filter((c) => !c.deleted).length, 0)
  return {
    version: payload.version,
    exportedAt: payload.exportedAt,
    posts: payload.posts.length,
    flashes: payload.flashes.length,
    moments: payload.moments.length,
    guestbook: payload.guestbook.length,
    gallery: payload.gallery.length,
    projects: payload.projects.length,
    links: payload.links.length,
    prompts: payload.prompts.length,
    subscriptions: payload.subscriptions.length,
    media: payload.media.length,
    comments,
  }
}

export async function syncRebuildSequences(em: EntityManager): Promise<void> {
  for (const table of SERIAL_TABLES) {
    await em.execute(
      `select setval(pg_get_serial_sequence('"${table}"', 'id'), coalesce((select max(id) from "${table}"), 1), (select count(*) > 0 from "${table}"))`,
    )
  }
}

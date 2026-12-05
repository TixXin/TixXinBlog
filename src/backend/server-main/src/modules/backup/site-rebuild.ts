/**
 * @file site-rebuild.ts
 * @description 仅限空库的「站点重建」维护操作（不暴露 HTTP 路由）：完整保留来源编号、发布状态、时间、地址与关联关系。
 */
import { IsolationLevel } from '@mikro-orm/core'
import type { EntityManager } from '@mikro-orm/postgresql'
import type { MediaStorage } from '../media/media-storage'
import {
  assertEmptyDatabase,
  inspectEmptyDatabase,
  parseRebuildPackage,
  summarizeRebuildPackage,
  syncRebuildSequences,
  type EmptyDatabaseStatus,
  type SiteRebuildSummary,
} from './site-rebuild-check'
import {
  rebuildLinksAndPrompts,
  rebuildRelations,
  rebuildSettings,
  rebuildShowcaseItems,
  rebuildSubscriptions,
} from './site-rebuild-showcase'
import { rebuildGuestbook, rebuildMoments } from './site-rebuild-moments'
import { rebuildFlashes, rebuildMediaAndTaxonomies, rebuildPosts } from './site-rebuild-social'

export interface SiteRebuildPreviewResult {
  preview: true
  database: EmptyDatabaseStatus
  ready: boolean
  summary: SiteRebuildSummary
}

export interface SiteRebuildApplyResult {
  preview: false
  applied: true
  relationsApplied: number
  filesWritten: number
  summary: SiteRebuildSummary
}

export async function previewSiteRebuild(em: EntityManager, buffer: Buffer): Promise<SiteRebuildPreviewResult> {
  const payload = await parseRebuildPackage(buffer)
  const database = await inspectEmptyDatabase(em.fork())
  return {
    preview: true,
    database,
    ready: database.empty,
    summary: summarizeRebuildPackage(payload),
  }
}

export async function executeSiteRebuild(
  em: EntityManager,
  storage: MediaStorage,
  buffer: Buffer,
): Promise<SiteRebuildApplyResult> {
  const payload = await parseRebuildPackage(buffer)
  const summary = summarizeRebuildPackage(payload)
  const written: string[] = []
  try {
    const relationsApplied = await em.fork().transactional(
      async (tx) => {
        await tx.execute('select pg_advisory_xact_lock(742916)')
        assertEmptyDatabase(await inspectEmptyDatabase(tx))
        await rebuildMediaAndTaxonomies(tx, storage, payload, written)
        await rebuildPosts(tx, payload)
        await rebuildFlashes(tx, payload)
        await rebuildMoments(tx, payload)
        await rebuildGuestbook(tx, payload)
        await rebuildShowcaseItems(tx, payload)
        await rebuildLinksAndPrompts(tx, payload)
        await rebuildSubscriptions(tx, payload)
        const relations = await rebuildRelations(tx, payload)
        await rebuildSettings(tx, payload)
        await syncRebuildSequences(tx)
        return relations
      },
      { isolationLevel: IsolationLevel.REPEATABLE_READ },
    )
    return {
      preview: false,
      applied: true,
      relationsApplied,
      filesWritten: written.length,
      summary,
    }
  } catch (error) {
    for (const key of written) await storage.remove(key).catch(() => undefined)
    throw error
  }
}

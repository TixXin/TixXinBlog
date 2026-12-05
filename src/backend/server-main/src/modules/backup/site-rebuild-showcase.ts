/**
 * @file site-rebuild-showcase.ts
 * @description 空库站点重建：图库、项目、友链、提示词、平台订阅、跨内容关联与站点全局设置写入。
 */
import type { EntityManager } from '@mikro-orm/postgresql'
import type { ContentRelation } from '../../common/types/content-relation'
import { CommentPolicy } from '../../entities/comment-policy.entity'
import { FriendLink } from '../../entities/friend-link.entity'
import { GalleryPhoto } from '../../entities/gallery-photo.entity'
import { GallerySettings } from '../../entities/gallery-settings.entity'
import { ImagePrompt } from '../../entities/image-prompt.entity'
import { LinkSettings } from '../../entities/link-settings.entity'
import { MediaAsset } from '../../entities/media-asset.entity'
import { Post } from '../../entities/post.entity'
import { PostRevision } from '../../entities/post-revision.entity'
import { Project } from '../../entities/project.entity'
import { SiteSettings, SiteSettingsRevision } from '../../entities/site-settings.entity'
import { Subscription } from '../../entities/subscription.entity'
import { mediaUrl, synchronizeMediaReferences } from '../media/media-references'
import { siteImageValues } from '../site/about-settings'
import { validateSiteExtras, withPresenceDefaults } from '../site/site-settings.service'
import type { ContentPackage } from './content-package'

export async function rebuildShowcaseItems(em: EntityManager, payload: ContentPackage): Promise<void> {
  for (const source of payload.gallery) {
    const { mediaId, ...values } = source.values
    const createdAt = new Date(source.createdAt)
    const photo = em.create(GalleryPhoto, {
      ...values,
      id: source.sourceId,
      relatedContent: [],
      media: mediaId ? em.getReference(MediaAsset, mediaId) : null,
      createdAt,
      updatedAt: createdAt,
      publishedAt: source.publishedAt ? new Date(source.publishedAt) : null,
      deletedAt: source.deleted ? createdAt : null,
    })
    await em.flush()
    if (!source.deleted) {
      await synchronizeMediaReferences(em, `gallery:${photo.id}`, 'gallery', mediaId ? [mediaUrl(mediaId)] : [], {
        galleryPhoto: photo,
      })
    }
  }
  for (const source of payload.projects) {
    const { coverMediaId, ...values } = source.values
    const createdAt = new Date(source.createdAt)
    const project = em.create(Project, {
      ...values,
      id: source.sourceId,
      relatedContent: [],
      coverMedia: coverMediaId ? em.getReference(MediaAsset, coverMediaId) : null,
      createdAt,
      updatedAt: createdAt,
      publishedAt: source.publishedAt ? new Date(source.publishedAt) : null,
      deletedAt: source.deleted ? createdAt : null,
    })
    await em.flush()
    if (!source.deleted) {
      await synchronizeMediaReferences(
        em,
        `project:${project.id}`,
        'project',
        coverMediaId ? [mediaUrl(coverMediaId)] : [],
        { project },
      )
    }
  }
}

export async function rebuildLinksAndPrompts(em: EntityManager, payload: ContentPackage): Promise<void> {
  for (const source of payload.links) {
    const { logoMediaId, ...values } = source.values
    const createdAt = new Date(source.createdAt)
    const link = em.create(FriendLink, {
      ...values,
      id: source.sourceId,
      logoMedia: logoMediaId ? em.getReference(MediaAsset, logoMediaId) : null,
      createdAt,
      updatedAt: createdAt,
      publishedAt: source.publishedAt ? new Date(source.publishedAt) : null,
      deletedAt: source.deleted ? createdAt : null,
    })
    await em.flush()
    if (!source.deleted) {
      await synchronizeMediaReferences(em, `link:${link.id}`, 'link', logoMediaId ? [mediaUrl(logoMediaId)] : [], {
        friendLink: link,
      })
    }
  }
  for (const source of payload.prompts) {
    const { mediaId, ...values } = source.values
    const createdAt = new Date(source.createdAt)
    const prompt = em.create(ImagePrompt, {
      ...values,
      id: source.sourceId,
      media: mediaId ? em.getReference(MediaAsset, mediaId) : null,
      createdAt,
      updatedAt: createdAt,
      publishedAt: source.publishedAt ? new Date(source.publishedAt) : null,
    })
    await em.flush()
    await synchronizeMediaReferences(
      em,
      `image-prompt:${prompt.id}`,
      'image-prompt',
      mediaId ? [mediaUrl(mediaId)] : [],
      { imagePrompt: prompt },
    )
  }
}

export async function rebuildSubscriptions(em: EntityManager, payload: ContentPackage): Promise<void> {
  for (const source of payload.subscriptions) {
    const { iconMediaId, ...values } = source.values
    const createdAt = new Date(source.createdAt)
    const sub = em.create(Subscription, {
      ...values,
      id: source.sourceId,
      priceHistory: structuredClone(values.priceHistory),
      pausedPeriods: structuredClone(values.pausedPeriods ?? []),
      iconMedia: iconMediaId ? em.getReference(MediaAsset, iconMediaId) : null,
      createdAt,
      updatedAt: createdAt,
      publishedAt: source.publishedAt ? new Date(source.publishedAt) : null,
      deletedAt: source.deleted ? createdAt : null,
    })
    await em.flush()
    if (!source.deleted) {
      await synchronizeMediaReferences(
        em,
        `subscription:${sub.id}`,
        'subscription',
        iconMediaId ? [mediaUrl(iconMediaId)] : [],
        { subscription: sub },
      )
    }
  }
}

export async function rebuildRelations(em: EntityManager, payload: ContentPackage): Promise<number> {
  const validPost = new Set(payload.posts.filter((p) => !p.deleted).map((p) => p.sourceId))
  const validProject = new Set(payload.projects.filter((p) => !p.deleted).map((p) => p.sourceId))
  const validGallery = new Set(payload.gallery.filter((g) => !g.deleted).map((g) => g.sourceId))
  const keep = (list: ContentRelation[] | undefined, selfType: ContentRelation['type'], selfId: number) =>
    (list ?? []).filter((rel) => {
      if (rel.type === selfType && rel.id === selfId) return false
      if (rel.type === 'post') return validPost.has(rel.id)
      if (rel.type === 'project') return validProject.has(rel.id)
      return validGallery.has(rel.id)
    })

  let applied = 0
  for (const source of payload.posts) {
    const related = keep(source.values.relatedContent, 'post', source.sourceId)
    if (!related.length) continue
    applied += related.length
    const post = await em.findOneOrFail(Post, { id: source.sourceId })
    post.relatedContent = related
    const rev = await em.findOneOrFail(PostRevision, { post, revision: 1 })
    rev.snapshot = { ...rev.snapshot, relatedContent: related }
  }
  for (const source of payload.projects) {
    const related = keep(source.values.relatedContent, 'project', source.sourceId)
    if (!related.length) continue
    applied += related.length
    const project = await em.findOneOrFail(Project, { id: source.sourceId })
    project.relatedContent = related
  }
  for (const source of payload.gallery) {
    const related = keep(source.values.relatedContent, 'gallery', source.sourceId)
    if (!related.length) continue
    applied += related.length
    const photo = await em.findOneOrFail(GalleryPhoto, { id: source.sourceId })
    photo.relatedContent = related
  }
  await em.flush()
  return applied
}

async function rebuildSiteSettings(em: EntityManager, payload: ContentPackage, exportedAt: Date): Promise<void> {
  const extras = validateSiteExtras(payload.site)
  const siteValues = withPresenceDefaults({
    ...payload.site,
    navigation: extras.navigation,
    footerLinks: extras.footerLinks,
    quotes: extras.quotes,
    icpNumber: extras.icpNumber,
    icpUrl: extras.icpUrl,
    copyright: extras.copyright,
    announcementUpdatedAt: payload.site.announcement ? payload.exportedAt : '',
  })
  const existingSite = await em.findOne(SiteSettings, { id: 'default' })
  const siteSettings =
    existingSite ?? em.create(SiteSettings, { id: 'default', revision: 0, values: siteValues, updatedAt: exportedAt })
  siteSettings.values = siteValues
  siteSettings.revision += 1
  siteSettings.updatedAt = exportedAt
  const existingRevRow = await em.findOne(SiteSettingsRevision, { revision: siteSettings.revision })
  if (existingRevRow) {
    existingRevRow.values = siteValues
    existingRevRow.reason = '站点重建'
    existingRevRow.createdAt = exportedAt
  } else {
    em.create(SiteSettingsRevision, {
      revision: siteSettings.revision,
      values: siteValues,
      reason: '站点重建',
      createdAt: exportedAt,
    })
  }
  await em.flush()
  await synchronizeMediaReferences(em, 'site:default', 'site', siteImageValues(siteValues), {})
}

export async function rebuildSettings(em: EntityManager, payload: ContentPackage): Promise<void> {
  const exportedAt = new Date(payload.exportedAt)
  await rebuildSiteSettings(em, payload, exportedAt)
  const policy = await em.findOne(CommentPolicy, { id: 'default' })
  if (policy) {
    policy.requireApproval = payload.requireCommentApproval
    policy.revision += 1
    policy.updatedAt = exportedAt
  } else {
    em.create(CommentPolicy, {
      id: 'default',
      requireApproval: payload.requireCommentApproval,
      revision: 1,
      updatedAt: exportedAt,
    })
  }
  if (payload.gallerySettings) {
    const gallery = await em.findOne(GallerySettings, { id: 'default' })
    if (gallery) {
      gallery.gear = payload.gallerySettings.gear
      gallery.revision += 1
      gallery.updatedAt = exportedAt
    } else {
      em.create(GallerySettings, {
        id: 'default',
        gear: payload.gallerySettings.gear,
        revision: 1,
        updatedAt: exportedAt,
      })
    }
  }
  if (payload.linkSettings) {
    const links = await em.findOne(LinkSettings, { id: 'default' })
    if (links) {
      links.rules = payload.linkSettings.rules
      links.revision += 1
      links.updatedAt = exportedAt
    } else {
      em.create(LinkSettings, {
        id: 'default',
        rules: payload.linkSettings.rules,
        applicationsEnabled: false,
        revision: 1,
        updatedAt: exportedAt,
      })
    }
  }
  await em.flush()
}

<!--
  @file StickyHeader.vue
  @description 文章详情页粘性顶栏：返回、标题与元信息
  @author TixXin
  @since 2026-03-20
-->

<template>
  <header class="article-sticky-header">
    <div class="article-sticky-header__inner">
      <button type="button" class="article-sticky-header__back" @click="handleBack">
        <Icon name="lucide:arrow-left" size="12" />
        <span>{{ $t('article.stickyHeader.back') }}</span>
      </button>
      <h1 class="article-sticky-header__title">{{ title }}</h1>
      <div class="article-sticky-header__meta">
        <span class="article-sticky-header__meta-item">
          <Icon name="lucide:calendar" size="12" />
          {{ date }}
        </span>
        <span class="article-sticky-header__meta-item">
          <Icon name="lucide:folder" size="12" />
          {{ category }}
        </span>
        <span class="article-sticky-header__meta-item">
          <Icon name="lucide:clock" size="12" />
          {{ formatReadTime(readTime, $t) }}
        </span>
      </div>
    </div>
  </header>
</template>

<script setup lang="ts">
defineProps<{
  title: string
  category: string
  date: string
  readTime: string
}>()

const router = useRouter()

// 返回上一页：若存在 SPA history 则返回上一条，否则 fallback 到首页
function handleBack() {
  if (typeof window !== 'undefined' && window.history.state?.back) {
    router.back()
  } else {
    router.push('/')
  }
}
</script>

<style lang="scss" scoped>
.article-sticky-header {
  position: sticky;
  top: 0;
  z-index: 20;
  padding: 0 2rem;
  background: var(--surface-1-alpha-90);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--border-soft);
  transition: $transition-colors;
  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
  @media (max-width: #{$breakpoint-sm - 1px}) {
    position: relative;
    padding: 0 1rem;
  }
}

.article-sticky-header__inner {
  padding: 0.85rem 0 1rem;
}

.article-sticky-header__back {
  min-height: 44px;
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0;
  font-size: 0.78rem;
  color: var(--text-soft);
  background: none;
  border: none;
  cursor: var(--interaction-cursor, pointer);
  margin-bottom: 0.35rem;
  transition: $transition-fast;
  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }

  &:hover {
    color: var(--text-main);
  }
}

.article-sticky-header__title {
  font-family: inherit;
  font-size: clamp(1.3rem, 1.9vw, 1.72rem);
  font-weight: 750;
  letter-spacing: -0.02em;
  color: var(--text-main);
  line-height: 1.32;
  margin: 0;
  overflow-wrap: anywhere;
}

.article-sticky-header__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem 0.9rem;
  margin-top: 0.6rem;
  font-size: 0.78rem;
  color: var(--text-soft);
  font-variant-numeric: tabular-nums;
}

.article-sticky-header__meta-item {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;

  &:nth-child(2) {
    padding: 0.14rem 0.55rem;
    border-radius: $radius-full;
    background: var(--accent-soft);
    color: var(--accent-text);
    font-weight: 500;
  }
}
</style>

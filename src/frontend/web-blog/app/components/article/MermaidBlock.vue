<!--
  @file MermaidBlock.vue
  @description 客户端 Mermaid 图表交互块：按需渲染跟随明暗与站点主题的 SVG，支持图表/源码切换、点击放大预览与源码复制
-->
<template>
  <Teleport :to="actionsTarget">
    <div class="mermaid-actions">
      <button
        v-if="!failed"
        type="button"
        class="mermaid-action-btn"
        :aria-pressed="showSource"
        @click="showSource = !showSource"
      >
        <Icon :name="showSource ? 'lucide:workflow' : 'lucide:code-2'" size="14" aria-hidden="true" />
        <span>{{
          showSource ? $t('article.markdown.mermaid.viewDiagram') : $t('article.markdown.mermaid.viewSource')
        }}</span>
      </button>
      <button
        v-if="svg && !showSource && !failed"
        type="button"
        class="mermaid-action-btn"
        :aria-label="$t('article.markdown.mermaid.zoom')"
        @click="zoomOpen = true"
      >
        <Icon name="lucide:maximize-2" size="14" aria-hidden="true" />
        <span>{{ $t('article.markdown.mermaid.zoom') }}</span>
      </button>
      <ArticleCodeCopyButton :code="code" />
    </div>
  </Teleport>

  <Teleport :to="stageTarget">
    <div v-if="!showSource" class="mermaid-canvas">
      <p v-if="rendering && !svg" class="mermaid-status" role="status">
        <Icon name="lucide:loader-circle" size="16" class="mermaid-status__spin" aria-hidden="true" />
        <span>{{ $t('article.markdown.mermaid.loading') }}</span>
      </p>
      <p v-else-if="failed" class="mermaid-status mermaid-status--error" role="status">
        <Icon name="lucide:triangle-alert" size="16" aria-hidden="true" />
        <span>{{ $t('article.markdown.mermaid.renderFailed') }}</span>
      </p>
      <button
        v-else-if="svg"
        type="button"
        class="mermaid-svg-trigger"
        :aria-label="$t('article.markdown.mermaid.zoom')"
        @click="zoomOpen = true"
      >
        <!-- eslint-disable-next-line vue/no-v-html -- SVG 经 Mermaid strict 模式与 DOMPurify 净化 -->
        <span class="mermaid-svg" v-html="svg" />
      </button>
    </div>
  </Teleport>

  <Teleport to="body">
    <div
      v-if="zoomOpen && svg"
      class="mermaid-modal"
      role="dialog"
      aria-modal="true"
      :aria-label="$t('article.markdown.mermaid.zoomTitle')"
      @click.self="zoomOpen = false"
    >
      <div class="mermaid-modal__panel">
        <div class="mermaid-modal__bar">
          <span class="mermaid-modal__title">
            <Icon name="lucide:workflow" size="15" aria-hidden="true" />
            <span>{{ title || $t('article.markdown.mermaid.zoomTitle') }}</span>
          </span>
          <button
            type="button"
            class="mermaid-modal__close"
            :aria-label="$t('article.markdown.mermaid.closeZoom')"
            @click="zoomOpen = false"
          >
            <Icon name="lucide:x" size="16" aria-hidden="true" />
          </button>
        </div>
        <div class="mermaid-modal__body">
          <!-- eslint-disable-next-line vue/no-v-html -- SVG 经 Mermaid strict 模式与 DOMPurify 净化 -->
          <div class="mermaid-modal__svg" v-html="svg" />
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { renderMermaidSvg } from '~/utils/renderMermaid'

const props = defineProps<{
  code: string
  title?: string
  actionsTarget: HTMLElement
  stageTarget: HTMLElement
  sourceEl: HTMLElement | null
}>()

const svg = ref('')
const rendering = ref(false)
const failed = ref(false)
const showSource = ref(false)
const zoomOpen = ref(false)

let renderTicket = 0
async function draw() {
  const ticket = ++renderTicket
  rendering.value = true
  try {
    const output = await renderMermaidSvg(props.code)
    if (ticket !== renderTicket) return
    svg.value = output
    failed.value = false
  } catch {
    if (ticket !== renderTicket) return
    svg.value = ''
    failed.value = true
  } finally {
    if (ticket === renderTicket) rendering.value = false
  }
}

function toggleSourceHidden(el: HTMLElement | null, hidden: boolean) {
  if (el) el.toggleAttribute('hidden', hidden)
}

function syncSourceVisibility() {
  const shouldShowSource = showSource.value || failed.value || (!svg.value && !rendering.value)
  toggleSourceHidden(props.sourceEl, !shouldShowSource)
}

watch([showSource, failed, svg, rendering], syncSourceVisibility, { immediate: true })
watch(() => props.code, draw)

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && zoomOpen.value) zoomOpen.value = false
}

let observer: MutationObserver | null = null
let themeSignature = ''
function currentThemeSignature() {
  const root = document.documentElement
  return `${root.classList.contains('dark') ? 'dark' : 'light'}:${root.getAttribute('data-theme') ?? ''}`
}

onMounted(() => {
  themeSignature = currentThemeSignature()
  void draw()
  observer = new MutationObserver(() => {
    const next = currentThemeSignature()
    if (next !== themeSignature) {
      themeSignature = next
      void draw()
    }
  })
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] })
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('keydown', onKeydown)
  toggleSourceHidden(props.sourceEl, false)
})
</script>

<style scoped lang="scss">
.mermaid-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}

.mermaid-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  min-height: 2rem;
  padding: 0 0.55rem;
  border: 0;
  border-radius: 0.45rem;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 0.75rem;
  font-weight: 500;
  cursor: pointer;
  transition: $transition-fast;

  &:hover {
    background: var(--surface-2);
    color: var(--text-main);
  }

  &[aria-pressed='true'] {
    background: var(--accent-soft);
    color: var(--accent-text);
  }

  &:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
}

.mermaid-canvas {
  display: flex;
  justify-content: center;
  padding: 1.25rem 1rem;
  overflow-x: auto;
}

.mermaid-status {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  margin: 0;
  padding: 0.5rem 0.75rem;
  font-size: 0.8125rem;
  color: var(--text-muted);

  &--error {
    color: var(--warning-text);
  }
}

.mermaid-status__spin {
  animation: mermaid-spin 1s linear infinite;
}

@keyframes mermaid-spin {
  to {
    transform: rotate(360deg);
  }
}

.mermaid-svg-trigger {
  display: block;
  width: 100%;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: zoom-in;
  border-radius: 0.5rem;

  &:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
  }
}

.mermaid-svg {
  display: block;
  width: 100%;

  :deep(svg) {
    display: block;
    width: 100%;
    max-width: 100%;
    height: auto;
    margin-inline: auto;
  }
}

.mermaid-modal {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1.5rem;
  background: var(--overlay-bg);
  backdrop-filter: blur(8px);
}

.mermaid-modal__panel {
  display: flex;
  flex-direction: column;
  width: min(92vw, 76rem);
  max-height: 88vh;
  border: 1px solid var(--border);
  border-radius: $radius-lg;
  background: var(--surface-1);
  box-shadow: var(--shadow-card-hover);
  overflow: hidden;
}

.mermaid-modal__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.75rem 1.25rem;
  border-bottom: 1px solid var(--border);
  background: var(--surface-2);
}

.mermaid-modal__title {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--text-main);
}

.mermaid-modal__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 2rem;
  height: 2rem;
  border: 1px solid var(--border);
  border-radius: $radius-sm;
  background: var(--surface-1);
  color: var(--text-muted);
  cursor: pointer;
  transition: $transition-fast;

  &:hover {
    color: var(--text-main);
    border-color: var(--border-hover);
  }
}

.mermaid-modal__body {
  flex: 1;
  min-height: 0;
  padding: 1.5rem;
  overflow: auto;
}

.mermaid-modal__svg {
  display: flex;
  justify-content: center;

  :deep(svg) {
    min-width: min(100%, 46rem);
    max-width: none;
    height: auto;
  }
}
</style>

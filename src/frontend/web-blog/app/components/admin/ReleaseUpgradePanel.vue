<!--
  @file ReleaseUpgradePanel.vue
  @description 后台一键升级面板：管理员密码二次确认、升级阶段进度、重启重连提示与日志尾部展示
-->
<template>
  <section v-if="pendingTarget || showStatus" class="upgrade-panel" aria-live="polite">
    <form v-if="pendingTarget" class="upgrade-panel__confirm" @submit.prevent="onSubmit">
      <p class="upgrade-panel__headline">
        <Icon name="lucide:shield-check" size="15" aria-hidden="true" />
        {{ $t('admin-media.release.webUpgrade.confirmTitle', { version: pendingTarget.version }) }}
      </p>
      <p class="upgrade-panel__hint">
        {{
          pendingTarget.migration
            ? $t('admin-media.release.webUpgrade.confirmHintMigration')
            : $t('admin-media.release.webUpgrade.confirmHint')
        }}
      </p>
      <label class="upgrade-panel__field">
        <span>{{ $t('admin-media.release.webUpgrade.passwordLabel') }}</span>
        <input
          v-model="password"
          type="password"
          autocomplete="current-password"
          required
          minlength="6"
          :disabled="submitting"
          :placeholder="$t('admin-media.release.webUpgrade.passwordPlaceholder')"
        />
      </label>
      <p v-if="submitError" class="upgrade-panel__error" role="alert">{{ submitError }}</p>
      <div class="upgrade-panel__actions">
        <button type="submit" class="upgrade-panel__primary" :disabled="submitting || password.length < 6">
          {{
            submitting
              ? $t('admin-media.release.webUpgrade.submitting')
              : $t('admin-media.release.webUpgrade.confirmButton', { version: pendingTarget.version })
          }}
        </button>
        <button type="button" :disabled="submitting" @click="onCancel">
          {{ $t('admin-media.release.webUpgrade.cancel') }}
        </button>
      </div>
    </form>

    <div
      v-else-if="status && showStatus"
      class="upgrade-panel__status"
      :class="`upgrade-panel__status--${status.state}`"
    >
      <div class="upgrade-panel__status-head">
        <strong>{{ statusHeadline }}</strong>
        <span v-if="status.targetVersion" class="upgrade-panel__versions">
          v{{ status.fromVersion }} → v{{ status.targetVersion }}
        </span>
      </div>
      <p v-if="reconnecting && !timedOut" class="upgrade-panel__hint">
        {{ $t('admin-media.release.webUpgrade.reconnecting') }}
      </p>
      <p v-else-if="timedOut" class="upgrade-panel__error" role="alert">
        {{ $t('admin-media.release.webUpgrade.timedOut') }}
      </p>
      <p v-else-if="status.state === 'queued' || status.state === 'running'" class="upgrade-panel__hint">
        {{ $t('admin-media.release.webUpgrade.stageLabel', { stage: stageText }) }}
      </p>
      <p v-else-if="status.state === 'failed' && status.error" class="upgrade-panel__error" role="alert">
        {{ status.error }}
      </p>
      <div v-if="status.state === 'succeeded'" class="upgrade-panel__actions">
        <button type="button" class="upgrade-panel__primary" @click="reloadPage">
          <Icon name="lucide:refresh-cw" size="14" aria-hidden="true" />
          {{ $t('admin-media.release.webUpgrade.reload') }}
        </button>
      </div>
      <details v-if="status.logTail" class="upgrade-panel__logs">
        <summary>{{ $t('admin-media.release.webUpgrade.viewLogs') }}</summary>
        <pre>{{ status.logTail }}</pre>
      </details>
    </div>
  </section>
</template>

<script setup lang="ts">
import type { ReleaseItem, WebUpgradeStatus } from '~/features/release/types'

const props = defineProps<{
  status: WebUpgradeStatus | null
  pendingTarget: ReleaseItem | null
  submitting: boolean
  reconnecting: boolean
  timedOut: boolean
  submitError: string
}>()

const emit = defineEmits<{
  confirm: [payload: { version: string; password: string }]
  cancel: []
}>()

const { t } = useI18n()
const password = ref('')

watch(
  () => props.pendingTarget?.version,
  () => {
    password.value = ''
  },
)

const showStatus = computed(() => {
  const state = props.status?.state
  return state === 'queued' || state === 'running' || state === 'succeeded' || state === 'failed'
})

const knownStages = [
  'queued',
  'validating',
  'backup',
  'downloading',
  'pulling-images',
  'migrating',
  'starting-application',
  'checking-entry',
  'ready',
]
const stageText = computed(() => {
  const stage = props.status?.stage ?? 'queued'
  return knownStages.includes(stage) ? t(`admin-media.release.webUpgrade.stage.${stage}`) : stage
})

const statusHeadline = computed(() => {
  const state = props.status?.state ?? 'idle'
  return t(`admin-media.release.webUpgrade.state.${state}`)
})

function onSubmit() {
  if (!props.pendingTarget || password.value.length < 6) return
  const currentPassword = password.value
  password.value = ''
  emit('confirm', { version: props.pendingTarget.version, password: currentPassword })
}

function onCancel() {
  password.value = ''
  emit('cancel')
}

function reloadPage() {
  window.location.reload()
}
</script>

<style scoped lang="scss">
.upgrade-panel {
  border: 1px solid var(--border-soft);
  border-radius: $radius-md;
  background: var(--surface-2);
  padding: 0.75rem 0.875rem;
  font-size: 0.8125rem;
}
.upgrade-panel__headline {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  margin: 0 0 0.375rem;
  font-weight: 600;
  color: var(--text-main);
}
.upgrade-panel__hint {
  margin: 0 0 0.625rem;
  color: var(--text-muted);
  line-height: 1.5;
}
.upgrade-panel__field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin-bottom: 0.625rem;
  span {
    color: var(--text-muted);
    font-weight: 500;
  }
  input {
    min-height: 2.25rem;
    padding: 0.375rem 0.625rem;
    border: 1px solid var(--border-soft);
    border-radius: 0.45rem;
    background: var(--surface-1);
    color: var(--text-main);
  }
}
.upgrade-panel__error {
  margin: 0 0 0.625rem;
  color: var(--danger-text, #dc2626);
  line-height: 1.5;
}
.upgrade-panel__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  button {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    min-height: 2.125rem;
    padding: 0.375rem 0.75rem;
    border: 1px solid var(--border-soft);
    border-radius: 0.45rem;
    background: var(--surface-1);
    color: var(--text-main);
    font-size: 0.8125rem;
    cursor: var(--interaction-cursor, pointer);
    &:disabled {
      opacity: 0.6;
      cursor: default;
    }
  }
  .upgrade-panel__primary {
    border-color: var(--accent);
    background: var(--accent);
    color: #fff;
  }
}
.upgrade-panel__status-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.375rem;
}
.upgrade-panel__versions {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.75rem;
  color: var(--text-muted);
}
.upgrade-panel__logs {
  margin-top: 0.5rem;
  summary {
    cursor: var(--interaction-cursor, pointer);
    color: var(--text-muted);
  }
  pre {
    margin: 0.5rem 0 0;
    padding: 0.5rem 0.625rem;
    max-height: 10rem;
    overflow: auto;
    border-radius: 0.4rem;
    background: var(--surface-1);
    font-size: 0.75rem;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
  }
}
</style>

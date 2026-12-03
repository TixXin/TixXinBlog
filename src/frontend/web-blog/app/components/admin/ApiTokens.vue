<!--
  @file ApiTokens.vue
  @description 管理员个人访问令牌（PAT）管理区块：最小权限创建、一次性明文展示与一键吊销。
-->
<template>
  <section class="api-tokens" :aria-label="t('admin-system.apiTokens.label')">
    <h2>{{ t('admin-system.apiTokens.title') }}</h2>
    <p>{{ t('admin-system.apiTokens.intro') }}</p>

    <div v-if="createdToken" class="api-tokens__reveal" role="status">
      <p class="api-tokens__reveal-title">
        <Icon name="lucide:key-round" aria-hidden="true" />
        {{ t('admin-system.apiTokens.onceWarning', { name: createdToken.name }) }}
      </p>
      <div class="api-tokens__reveal-row">
        <code>{{ createdToken.token }}</code>
        <button type="button" @click="copyToken">{{ t('admin-system.apiTokens.copy') }}</button>
        <button type="button" @click="$emit('clear-created')">{{ t('admin-system.apiTokens.dismiss') }}</button>
      </div>
    </div>

    <form class="api-tokens__form" @submit.prevent="submitCreate">
      <fieldset :disabled="pending || disabled">
        <label>
          {{ t('admin-system.apiTokens.nameLabel') }}
          <input
            v-model="name"
            type="text"
            maxlength="80"
            :placeholder="t('admin-system.apiTokens.namePlaceholder')"
            required
          />
        </label>

        <label>
          {{ t('admin-system.apiTokens.expiryLabel') }}
          <select v-model="expiryOption">
            <option value="30">{{ t('admin-system.apiTokens.expiryDays', { days: 30 }) }}</option>
            <option value="90">{{ t('admin-system.apiTokens.expiryDays', { days: 90 }) }}</option>
            <option value="180">{{ t('admin-system.apiTokens.expiryDays', { days: 180 }) }}</option>
            <option value="365">{{ t('admin-system.apiTokens.expiryDays', { days: 365 }) }}</option>
            <option value="never">{{ t('admin-system.apiTokens.expiryNever') }}</option>
          </select>
        </label>

        <div class="api-tokens__scopes">
          <div class="api-tokens__scopes-head">
            <span>{{ t('admin-system.apiTokens.scopesLabel') }}</span>
            <button type="button" @click="applyDraftPreset">
              {{ t('admin-system.apiTokens.draftPreset') }}
            </button>
          </div>
          <div class="api-tokens__scopes-grid">
            <label v-for="scope in API_TOKEN_SCOPES" :key="scope" class="api-tokens__scope-item">
              <input v-model="selectedScopes" type="checkbox" :value="scope" />
              <span>{{ scope }}</span>
            </label>
          </div>
        </div>

        <p v-if="formError" role="alert">{{ formError }}</p>
        <div class="api-tokens__actions">
          <button type="submit">
            {{ pending ? t('admin-system.apiTokens.creating') : t('admin-system.apiTokens.create') }}
          </button>
          <button type="button" :disabled="pending || disabled" @click="$emit('load')">
            {{ t('admin-system.apiTokens.refresh') }}
          </button>
        </div>
      </fieldset>
    </form>

    <p v-if="error" role="alert">{{ error }}</p>

    <ul v-if="items?.length" class="api-tokens__list">
      <li v-for="item in items" :key="item.id" :data-token-id="item.id">
        <div class="api-tokens__item-head">
          <h3>{{ item.name }}</h3>
          <span class="api-tokens__badge" :data-status="item.status">
            {{ t(`admin-system.apiTokens.status.${item.status}`) }}
          </span>
        </div>
        <p class="api-tokens__meta">
          <code>{{ item.prefix }}…</code> ·
          {{ t('admin-system.apiTokens.createdAt', { time: formatTime(item.createdAt) }) }}
        </p>
        <p class="api-tokens__meta">
          {{
            item.lastUsedAt
              ? t('admin-system.apiTokens.lastUsedAt', { time: formatTime(item.lastUsedAt) })
              : t('admin-system.apiTokens.neverUsed')
          }}
          ·
          {{
            item.expiresAt
              ? t('admin-system.apiTokens.expiresAt', { time: formatTime(item.expiresAt) })
              : t('admin-system.apiTokens.expiryNever')
          }}
        </p>
        <p class="api-tokens__scope-tags">
          <code v-for="scope in item.scopes" :key="scope">{{ scope }}</code>
        </p>
        <button
          v-if="item.status !== 'revoked'"
          type="button"
          :disabled="pending || disabled"
          @click="$emit('revoke', item)"
        >
          {{ t('admin-system.apiTokens.revoke') }}
        </button>
      </li>
    </ul>
    <p v-else-if="!pending && !error">{{ t('admin-system.apiTokens.empty') }}</p>
  </section>
</template>

<script setup lang="ts">
import {
  API_TOKEN_SCOPES,
  DRAFT_ONLY_TOKEN_SCOPES,
  type AdminApiTokenItem,
  type ApiTokenScope,
  type CreatedApiTokenResult,
} from '~/features/auth/apiTokenTypes'

const props = defineProps<{
  items: AdminApiTokenItem[]
  pending: boolean
  error: string
  disabled: boolean
  createdToken: CreatedApiTokenResult | null
}>()

const emit = defineEmits<{
  load: []
  create: [payload: { name: string; scopes: ApiTokenScope[]; expiresInDays: number | null }]
  revoke: [item: AdminApiTokenItem]
  'clear-created': []
}>()

const { t } = useI18n()
const toast = useToast()
const name = ref('')
const expiryOption = ref('90')
const selectedScopes = ref<ApiTokenScope[]>([...DRAFT_ONLY_TOKEN_SCOPES])
const formError = ref('')

function applyDraftPreset() {
  selectedScopes.value = [...DRAFT_ONLY_TOKEN_SCOPES]
  formError.value = ''
}

function submitCreate() {
  formError.value = ''
  const trimmed = name.value.trim()
  if (!trimmed) {
    formError.value = t('admin-system.apiTokens.nameRequired')
    return
  }
  if (!selectedScopes.value.length) {
    formError.value = t('admin-system.apiTokens.scopesRequired')
    return
  }
  const expiresInDays = expiryOption.value === 'never' ? null : Number(expiryOption.value)
  emit('create', { name: trimmed, scopes: [...selectedScopes.value], expiresInDays })
  name.value = ''
}

async function copyToken() {
  if (!props.createdToken) return
  try {
    await navigator.clipboard.writeText(props.createdToken.token)
    toast.success(t('admin-system.apiTokens.copied'))
  } catch {
    toast.error(t('admin-system.apiTokens.copyFailed'))
  }
}

function formatTime(value: string) {
  return formatDateTime(value, { hour12: false })
}
</script>

<style scoped>
.api-tokens {
  min-width: 0;
  margin-top: 2rem;
  overflow-wrap: anywhere;
}
h2 {
  font-size: 1.2rem;
  font-weight: 600;
}
h3 {
  font-weight: 600;
}
p {
  margin-block: 0.65rem;
  color: var(--text-muted);
}
.api-tokens__form,
.api-tokens__reveal {
  padding: 1.25rem;
  margin-block: 1rem;
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  background: var(--surface-2);
}
.api-tokens__reveal-title {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-weight: 600;
  color: var(--text);
}
.api-tokens__reveal-row,
.api-tokens__actions,
.api-tokens__scopes-head,
.api-tokens__item-head,
.api-tokens__scope-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.api-tokens__item-head {
  justify-content: space-between;
}
fieldset {
  display: grid;
  min-width: 0;
  gap: 0.9rem;
  padding: 0;
  border: 0;
}
label {
  display: grid;
  min-width: 0;
  gap: 0.4rem;
}
.api-tokens__scopes-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(175px, 1fr));
  gap: 0.45rem;
  margin-top: 0.5rem;
}
.api-tokens__scope-item {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.9rem;
}
.api-tokens__list {
  padding: 0;
  list-style: none;
}
.api-tokens__list li {
  padding: 1rem;
  margin-block: 0.85rem;
  border: 1px solid var(--border);
  border-radius: 0.75rem;
}
.api-tokens__badge {
  font-size: 0.8rem;
  padding: 0.15rem 0.55rem;
  border-radius: 999px;
  border: 1px solid var(--border);
}
.api-tokens__scope-tags code {
  font-size: 0.8rem;
  padding: 0.1rem 0.4rem;
  border-radius: 0.35rem;
  background: var(--surface-2);
}
</style>

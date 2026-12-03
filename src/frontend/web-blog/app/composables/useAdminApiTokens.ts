/**
 * @file useAdminApiTokens.ts
 * @description 管理员个人访问令牌（PAT）的查询、签发与吊销组合函数；明文令牌仅在创建当次暂存于内存，离开页面即清空。
 */
import type { AdminApiTokenItem, ApiTokenScope, CreatedApiTokenResult } from '~/features/auth/apiTokenTypes'

type CreateTokenPayload = { name: string; scopes: ApiTokenScope[]; expiresInDays: number | null }

export function useAdminApiTokens() {
  const api = useAdminApi()
  const toast = useToast()
  const t = currentTranslate()
  const items = ref<AdminApiTokenItem[]>([])
  const pending = ref(false)
  const error = ref('')
  const createdToken = ref<CreatedApiTokenResult | null>(null)

  async function run<T>(task: () => Promise<T>, onError: (cause: unknown) => string): Promise<T | null> {
    if (pending.value) return null
    pending.value = true
    error.value = ''
    try {
      return await task()
    } catch (cause) {
      error.value = onError(cause)
      return null
    } finally {
      pending.value = false
    }
  }

  async function load() {
    const res = await run(
      () => api<{ items?: AdminApiTokenItem[] }>('/admin/auth/tokens'),
      () => t('admin-system.apiTokens.loadFailed'),
    )
    if (Array.isArray(res?.items)) items.value = res.items
  }

  async function create(payload: CreateTokenPayload) {
    const res = await run(
      () => api<CreatedApiTokenResult>('/admin/auth/tokens', { method: 'POST', body: payload }),
      (cause) => apiErrorMessage(cause, 'admin-system.apiTokens.createFailed'),
    )
    if (!res) return false
    createdToken.value = res
    toast.success(t('admin-system.apiTokens.created'))
    await load()
    return true
  }

  async function revoke(item: AdminApiTokenItem) {
    if (pending.value || item.status === 'revoked') return
    if (!window.confirm(t('admin-system.apiTokens.confirmRevoke', { name: item.name }))) return
    const ok = await run(
      async () => {
        await api(`/admin/auth/tokens/${item.id}`, { method: 'DELETE' })
        if (createdToken.value?.id === item.id) createdToken.value = null
        toast.success(t('admin-system.apiTokens.revoked'))
        return true
      },
      () => t('admin-system.apiTokens.revokeFailed'),
    )
    if (ok) await load()
  }

  return { items, pending, error, createdToken, load, create, revoke, clearCreated: () => (createdToken.value = null) }
}

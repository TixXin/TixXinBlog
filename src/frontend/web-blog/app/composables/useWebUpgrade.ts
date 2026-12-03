/**
 * @file useWebUpgrade.ts
 * @description 后台一键升级状态读取、密码触发与重启窗口容错轮询；容器重启短暂 502/断网不误报失败
 */
import type { WebUpgradeStatus } from '~/features/release/types'

const POLL_INTERVAL_MS = 2500
const MAX_RECONNECT_MS = 300_000

interface TriggerResponse {
  requestId: string
  state: 'queued'
  fromVersion: string
  targetVersion: string
  requestedAt: string
}

function isTransientRestartError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return true
  const status =
    (error as { statusCode?: number; status?: number; response?: { status?: number } }).statusCode ??
    (error as { status?: number }).status ??
    (error as { response?: { status?: number } }).response?.status
  return status === undefined || status === 0 || status === 502 || status === 503 || status === 504
}

function extractErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    const data = (error as { data?: { message?: string | string[] }; message?: string }).data
    if (typeof data?.message === 'string' && data.message.trim()) return data.message
    if (Array.isArray(data?.message) && data.message[0]) return String(data.message[0])
    const msg = (error as { message?: string }).message
    if (typeof msg === 'string' && msg.trim()) return msg
  }
  return fallback
}

function buildQueuedStatus(created: TriggerResponse, lastSucceededAt: string | null): WebUpgradeStatus {
  return {
    enabled: true,
    currentVersion: created.fromVersion,
    state: 'queued',
    stage: 'queued',
    requestId: created.requestId,
    fromVersion: created.fromVersion,
    targetVersion: created.targetVersion,
    startedAt: created.requestedAt,
    updatedAt: created.requestedAt,
    finishedAt: null,
    lastSucceededAt,
    exitCode: null,
    cooldownRemainingSeconds: 0,
    error: null,
    logTail: '',
  }
}

async function probeReleaseHeader(target: Ref<string | null>) {
  try {
    const response = await fetch('/api/v1/ready', { cache: 'no-store' })
    const release = response.headers.get('x-tixxin-release')
    if (release) target.value = release
  } catch {
    /* 重启窗口期间网络断连属于预期行为。 */
  }
}

interface UpgradeRefs {
  status: Ref<WebUpgradeStatus | null>
  reconnecting: Ref<boolean>
  timedOut: Ref<boolean>
  detectedRelease: Ref<string | null>
}

function createUpgradePoller(
  api: ReturnType<typeof useAdminApi>,
  refs: UpgradeRefs,
  config: { pollInterval: number; maxReconnect: number; isAlive: () => boolean },
) {
  let timer: ReturnType<typeof setInterval> | null = null
  let disconnectedSince: number | null = null
  const stop = () => {
    if (!timer) return
    clearInterval(timer)
    timer = null
  }
  const resetDisconnect = () => {
    refs.reconnecting.value = false
    refs.timedOut.value = false
    disconnectedSince = null
  }
  const pollOnce = async () => {
    if (!config.isAlive()) return
    try {
      const next = await api<WebUpgradeStatus>('/admin/operations/upgrade')
      if (!config.isAlive()) return
      refs.status.value = next
      resetDisconnect()
      if (next.state !== 'queued' && next.state !== 'running') stop()
    } catch (error) {
      if (!config.isAlive()) return
      if (!isTransientRestartError(error)) return stop()
      refs.reconnecting.value = true
      disconnectedSince ??= Date.now()
      await probeReleaseHeader(refs.detectedRelease)
      if (Date.now() - disconnectedSince >= config.maxReconnect) {
        refs.timedOut.value = true
        stop()
      }
    }
  }
  const start = () => {
    if (!timer) timer = setInterval(() => void pollOnce(), config.pollInterval)
  }
  return { start, stop, resetDisconnect }
}

function createUpgradeActions(
  api: ReturnType<typeof useAdminApi>,
  state: {
    status: Ref<WebUpgradeStatus | null>
    loading: Ref<boolean>
    submitting: Ref<boolean>
    submitError: Ref<string>
  },
  poller: { start: () => void; resetDisconnect: () => void },
  isAlive: () => boolean,
) {
  const loadStatus = async () => {
    state.loading.value = true
    try {
      const next = await api<WebUpgradeStatus>('/admin/operations/upgrade')
      if (!isAlive()) return
      state.status.value = next
      poller.resetDisconnect()
      if (next.state === 'queued' || next.state === 'running') poller.start()
    } catch {
      if (isAlive() && !state.status.value) state.status.value = null
    } finally {
      if (isAlive()) state.loading.value = false
    }
  }
  const trigger = async (targetVersion: string, password: string, fallbackError: string): Promise<boolean> => {
    state.submitting.value = true
    state.submitError.value = ''
    poller.resetDisconnect()
    try {
      const created = await api<TriggerResponse>('/admin/operations/upgrade', {
        method: 'POST',
        body: { targetVersion, password },
      })
      if (!isAlive()) return false
      state.status.value = buildQueuedStatus(created, state.status.value?.lastSucceededAt ?? null)
      poller.start()
      return true
    } catch (error) {
      if (isAlive()) state.submitError.value = extractErrorMessage(error, fallbackError)
      return false
    } finally {
      if (isAlive()) state.submitting.value = false
    }
  }
  return { loadStatus, trigger }
}

export function useWebUpgrade(options: { pollIntervalMs?: number; maxReconnectMs?: number } = {}) {
  const api = useAdminApi()
  const status = ref<WebUpgradeStatus | null>(null)
  const loading = ref(false)
  const submitting = ref(false)
  const reconnecting = ref(false)
  const timedOut = ref(false)
  const detectedRelease = ref<string | null>(null)
  const submitError = ref('')
  let alive = true
  const isAlive = () => alive

  const enabled = computed(() => status.value?.enabled === true)
  const active = computed(() => status.value?.state === 'queued' || status.value?.state === 'running')
  const poller = createUpgradePoller(
    api,
    { status, reconnecting, timedOut, detectedRelease },
    {
      pollInterval: options.pollIntervalMs ?? POLL_INTERVAL_MS,
      maxReconnect: options.maxReconnectMs ?? MAX_RECONNECT_MS,
      isAlive,
    },
  )
  const actions = createUpgradeActions(api, { status, loading, submitting, submitError }, poller, isAlive)

  onScopeDispose(() => {
    alive = false
    poller.stop()
  })

  return {
    status,
    enabled,
    active,
    loading,
    submitting,
    reconnecting,
    timedOut,
    detectedRelease,
    submitError,
    ...actions,
    stopPolling: poller.stop,
  }
}

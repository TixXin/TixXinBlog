/** @file webUpgrade.test.ts @description 后台一键升级前端测试：按钮显隐、密码确认表单、重启期间 502 容错轮询与恢复 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import ReleaseList from '../../app/components/admin/ReleaseList.vue'
import ReleaseUpgradePanel from '../../app/components/admin/ReleaseUpgradePanel.vue'
import { useWebUpgrade } from '../../app/composables/useWebUpgrade'
import type { ReleaseItem, WebUpgradeStatus } from '../../app/features/release/types'

const mocks = vi.hoisted(() => ({ api: vi.fn() }))
mockNuxtImport('useAdminApi', () => () => mocks.api)

const sampleItems: ReleaseItem[] = [
  {
    version: '0.7.0',
    prerelease: false,
    publishedAt: '2026-12-03T12:00:00Z',
    url: 'https://github.com/TixXin/TixXinBlog/releases/tag/v0.7.0',
    notes: '### 新增\n\n- 后台一键升级',
    migration: true,
    current: false,
    newer: true,
  },
  {
    version: '0.6.0',
    prerelease: false,
    publishedAt: '2026-12-01T12:00:00Z',
    url: 'https://github.com/TixXin/TixXinBlog/releases/tag/v0.6.0',
    notes: '',
    migration: false,
    current: true,
    newer: false,
  },
]

const wrappers: { unmount(): void }[] = []

afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount())
  vi.useRealTimers()
  vi.restoreAllMocks()
  mocks.api.mockReset()
})

describe('后台一键升级 UI 与轮询状态机', () => {
  it('未启用代理时只显示复制命令；启用代理后显示一键升级按钮并触发确认事件', async () => {
    const disabledView = await mountSuspended(ReleaseList, {
      props: { items: sampleItems, webUpgradeEnabled: false },
    })
    wrappers.push(disabledView)
    expect(disabledView.find('.release-item__upgrade-btn').exists()).toBe(false)

    const enabledView = await mountSuspended(ReleaseList, {
      props: { items: sampleItems, webUpgradeEnabled: true },
    })
    wrappers.push(enabledView)
    const upgradeBtn = enabledView.get('.release-item__upgrade-btn')
    expect(upgradeBtn.text()).toContain('0.7.0')
    await upgradeBtn.trigger('click')
    expect(enabledView.emitted('requestUpgrade')?.[0]?.[0]).toMatchObject({ version: '0.7.0' })
  })

  it('确认面板要求输入密码，提交后清空输入框并携带版本号与密码触发事件', async () => {
    const panel = await mountSuspended(ReleaseUpgradePanel, {
      props: {
        status: null,
        pendingTarget: sampleItems[0]!,
        submitting: false,
        reconnecting: false,
        timedOut: false,
        submitError: '',
      },
    })
    wrappers.push(panel)
    expect(panel.text()).toContain('数据库迁移')
    const input = panel.get('input[type="password"]')
    await input.setValue('MyAdminPass123')
    await panel.get('form').trigger('submit')
    expect(panel.emitted('confirm')?.[0]?.[0]).toEqual({ version: '0.7.0', password: 'MyAdminPass123' })
    expect((input.element as HTMLInputElement).value).toBe('')
  })

  it('升级重启期间短暂 502 不误报失败，服务恢复后读取 succeeded 并停止轮询', async () => {
    vi.useFakeTimers()
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok', { status: 200, headers: { 'x-tixxin-release': '0.7.0' } }))

    mocks.api
      .mockResolvedValueOnce({
        requestId: 'req-1',
        state: 'queued',
        fromVersion: '0.6.0',
        targetVersion: '0.7.0',
        requestedAt: '2026-12-03T13:00:00Z',
      })
      .mockRejectedValueOnce({ statusCode: 502 })
      .mockResolvedValueOnce({
        enabled: true,
        currentVersion: '0.7.0',
        state: 'succeeded',
        stage: 'ready',
        requestId: 'req-1',
        fromVersion: '0.6.0',
        targetVersion: '0.7.0',
        startedAt: '2026-12-03T13:00:00Z',
        updatedAt: '2026-12-03T13:00:25Z',
        finishedAt: '2026-12-03T13:00:25Z',
        lastSucceededAt: '2026-12-03T13:00:25Z',
        exitCode: 0,
        cooldownRemainingSeconds: 600,
        error: null,
        logTail: '升级完成：0.6.0 → 0.7.0',
      } satisfies WebUpgradeStatus)

    const upgrade = useWebUpgrade({ pollIntervalMs: 1000, maxReconnectMs: 10_000 })
    const ok = await upgrade.trigger('0.7.0', 'MyAdminPass123', '失败')
    expect(ok).toBe(true)
    expect(upgrade.status.value?.state).toBe('queued')

    // 第一次轮询遭遇重启 502：进入重连状态而不是失败。
    await vi.advanceTimersByTimeAsync(1000)
    await flushPromises()
    expect(upgrade.reconnecting.value).toBe(true)
    expect(upgrade.timedOut.value).toBe(false)
    expect(upgrade.detectedRelease.value).toBe('0.7.0')
    expect(fetchSpy).toHaveBeenCalled()

    // 第二次轮询服务恢复：读取到 succeeded 并停止轮询。
    await vi.advanceTimersByTimeAsync(1000)
    await flushPromises()
    expect(upgrade.reconnecting.value).toBe(false)
    expect(upgrade.status.value?.state).toBe('succeeded')
    upgrade.stopPolling()
  })
})

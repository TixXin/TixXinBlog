/**
 * @file adminApiTokens.test.ts
 * @description 管理员 API 令牌（PAT）管理组件与草稿预设交互单元测试
 */
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import ApiTokens from '../../app/components/admin/ApiTokens.vue'
import { DRAFT_ONLY_TOKEN_SCOPES } from '../../app/features/auth/apiTokenTypes'

it('默认勾选仅草稿与上传预设，提交创建触发 create 事件并支持一次性明文展示', async () => {
  const created = {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'mac-digest',
    prefix: 'txb_sample12',
    scopes: [...DRAFT_ONLY_TOKEN_SCOPES],
    status: 'active' as const,
    expiresAt: '2027-03-03T00:00:00.000Z',
    lastUsedAt: null,
    revokedAt: null,
    createdAt: '2026-12-03T00:00:00.000Z',
    token: ['txb', '_', 'sample1234567890abcdef'].join(''),
  }
  const wrapper = mount(ApiTokens, {
    props: {
      items: [created],
      pending: false,
      error: '',
      disabled: false,
      createdToken: created,
    },
  })

  expect(wrapper.find('.api-tokens__reveal code').text()).toBe(created.token)
  await wrapper.get('input[type="text"]').setValue('night-cron')
  await wrapper.get('form.api-tokens__form').trigger('submit')

  const emitted = wrapper.emitted('create')
  expect(emitted).toHaveLength(1)
  expect(emitted?.[0]?.[0]).toEqual({
    name: 'night-cron',
    scopes: [...DRAFT_ONLY_TOKEN_SCOPES],
    expiresInDays: 90,
  })
  wrapper.unmount()
})

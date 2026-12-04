/** @file renderMermaid.test.ts @description 回归测试：确保 Mermaid 12 顶层关闭 htmlLabels，避免节点文字被 DOMPurify SVG 净化剥离 */
import { describe, expect, it, vi } from 'vitest'
import { renderMermaidSvg } from '../../app/utils/renderMermaid'

const mocks = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
}))

vi.mock('mermaid', () => ({
  default: {
    initialize: mocks.initialize,
    render: mocks.render,
  },
}))

describe('renderMermaidSvg', () => {
  it('在顶层配置 htmlLabels: false 并保留纯 SVG 节点文字、移除脚本载荷', async () => {
    mocks.render.mockResolvedValue({
      svg:
        '<svg viewBox="0 0 200 80">' +
        '<g class="node"><rect width="120" height="40" onclick="alert(1)"/>' +
        '<text text-anchor="middle" dominant-baseline="central"><tspan>四层解耦架构</tspan></text></g>' +
        '<script>alert(1)</script></svg>',
    })

    const output = await renderMermaidSvg('flowchart TD\nA[四层解耦架构]')

    expect(mocks.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        securityLevel: 'strict',
        htmlLabels: false,
      }),
    )
    const initConfig = mocks.initialize.mock.calls[0]?.[0] as { flowchart?: { htmlLabels?: unknown } }
    expect(initConfig.flowchart?.htmlLabels).toBeUndefined()
    expect(output).toContain('四层解耦架构')
    expect(output).toContain('text-anchor="middle"')
    expect(output).toContain('dominant-baseline="central"')
    expect(output).not.toContain('<script')
    expect(output).not.toContain('onclick')
  })
})

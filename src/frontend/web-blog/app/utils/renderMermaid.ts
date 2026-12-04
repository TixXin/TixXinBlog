/**
 * @file renderMermaid.ts
 * @description 客户端按需懒加载 Mermaid 并将图表渲染为跟随站点主题配色的安全 SVG；
 *              服务端渲染与不含图表的页面零加载开销。
 */
import DOMPurify from 'isomorphic-dompurify'

type MermaidApi = (typeof import('mermaid'))['default']

let mermaidPromise: Promise<MermaidApi> | undefined
let diagramCounter = 0

function loadMermaid(): Promise<MermaidApi> {
  mermaidPromise ??= import('mermaid')
    .then((mod) => mod.default)
    .catch((error: unknown) => {
      mermaidPromise = undefined
      throw error
    })
  return mermaidPromise
}

function readThemePalette() {
  const dark = document.documentElement.classList.contains('dark')
  const style = getComputedStyle(document.documentElement)
  const pick = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback

  const surface1 = pick('--surface-1', dark ? '#2a2f37' : '#ffffff')
  const surface2 = pick('--surface-2', dark ? '#313741' : '#f8fafc')
  const surface3 = pick('--surface-3', dark ? '#383f4a' : '#f1f5f9')
  const border = pick('--border-hover', dark ? '#64748b' : '#cbd5e1')
  const textMain = pick('--text-main', dark ? '#e2e8f0' : '#1e293b')
  const textMuted = pick('--text-muted', dark ? '#cbd5e1' : '#475569')
  const accent = pick('--accent', dark ? '#5b7cfa' : '#334155')

  return {
    dark,
    themeVariables: {
      darkMode: dark,
      background: 'transparent',
      fontFamily: "Inter, system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif",
      fontSize: '14px',
      primaryColor: surface2,
      primaryTextColor: textMain,
      primaryBorderColor: accent,
      secondaryColor: surface3,
      secondaryTextColor: textMain,
      secondaryBorderColor: border,
      tertiaryColor: surface1,
      tertiaryTextColor: textMuted,
      tertiaryBorderColor: border,
      lineColor: dark ? '#8b9dc3' : '#64748b',
      textColor: textMain,
      mainBkg: surface2,
      nodeBorder: accent,
      clusterBkg: dark ? 'rgba(42, 47, 55, 0.55)' : 'rgba(241, 245, 249, 0.72)',
      clusterBorder: border,
      edgeLabelBackground: surface1,
      actorBkg: surface2,
      actorBorder: accent,
      actorTextColor: textMain,
      signalColor: dark ? '#94a3b8' : '#475569',
      signalTextColor: textMain,
      noteBkgColor: surface3,
      noteBorderColor: border,
      noteTextColor: textMain,
    },
  }
}

export async function renderMermaidSvg(code: string): Promise<string> {
  const mermaid = await loadMermaid()
  const { themeVariables } = readThemePalette()
  const id = `tixxin-mermaid-${++diagramCounter}`

  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    // Mermaid 12 废弃了 flowchart.htmlLabels 且顶层 htmlLabels 默认 true；必须在顶层关闭，
    // 否则节点文字会渲染为 <foreignObject> 并在下方纯 SVG DOMPurify 净化时被整块剥离。
    htmlLabels: false,
    flowchart: { curve: 'basis', padding: 14, wrappingWidth: 260 },
    sequence: { mirrorActors: false },
    themeVariables,
  })

  try {
    const { svg } = await mermaid.render(id, code)
    return DOMPurify.sanitize(svg, {
      USE_PROFILES: { svg: true, svgFilters: true },
      ADD_ATTR: ['dominant-baseline', 'text-anchor'],
    })
  } finally {
    // Mermaid 渲染异常时可能向 body 遗留临时容器，顺手清理避免污染文档
    document.getElementById(`d${id}`)?.remove()
  }
}

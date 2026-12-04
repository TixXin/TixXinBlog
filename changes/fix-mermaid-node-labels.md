### 修复

- 修复文章正文 Mermaid 12 流程图节点内文字空白的问题（Mermaid 12 顶层 `htmlLabels` 默认开启并覆盖已废弃的 `flowchart.htmlLabels`，导致节点文字渲染为 `<foreignObject>` 后被 SVG 安全净化移除；现改为顶层显式关闭 `htmlLabels`，确保所有图表使用纯 SVG 文本安全渲染）

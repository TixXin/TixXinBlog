---
name: tixxin-cover-image
description: 为 TixXinBlog 文章设计与生成高质感封面图并上传至站内受管媒体库。融合 5 维视觉体系（构图类型 × 配色 × 渲染质感 × 文字密度 × 情绪）与 Stripe / Linear / Vercel 极简编辑部美学，并专门适配 TixXinBlog 卡片右侧 45% 渐变裁切与暗色主题。
---

# TixXinBlog 文章封面制作技能

## 一、TixXinBlog 封面展示约束（必须优先遵守）

在为 TixXinBlog 制作封面前，先对齐前台真实展示位（见 `PostCard.vue`、`RecentPosts.vue` 与文章详情页）：
1. **比例固定 `16:9`**（推荐输出 `1600×900` 或 `1536×864`，WebP/PNG，上传后由后端自动转 WebP 并按宽度生成响应式变体）。
2. **默认无文字（`text: none`）**：文章列表卡片（`PostCard.vue`）会在封面上叠加渲染 HTML 标题与摘要，封面内嵌大字会与页面标题打架，且 AI 生成中文字容易出现笔划畸变。除非专门制作独立分享海报，**博客文章封面一律纯视觉无文字**。
3. **重心略偏右、左侧与上下留足安全边距**：桌面端列表卡片（`PostCard.vue`）封面占右侧 45% 并向左平滑过渡，移动端作为低透明度背景；文章详情页（`articles/[id].vue`）与预览页则以顶部 `240px`/`320px` 通栏 `object-fit: cover` 展示。把核心视觉隐喻放在中右黄金分割区域、左侧保持深沉干净的底色与极细网格、上下保留安全留白，列表页与详情页裁切都会自然和谐。
4. **暗色基调优先，兼容明暗主题**：底色用深岩灰/深靛蓝（不要纯黑 `#000000`），配合单一高饱和克制强调色（如靛蓝、青蓝或翡翠绿），与 TixXinBlog 暗色卡片浑然一体，在浅色主题下也能形成清晰视觉锚点。

---

## 二、5 维封面设计决策模型（吸收 `baoyu-cover-image` + 极简工程美学）

动手写生图提示词前，先根据文章主题在 5 个维度各选一项：

| 维度 | 可选值 | TixXinBlog 推荐默认 |
| :--- | :--- | :--- |
| **1. 构图类型（Type）** | `conceptual`（抽象概念隐喻）、`architectural`（精密架构几何）、`scene`（克制氛围场景）、`minimal`（极简几何）、`editorial`（杂志插画） | 技术文优先 `architectural` / `conceptual`；随笔优先 `scene` / `minimal` |
| **2. 配色方案（Palette）** | `dark-slate`（深岩灰+靛蓝/青）、`mono-emerald`（石墨+翠绿）、`midnight-amber`（午夜蓝+暖琥珀）、`warm-editorial`（暖米/陶土，适合生活随笔） | 技术文首选 `dark-slate` 或 `mono-emerald` |
| **3. 渲染质感（Rendering）** | `editorial-3d`（磨砂玻璃与精密哑光金属）、`flat-vector`（克制极细线条矢量）、`tactile-print`（纸感版画/微噪点）、`isometric-glass`（等距半透明层级结构） | 架构/系统文首选 `isometric-glass` 或 `editorial-3d` |
| **4. 文字密度（Text）** | `none`（纯视觉，**默认**）、`micro-glyph`（仅无语义几何符号/箭头，不含任何字母数字） | **`none`**（绝不在图内渲染标题或色号文字） |
| **5. 情绪克制度（Mood）** | `subtle`（沉静克制）、`balanced`（平衡有焦点）、`bold`（强对比戏剧光） | 首选 `balanced` |

---

## 三、高质量生图提示词结构（四段式）

提示词遵循 **「风格定位 → 视觉隐喻与分层构图 → 光影材质与配色 → 严格负面约束」**：

1. **风格定位**：明确 Stripe / Linear / Vercel / Cloudflare 式的 editorial engineering graphic，拒绝“廉价赛博朋克、发光大脑、浮夸 3D 机器人、杂乱代码雨”。
2. **视觉隐喻（把抽象主题具象化）**：
   - 分层架构 / API + CLI + MCP → 三层悬空磨砂玻璃与哑光深色金属精密模块，由纤细发光光纤精确连接，底部为稳固基座，右侧有精密信号节点；
   - 性能优化 / 缓存 / 索引 → 精密光学棱镜把散乱光线收敛为一束笔直高能光束穿过细密标尺网格；
   - 安全 / 权限 / 脱敏 → 半透明几何门控护盾与精密机械锁芯层，将杂色脉冲过滤为纯净信号；
   - 生活随笔 / 复盘 → 柔和窗光、极简桌面、静谧山雾或克制胶片颗粒感场景。
3. **构图与材质**：`16:9 widescreen composition`，`focal visual anchored on the right-center with generous clean dark negative space on the left`，极细 1px 建筑网格、微弱胶片颗粒（fine subtle grain）、柔和体积边缘光（rim light）、哑光与磨砂玻璃质感对比。
4. **负面约束（必写）**：
   - `absolutely no text, no letters, no numbers, no logos, no watermarks, no UI labels, no hex codes, no human faces, no cliché glowing AI brain, no messy neon clutter`。
   - **切记**：不要在提示词中写具体的色号字符串（如 `#0f172a`）或带引号的标签名，以免部分图像模型把色号或标签直接画成文字！改用自然语言描述色彩（如 `deep obsidian slate navy background`, `restrained electric cyan and soft indigo rim lighting`）。

---

## 四、生成、质检与上传闭环

1. **生成**：调用图像生成工具产出 `16:9` 高清 PNG/JPG/WebP 封面图。
2. **视觉质检**（上传前必须实际看图核验）：
   - 是否完全无乱码文字/水印/杂乱元素？
   - 左侧是否干净、重心是否适合 `PostCard.vue` 右侧 45% 渐变展示？
   - 整体明度与饱和度是否克制耐看、与暗色博客协调？
   - 不满意立刻迭代重绘，不将就。
3. **上传到站内受管媒体库**：
   ```sh
   corepack pnpm blog:cli media upload /path/to/cover.png --alt "简洁描述画面隐喻的中文替代文本" --json
   ```
   取得返回的站内受管地址（`/api/v1/media/<uuid>.webp`），填入文章的 `cover` 与 `coverAlt` 字段（受管媒体与外链互斥，优先存站内媒体保证长期可用与响应式变体）。

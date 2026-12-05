# 静态发布

静态发布把同一套 Nuxt 前端与三套主题预渲染成纯静态站点，部署到 EdgeOne、Cloudflare 等边缘平台，访问侧不依赖常驻服务器和数据库。支持两种单一事实源用法：**后台为准**（在运行中的后台写作，构建时从真实后端读取公开数据）与**仓库为准**（直接在 Git 内容仓库编写 Markdown，构建时自动起一次性空库重建后端并导出静态产物，见[内容仓库](content-repo.md)）。它不是另一个博客版本：页面、主题、内容格式与服务器部署完全相同。

适用场景与不采用的方案见[架构与代码入口](architecture.md)。访客互动在静态形态下全部关闭，见[已知限制](#已知限制)。

## 它做了什么

一次构建按顺序完成，任何一步失败都不会产出缺页、空列表或零统计的站点：

1. 从真实后端读取文章、闪念、朋友圈、图库、项目、友链、提示词、订阅与站点资料的公开数据，生成预渲染地址清单（固定页面、订阅源，加上全部文章、标签、专栏、闪念、朋友圈与话题）。
2. `nuxt generate` 预渲染这些地址，并额外预渲染分页、归档年月、图库分类与照片、项目进展与标签与详情、友链推荐、提示词模型与详情、订阅币种、朋友圈与留言日期等页面状态。
3. 用真实浏览器打开这些页面，把页面在浏览器内取的数据导出为**冻结接口**文件（`/_api/<哈希>.json`），另按文章列表逐篇读取公开详情的原始 Markdown 导出一份**正文索引**，同时导出受管媒体的原图与全部宽度变体、订阅图标，以及页面分享元信息引用的**分享卡片**（`/api/v1/og/...png`，由后端渲染）。
4. 删除 SPA 回退与预压缩副本，写入 Cloudflare 的 `_headers`、`_redirects` 与 EdgeOne 的 `edgeone.json`。
5. 断开回源，再用真实浏览器把同样的地址访问一遍，确认没有缺失文件、失败请求、脚本错误或请求失败卡片，并核对文件数与单文件大小在平台限制内。

构建完成后，站内直接打开与站内切页都不再请求 `/api/v1`：页面数据来自预渲染的 Nuxt payload，查询参数变化后的数据来自冻结接口。

## 构建前准备

- **后台为准**：运行中的后端，且目标站点已完成初始化、有真实内容。构建不会写数据库，也不会迁移或补种。
- **仓库为准（`--repo`）**：一个合法的 Git 内容仓库目录（含 `mediaIncluded: true` 的受管图片），以及本机或 CI 可用的 PostgreSQL 服务（`DATABASE_URL` 指向 `localhost`/`127.0.0.1` 或 CI 服务容器）。构建会自动创建一次性临时库执行迁移与站点重建，结束后删除该临时库，不触碰已有数据库。
- Node >=26 <27 与 pnpm 9.15.0，仓库根执行 `corepack pnpm install --frozen-lockfile`（浏览器录制阶段还需要安装 Chromium：`corepack pnpm --filter web-blog exec playwright install chromium`）。
- 站点正式域名：canonical、站点地图与订阅源都按它生成。

## 构建

```sh
# 后台为准：从运行中的后端导出
corepack pnpm static:build --site-url https://blog.example.com

# 仓库为准：从 Git 内容仓库起一次性空库重建后导出
corepack pnpm static:build --repo ./content --site-url https://blog.example.com
```

可选参数：

| 参数          | 默认值                         | 说明                                                                                |
| ------------- | ------------------------------ | ----------------------------------------------------------------------------------- |
| `--api`       | `http://127.0.0.1:3457/api/v1` | 公开接口基址（与 `--repo` 互斥），构建期间只发起 GET                                |
| `--repo`      | 无                             | Git 内容仓库目录（与 `--api` 互斥），自动起一次性空库与后端供数                     |
| `--redirects` | `<repo>/redirects.yaml`（若有）| 可选自定义站内重定向 YAML 列表（每项含 `source`、`destination`，可选 `statusCode`） |
| `--locale`    | `zh-CN`                        | 界面语言，只接受 `zh-CN` 或 `en`，构建后访客不能切换                                |
| `--theme`     | `nexus`                        | 布局主题，必须是已登记的主题（`nexus`、`aurora`、`dock`）                           |
| `--out`       | 前端 `.output-static/`         | 输出目录，**每次构建会先清空**                                                      |

产物位于 `<out>/public`，可直接部署；同目录还有 `static-report.json`（页面数、文件数、体积、校验结果、上游失效图标）与 `frozen-api-manifest.json`（冻结接口文件与原始请求键的对应关系，用于排查）。

构建耗时的主要部分是预渲染（文章页要做 Markdown 与代码高亮渲染）与两轮浏览器访问。文章页并发固定为 4：默认并发会让详情请求超时，预渲染失败会直接中止构建。

本机预览产物：

```sh
corepack pnpm static:serve --root src/frontend/web-blog/.output-static/public --port 4310
```

它按静态托管的规则返回文件：目录取 `index.html`，未知地址返回 `404.html`。

## 静态站的行为差异

| 能力               | 服务器部署                                                     | 静态发布                                                                                                                 |
| ------------------ | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 文章、列表与详情   | 请求 `/api/v1`                                                 | 预渲染 payload 与冻结接口文件                                                                                            |
| 分页与筛选         | 服务端查询                                                     | 预渲染的常见组合；未枚举到的组合在列表全量上计算                                                                         |
| 全文搜索           | 服务端 `ilike` 匹配                                            | 文章在列表全量与正文索引上按同一规则匹配标题、摘要、标签与正文，命中片段相同；其他类型在列表全量上做子串匹配             |
| 分享卡片           | 后端按需渲染 PNG                                               | 构建时导出页面引用的卡片，按构建主题与语言取色                                                                           |
| 访客互动           | 评论、点赞、浏览、留言、回应                                   | 全部隐藏，不发起请求                                                                                                     |
| 友链申请           | 按后台开关开放                                                 | 隐藏                                                                                                                     |
| 实时在线与访问统计 | 底栏在线人数、统计卡访问数字、文章页正在阅读、博主自动在线状态 | 隐藏，不发送心跳；博主状态只显示站点资料里手动设置的内容，按构建时导出的到期时间在浏览器到点隐藏（构建时已到期的不导出） |
| 登录与初始化       | 后台登录、`/setup` 向导                                        | 不请求认证与初始化接口，产物不含 `/admin` 与 `/setup`                                                                    |
| 主题与界面语言     | 访客可切换，按 cookie 渲染                                     | 构建时固定，外观设置里隐藏两处切换                                                                                       |
| 未知地址           | Nuxt 错误页                                                    | 平台返回 `404.html`                                                                                                      |
| 安全头             | Nitro `routeRules`                                             | `_headers`（Cloudflare）与 `edgeone.json`（EdgeOne）                                                                     |

颜色模式（深色/浅色）与阅读设置只存本机，静态站照常可用。

`feed.json`、`rss.xml`、`atom.xml`、`flash.xml`、`moments.xml`、`/api/flash.json`、`/api/moments.json`、`sitemap.xml` 与 `robots.txt` 都在构建时生成，内容来自同一批真实数据。

## 部署

产物是纯静态文件，两种平台的配置都已生成：

- **Cloudflare Pages / Workers 静态资源**：上传 `<out>/public`，自动读取 `_headers` 与 `_redirects`。
- **EdgeOne Pages**：上传 `<out>/public`，自动读取 `edgeone.json`（重定向与安全头）。

发布前复核平台的当前限制（价格、额度和版本会变，按官方页面核对）。核实于 2026-10-27 的数值：EdgeOne Pages 免费版单项目最多 2 万个文件、单文件最大 25MB、总存储 5GB，`edgeone.json` 最多 100 条重定向与 30 条响应头；加速区域含中国大陆时域名需要 ICP 备案。Cloudflare Workers 免费版每天 10 万次请求，R2 免费 10GB 且出站流量不计费。

本机开发库的产物规模记录在 `static-report.json`（约 1.4 千个文件、50MB 量级）；超过限制时优先考虑把媒体迁到对象存储。

`/articles` 到首页的 301 重定向默认写入 `_redirects` 与 `edgeone.json`；更改文章 `slug` 或迁移旧地址时，可在内容仓库根目录放 `redirects.yaml`（或通过 `--redirects` 指定文件），构建时会校验站内路径并一并写入两份平台配置（总条数上限 100 条）。

### GitHub Actions 自动构建（仓库为准）

将内容仓库放在独立仓库或子目录（如 `./content`）时，可在 GitHub Actions 中挂载一次性 `postgres:16-alpine` 服务容器完成构建：

```yaml
jobs:
  build-static:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16-alpine
        env:
          POSTGRES_USER: postgres
          POSTGRES_PASSWORD: ci_ephemeral_password
          POSTGRES_DB: postgres
        ports: ['5432:5432']
        options: >-
          --health-cmd="pg_isready -U postgres"
          --health-interval=3s
          --health-timeout=3s
          --health-retries=10
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 26
      - run: corepack enable && corepack pnpm install --frozen-lockfile
      - run: corepack pnpm --filter web-blog exec playwright install --with-deps chromium
      - run: corepack pnpm --filter server-main build
      - env:
          DATABASE_URL: postgresql://postgres:ci_ephemeral_password@127.0.0.1:5432/postgres
        run: corepack pnpm static:build --repo ./content --site-url https://blog.example.com --out ./dist-static
      # 随后将 ./dist-static/public 上传至 Cloudflare Pages / Workers 或 EdgeOne Pages
```

## 已知限制

- 访客互动全部关闭，未接第三方评论服务；需要互动时继续使用服务器部署。
- 静态产物是构建时数据的快照。内容更新后必须重新构建并重新部署，后台改动不会自动生效。
- 订阅图标来自平台抓取缓存，上游失效时服务器部署同样返回 404；构建会把这些地址记入 `static-report.json` 的 `upstreamMissing`，页面改用默认图标。
- 平台订阅费的统计在构建时冻结，但接口附带了计算日程所需的公开字段，页面按访客当天重算下一次扣费、预测、累计花费与年度账单，日期不会停在构建日；新增或改价仍需重新构建。博主私密续费日历依赖后端，静态形态不提供。

## 验证

- 构建脚本自身的单元测试：`corepack pnpm --test scripts/static`（已纳入 `test:dev`）。
- 每次构建的最后一轮浏览器校验；失败时退出码非零，`static-report.json` 列出问题页面与原因。
- 改动静态发布相关代码后按仓库约定运行 `corepack pnpm check:local --e2e`。

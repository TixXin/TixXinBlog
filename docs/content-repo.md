# 内容仓库

内容仓库把内容包展开成一个普通目录：文章、闪念、朋友圈是带 frontmatter 的 Markdown，其余内容域是 YAML，受管图片是原文件。同一站点只认一个事实源，不做双向同步：

- **后台为准**：日常在 `/admin` 写作，导出内容包后用 `export` 展开到 Git 目录，`git diff` 查看每次改动。
- **仓库为准（无常驻后端）**：直接在 Git 仓库中用编辑器（VS Code、Obsidian 或 Sveltia / Decap 等不绑定框架的 Git CMS）编写 Markdown 与 YAML，用 `media-add` 登记本地图片，推送后在 CI（或本机）运行 `corepack pnpm static:build --repo <仓库目录>`，在一次性空库完成站点重建并生成静态站点，见[静态发布](static-publish.md)。

## 命令

```sh
corepack pnpm content:repo export --pack <内容包.json> --out <仓库目录>
corepack pnpm content:repo pack --dir <仓库目录> --out <内容包.json> [--force]
corepack pnpm content:repo check --dir <仓库目录>
corepack pnpm content:repo media-add --dir <仓库目录> --file <图片文件> [--alt <替代文本>] [--description <说明>]
```

| 子命令      | 作用                                                                                                                   |
| ----------- | ---------------------------------------------------------------------------------------------------------------------- |
| `export`    | 把内容包展开到目录。写出前先确认能无损转回；目标必须是空目录、不存在的目录或已有的内容仓库                             |
| `pack`      | 把目录打回内容包。媒体逐个核对字节数与 SHA-256；结果超过 50 MiB 时拒绝。已有输出文件需加 `--force` 覆盖                |
| `check`     | 只校验目录能否打包，不写文件                                                                                           |
| `media-add` | 校验本地 PNG/JPEG/WebP、剥离元信息重编码为受管 WebP，按 SHA-256 幂等复用已有条目或写入 `media/`，输出站内引用地址      |

命令只读写指定的本机文件，不访问后端或网络。从后台初始化内容仓库时，在 `/admin/maintenance` 下载勾选了“附带图片”的内容包，仓库里才有完整受管图片原文件。

## 目录结构

```text
tixxin-content.yaml   格式与版本、导出时间、媒体开关、评论审核、专栏、标签、友链规则、器材
site.yaml             站点资料
posts/<地址>.md        文章；没有自定义地址时为 post-<编号>.md
flashes/<日期>-<编号前 8 位>.md
moments/<日期>-<编号前 8 位>.md
guestbook.yaml  gallery.yaml  projects.yaml  links.yaml  prompts.yaml  subscriptions.yaml
media/index.yaml      媒体元数据（编号、名称、替代文本、说明、尺寸、SHA-256、字节数）
media/<媒体UUID>.webp  受管图片原图
redirects.yaml        可选：自定义站内 301/302 跳转（供 static:build --repo 读取，不属于内容包）
```

Markdown 的正文就是文章的 `contentRaw` 或闪念、朋友圈的 `content`，frontmatter 依次是记录字段（`sourceId`、`createdAt` 等）、内容包 `values` 里的其余字段，以及非空的 `comments`。文件名只用于阅读，打包时以 frontmatter 为准；同名时追加编号区分。在仓库里新增文章时，为 `sourceId` 指定不重复的正整数，图片通过 `media-add` 登记后引用其输出的 `/api/v1/media/<UUID>.webp`。

修改已有公开文章的 `slug` 时，可在仓库根目录维护可选的 `redirects.yaml` 保留旧链接跳转（最多与内置规则合计 100 条）：

```yaml
- source: /articles/old-slug
  destination: /articles/new-slug
```

工具只管理受管内容条目。仓库里自己的 `README.md`、`redirects.yaml`、`.git`、CI 配置等文件不会被 `pack` 读取，也不会在重新 `export` 时删除；以 `.` 开头的文件一律忽略。受管子目录里出现无法识别的文件时拒绝打包，不静默丢弃。

## 与内容包及站点重建的关系

- 转换只搬运字段，往返无损：正文、换行和字段值逐字保留，记录按编号（闪念、朋友圈按创建时间）排序。字段含义、版本差异和上限以[备份与恢复](backup-and-recovery.md)为准。
- 媒体以 UUID 和 SHA-256 为身份。直接改动 `media/` 下的图片字节、删掉文件或放入未经 `media-add` 登记的文件都会被 `pack` 拒绝。
- **迁回已有后台（非空库）**：先 `pack` 生成内容包，在后台 `/admin/maintenance` 上传预览并以 `skip` 策略迁入为新编号草稿；未改动内容按内容指纹跳过，编号冲突由关系映射处理，目标站已删内容不复活。
- **迁回全新服务器或供静态构建（仅限空库）**：后端提供不暴露 HTTP 路由的空库专用维护命令 `corepack pnpm --filter server-main site:rebuild --pack <内容包.json> [--apply]`（无 `--apply` 默认只做校验与空库预览）。目标库 11 张管理与内容表均为空时，原样恢复来源编号、发布状态与时间、自定义地址、关联关系与站点设置，并同步自增序列；任意表非空时直接拒绝。
- 内容包不含登录凭据、互动去重、完整修订历史和访问统计，仓库同样没有。内容仓库不能替代完整备份。

## 验证

```sh
corepack pnpm test:dev
node src/backend/server-main/tests/backup-site-rebuild-integration.mjs
```

`scripts/content-repo/content-repo.test.mjs` 覆盖往返无损、正文边界、同名文件、`media-add` 规范化与幂等去重、媒体篡改拦截及目录写入保护；`backup-site-rebuild-integration.mjs` 在隔离 PostgreSQL 上验证导出、仓库直写、空库重建与非空库拒绝全链路。

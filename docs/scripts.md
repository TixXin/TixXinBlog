# 根脚本说明

根目录 `package.json` 中全部 `scripts` 的用途与边界。命令均在仓库根目录执行，使用 Node.js >=26 <27 和 pnpm 9.15.0，统一写法为 `corepack pnpm <命令名> [参数]`；首次安装依赖使用 `corepack pnpm install --frozen-lockfile`。修改根脚本时同步更新本页。环境配置与完整开发流程见[本地开发与测试](development.md)，提交约定见[贡献指南](../CONTRIBUTING.md)。

`--filter web-blog`、`--filter server-main` 形式的命令直接调用子项目脚本，不属于根脚本，例如 `corepack pnpm --filter server-main test`。

## 开发启动与自检

| 命令               | 实际执行                                       |
| ------------------ | ---------------------------------------------- |
| `dev`、`dev:blog`  | `corepack pnpm --filter web-blog dev`          |
| `dev:api`          | `corepack pnpm --filter server-main start:dev` |
| `dev:check`        | `node scripts/dev.mjs check`                   |
| `dev:all`          | `node scripts/dev.mjs all`                     |
| `dev:session:api`  | `node scripts/dev.mjs api`                     |
| `dev:session:web`  | `node scripts/dev.mjs web`                     |
| `dev:terminal`     | `node scripts/dev/terminal.mjs`                |
| `dev:terminal:api` | `node scripts/dev/terminal.mjs --service=api`  |
| `dev:terminal:web` | `node scripts/dev/terminal.mjs --service=web`  |
| `dev:setup`        | `node scripts/dev/setup-sandbox.mjs start`     |
| `dev:setup:reset`  | `node scripts/dev/setup-sandbox.mjs reset`     |
| `dev:setup:down`   | `node scripts/dev/setup-sandbox.mjs down`      |

`dev` 与别名 `dev:blog` 直接启动 Nuxt 前端开发服务并热更新，默认监听 `http://127.0.0.1:3456`；端口不可用时 Nuxt 可能改用其他端口，以终端打印的 Local 地址为准。它不启动后端、不检查数据库，也不复用已运行的前端，启动前可先运行 `dev:check` 避免重复启动。“只启动前端”不代表只能使用 Mock：浏览器仍请求同源 `/api/v1`，由 Nuxt 转发到 `NUXT_API_BASE_URL`，因此已运行的后端中的数据照常显示。

`dev:api` 直接以 watch 模式启动 NestJS 后端，默认端口 3457，使用 `tsconfig.dev.json` 并输出到后端 `.dev-dist/`。需要已有可用数据库和配置；不启动前端，不经过统一启动器的复用和自检，也不注入下文的限流开关。

`dev:check` 只读核对运行版本、配置、依赖、数据库连接、待执行迁移以及前后端归属和就绪状态，不启动服务。服务未运行、端口冲突、连接失败或存在待执行迁移时返回非零状态。

`dev:all` 在当前终端托管完整开发链路：先检查数据库，再启动或复用本项目后端和前端，要求真实 API 模式。追加 `--logs` 在当前终端同步显示脱敏服务日志。符合条件时可启动已有 Compose 配置中的 PostgreSQL，但不自动迁移、补样本或清库。Ctrl+C 只结束本次创建的服务，复用的服务和 PostgreSQL 保持运行；会话和日志保存在 `.artifacts/dev/`。

`dev:session:api` / `dev:session:web` 用统一启动器单独托管后端或前端，可选 `--logs`。两者都会检查数据库并校验服务归属；后端会话额外负责复用和运行巡检。前端会话不启动后端或 PostgreSQL，首次就绪要求同源 API 可用；就绪后后端暂时不可用时报告依赖故障并保留前端进程。

统一启动器（`dev:all`、`dev:session:api` 及下文的 `dev:terminal` 系列）启动的 API 默认注入 `RATE_LIMIT_DISABLED=true` 并固定 `NODE_ENV=development`；需要验证限流时在后端 `.env.local` 显式写 `RATE_LIMIT_DISABLED=false`。

`dev:terminal` 仅用于 macOS，为后端和前端分别打开独立 Terminal.app 窗口并显示日志：先处理后端，就绪后再处理前端，已就绪的本项目服务直接复用。`--help` 查看帮助，`--dry-run` 只显示启动命令而不开窗或写日志，`--restart` 先停止本启动器登记的对应服务再重开（页面报错、依赖升级后恢复共用 dev 用，手动起的进程不碰）。启动前后都运行 `dev:check`；Ctrl+C 只停止对应窗口创建的服务。窗口启动日志在 `.artifacts/dev-terminal/`，服务会话日志在 `.artifacts/dev/`。新终端读取自己的环境和项目配置，不转发调用方临时设置的业务环境变量。`dev:terminal:api`、`dev:terminal:web` 只为单个服务开窗，其余行为相同；单独开前端前需准备好后端和数据库。

`dev:setup` 在当前终端托管初始化沙盒：在日常 PostgreSQL 实例上创建或复用固定空库 `tixxin_blog_setup_sandbox` 并执行正式迁移，不写样本；以随机 `SETUP_TOKEN` 启动沙盒 API（3467）和指向它的热更新前端（3466），就绪后打印初始化链接与首页地址。端口被占用时报错退出，不复用也不结束占用进程；可选 `--web-port=`、`--api-port=` 与 `--logs`。Ctrl+C 只结束本次启动的两个服务，沙盒库保留。`dev:setup:reset` 删除并重建为空库，`dev:setup:down` 删除沙盒库；两者都只作用于该固定库名，沙盒端口仍有服务或沙盒库还有其他连接时拒绝。沙盒变量只通过子进程环境传入，不改写环境文件；限流、Cookie 与目录隔离见[初始化沙盒](development.md#初始化沙盒)。

## 启动器与框架补丁测试

| 命令                   | 实际执行                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `test:dev`             | `node --test scripts/dev/*.test.mjs scripts/db/*.test.mjs scripts/ci/*.test.mjs scripts/static/*.test.mjs scripts/content-repo/*.test.mjs` |
| `test:dev:integration` | `node scripts/dev/integration.mjs`                                                                                                         |
| `test:dev:postgres`    | `node scripts/dev/postgres-integration.mjs`                                                                                                |
| `static:build`         | `node scripts/static/build.mjs`                                                                                                            |
| `static:serve`         | `node scripts/static/serve.mjs`                                                                                                            |
| `content:repo`         | `node scripts/content-repo/cli.mjs`                                                                                                        |

- `test:dev`：开发配置、进程托管、服务复用、终端命令生成、初始化沙盒参数与库名校验、数据库菜单、`check:local` 集成测试挑选规则及内容仓库转换的测试。部分用例会创建短时进程并监听本机临时端口，不等同于真实数据库集成测试。
- `test:dev:integration`：用真实 Nuxt、NestJS 和隔离数据库验证冷启动、就绪、复用及退出清理。需要可用 PostgreSQL 和创建临时数据库的权限，会启动临时服务并产生运行产物。
- `test:dev:postgres`：验证 PostgreSQL Compose 启动、容器归属及连接配置不匹配时的拒绝行为。需要 Docker 和 Docker Compose，只使用本次测试的临时容器和数据卷。
- `static:build`：从运行中的真实后端（`--api`）或从 Git 内容仓库自动起一次性空库重建后端（`--repo`）读取公开数据，预渲染全部公开页面，用浏览器录制冻结接口与媒体，合并可选 `redirects.yaml` 写入托管平台配置并完整校验一遍；任何失败都不产出站点。参数与产物见[静态发布](static-publish.md)。
- `static:serve`：按静态托管的规则在本机提供静态产物，用于预览与排查。
- `content:repo`：把后台导出的内容包展开成可用 Git 管理的 Markdown/YAML 目录（`export`），把本地 PNG/JPEG/WebP 规范化为受管 WebP 登记入库（`media-add`），或把目录打回内容包（`pack`）、只校验（`check`）。只读写指定的本机文件，不访问后端；目录结构、仓库为准用法与迁回规则见[内容仓库](content-repo.md)。
- `test:nuxt-patches`：固定版本 Nuxt 路由启动补丁的回归测试，覆盖原生历史、查询参数、hash 及 SSR/SSG 行为。需先安装依赖并应用 pnpm 补丁；不是完整浏览器回归。

## 数据库与开发样本

| 命令     | 实际执行                                        |
| -------- | ----------------------------------------------- |
| `db`     | `node scripts/db.mjs`                           |
| `db:dev` | `corepack pnpm --filter server-main run db:dev` |

`db` 在交互终端打开数据库操作菜单，按查看、样本、清理、重建、账号配置和备份分组；菜单先显示目标与完整命令，写入操作先预览，再要求输入数据库名确认。带参数时直接转交 `db:dev`，例如 `corepack pnpm db status`。无参数且终端不可交互时只打印用法并返回非零状态。

`db:dev` 直接调用后端数据库工具，无参数时执行只读 `status`。常用动作：

- `status` 查看状态，`list` 列出动作和数据集，`check-data` 检查代表数据与关联；
- `seed-data --dataset all` 预览补齐样本，`remove-data --dataset <数据集>` 预览定向清理；
- `volume --scale small|large` 预览容量数据。

变更默认只预览；实际写入需要 `--apply --confirm <数据库名>`，并通过本机非生产目标、迁移、结构与完整备份检查。清理或重建前须停止目标库的使用方。`clear-content` 和 `reset` 会删除业务数据，`reset` 还会清空账号及配置历史，不能当作日常启动命令。其他动作与参数见[开发指南](development.md#管理员与开发样本)。

## 前端构建与运行

| 命令                  | 实际执行                                                                           |
| --------------------- | ---------------------------------------------------------------------------------- |
| `build`、`build:blog` | `node scripts/dev/with-lock.mjs build -- corepack pnpm --filter web-blog build`    |
| `generate`            | `node scripts/dev/with-lock.mjs build -- corepack pnpm --filter web-blog generate` |
| `preview`             | `corepack pnpm --filter web-blog preview`                                          |
| `start`               | `corepack pnpm --filter web-blog start`                                            |

- `build` 与别名 `build:blog`：子项目执行 `nuxt build --envName production-build`，中间文件在 `src/frontend/web-blog/.nuxt-production/`，产物在前端 `.output/`。不构建后端、不启动服务、不部署；后端构建使用 `corepack pnpm --filter server-main build`。与 `generate`、`test:e2e`、`test:e2e:run`、`check:local` 共用本机 `build` 锁，多会话同时运行时排队，见[多会话协作](development.md#构建与推送排队)。
- `generate`：子项目执行 `nuxt generate --envName production-build`，同样使用 `.nuxt-production/`，静态产物在前端 `.output/public/`。后台、认证和持久化 API 不会因此静态化，真实业务仍需后端服务。
- `preview`：用 `nuxt preview` 预览已有的前端生产构建，先执行 `build`；不重新构建，也不启动后端或数据库。
- `start`：子项目先执行 `corepack pnpm build`，成功后运行 `node .output/server/index.mjs`。每次都会重新构建，且只启动前端。

构建目录隔离的原因见[开发指南](development.md#构建与生成目录)。

## 代码规范与提交准备

| 命令              | 实际执行                                                                |
| ----------------- | ----------------------------------------------------------------------- |
| `lint`            | 前端 ESLint，随后运行 `lint:size`                                       |
| `lint:size`       | `node scripts/check-file-size.mjs`                                      |
| `lint:fix`        | `corepack pnpm --filter web-blog exec eslint . --fix`                   |
| `format`          | `prettier --write "src/**/*.{vue,ts,js,scss,json,md}"`                  |
| `prepare`         | `husky`                                                                 |
| `check:secrets`   | `node scripts/check-secrets.mjs`                                        |
| `check:local`     | `bash scripts/check-local.sh`                                           |
| `push:main`       | `node scripts/dev/with-lock.mjs push -- node scripts/dev/push-main.mjs` |
| `session`         | `node scripts/dev/session.mjs`                                          |
| `release:prepare` | `node scripts/dev/release-prepare.mjs`                                  |
| `lint:shell`      | `shellcheck` 检查安装、管理、打包、冒烟与试装脚本                       |

- `lint`：检查前端子项目的 ESLint 规则，不修复文件，随后执行 `lint:size`；不包含后端 lint、类型检查或单元测试。
- `lint:size`：检查前后端源码文件体量，新文件不得超过上限，存量超限文件只许变短；拆分后加 `--update` 收紧基线。上限与例外见[代码组织与模块化](code-organization.md#文件体量上限)。
- `lint:fix`：自动修复前端 ESLint 可修复的问题并改写文件，完成后检查 Git 差异。
- `format`：按仓库 Prettier 配置改写 `src/` 下匹配的前后端及共享源码，不覆盖根配置、`docs/`、`scripts/` 或 `.mjs` 文件。
- `prepare`：初始化 Husky Git hooks，通常由依赖安装的生命周期自动执行。提交钩子运行 lint-staged，对暂存的前端脚本执行 ESLint 修复，对 `src/` 下匹配文件执行 Prettier。它与前端 `postinstall` 执行的 `nuxt prepare` 不同。
- `lint:shell`：用 shellcheck 检查 `deploy/install.sh`、`deploy/tixxin` 与 `scripts/release/` 下的打包、安装冒烟和本地试装脚本，以及提交署名检查 `scripts/check-ai-attribution.sh`；需要本机安装 shellcheck，CI 固定使用 v0.11.0。
- `check:local`：推送前按相对 `origin/main` 的改动（含未提交与未跟踪文件）自动挑选并运行与 CI 对应的本地检查；`--e2e` 额外运行改动涉及的浏览器 spec（先构建两端）；改动影响全站外壳或构建产物（构建配置、分块规则、根组件、布局、插件、主题、全局样式、补丁、锁文件）时加跑主题切换、切页与水合、首页、搜索弹窗和无障碍的冒烟 spec，规则见 [`scripts/ci/e2e-specs.mjs`](../scripts/ci/e2e-specs.mjs)；其余没有改动 spec 时只提示，完整回归交给 CI，`--e2e-full` 在本机跑全部浏览器 spec，`--all` 不按改动挑选。后端改动还会构建 server-main 并运行对应的 HTTP 集成测试：`modules/<模块>/` 选中名称以该模块开头的测试，`operations`、`post`、`backup` 另有映射，改动测试文件本身只跑该测试；公共代码、实体、迁移或测试辅助文件只跑通用的 `integration.mjs` 并提示用 `--all` 跑全量。测试清单取自 server-main 的 `test:integration`，规则见 [`scripts/ci/integration-tests.mjs`](../scripts/ci/integration-tests.mjs)；这些测试在开发库所在的 PostgreSQL 上各自建临时库，需要本机数据库可用。有失败项时返回非零。挑选规则与 CI 共用 `scripts/ci/detect-changes.sh` 的分类思路。
- `push:main`：在本机 `push` 锁内依次 fetch、确认本地包含远端最新提交（不自动 rebase）、列出待推送提交及归属、运行 `check:local`（参数原样转交，如 `--e2e`）、推送到 `origin/main`；任一步失败即停止。工作区有未提交改动时，检查在临时 worktree 中对待推送提交运行（`--in-place` 强制原地，`--keep-worktree` 保留现场），推送检查过的提交号。待推送提交是否都属于本会话仍需运行前确认。
- `session claim|done|list|who|own`：多会话认领与提交归属，认领写在本机 `.artifacts/COORDINATION.md`，归属记在 Git 公共目录 `tixxin-sessions/`，见[认领与提交归属](development.md#认领与提交归属)。
- `release:prepare <版本> [--dry-run] [--push] [--tag]`：发版准备。校验新版本大于上一个标签、三处 `package.json` 版本一致且无未提交改动；把 `changes/` 下的片段合进 `CHANGELOG.md` 的「未发布」，改成带日期的版本段落（用过的片段随版本提交删除），并在「升级说明」补上可从改动推出的陈述（测试版提示、未改动的环境与编排、无迁移、内容包版本未变）；自上一个标签以来新增迁移、改了 `deploy/` 与编排或内容包升版，而「未发布」没有写明时拒绝；列出没改更新日志的 feat/fix 提交供核对。只用 `git commit -- <文件>` 提交这几个文件。`--push` 接着运行 `push:main`，`--tag` 再打附注标签并推送（只用于预发布；正式版等 CI 全绿后手动打标签）。`check:local` 遇到只改版本号与更新日志的提交时只做敏感信息与署名检查。
- `check:secrets`：扫描 Git 已跟踪及未被忽略的未跟踪文件，查找已知 Context7/GitHub 凭据格式和私钥头；命中时只报告文件和行号并返回非零状态。规则有限，不保证发现所有敏感信息，超过 5 MiB 的文件会跳过。

## 业务与浏览器测试

| 命令                       | 实际执行                                                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `test:e2e`                 | `node scripts/dev/with-lock.mjs build -- corepack pnpm run test:e2e:steps`                                                                   |
| `test:e2e:steps`           | `corepack pnpm --filter server-main build && corepack pnpm --filter web-blog build && node src/backend/server-main/tests/browser-runner.mjs` |
| `test:e2e:run`             | `node scripts/dev/with-lock.mjs build -- node src/backend/server-main/tests/browser-runner.mjs`                                              |
| `test:subscription-domain` | `corepack pnpm --filter @tixxin/subscription-domain test`                                                                                    |

`test:e2e` 依次构建后端和前端，再由浏览器运行器启动隔离环境执行 Playwright 回归，例如 `corepack pnpm test:e2e sustainable-admin.spec.ts --browser=all`；点名多个 spec 时每个文件各用一套隔离环境，与全量运行一致。需要 PostgreSQL、创建临时数据库的权限和对应的 Playwright 浏览器；测试写入隔离数据、启动临时前后端，运行器只清理本次拥有的资源。

`test:e2e` 与 `test:e2e:run` 在本机 `build` 锁内运行（CI 不加锁），另一会话正在构建或回归时排队；`test:e2e:steps` 是锁内执行的步骤，不直接调用。

`test:e2e:run` 省略两端构建，参数和隔离要求相同；必须已有与当前源码一致的两端生产构建，不能把旧构建的结果当成最新源码的验证。

`test:subscription-domain` 运行 `src/shared/subscription-domain/` 中共享订阅领域逻辑的测试，不代替后端订阅接口、持久化或浏览器流程测试。

## 部署流程试装

| 命令           | 实际执行                                      |
| -------------- | --------------------------------------------- |
| `trial`        | `bash scripts/release/local-trial.sh install` |
| `trial:update` | `bash scripts/release/local-trial.sh update`  |
| `trial:status` | `bash scripts/release/local-trial.sh status`  |
| `trial:down`   | `bash scripts/release/local-trial.sh down`    |

用当前代码在本机构建四个镜像与部署包，交给同一个 `install.sh` 与 `tixxin` 安装和升级，只把下载源换成仓库 `.artifacts/local-trial/download/`，用于发版前体验安装、升级、备份等部署流程本身；新页面与功能仍用 `dev:all` 开发。试装站点固定在 `~/tixxin-blog-dev`（`TIXXIN_TRIAL_DIR` 可覆盖）、项目 `tixxin-dev`、`https://localhost:9443`，不影响官方试用与开发数据库。`--yes` 使用默认回答，`trial --from-release <版本>` 改装官方版本以体验升级到当前代码；`trial:down` 只清理该项目与 `*-dev.*` 镜像标签。用法与约定见[本地开发与测试](development.md#本地构建试装)。

## 文档截图

| 命令               | 实际执行                                   |
| ------------------ | ------------------------------------------ |
| `docs:screenshots` | `node scripts/docs/readme-screenshots.mjs` |

重新生成 README 截图：首页、朋友圈、文章页在 2560×1440 视口（像素密度 1）下、手机端在 390×844（3 倍）下，分别截浅色与深色，合成为左上浅色、右下深色的对角线分割图，写入 `docs/assets/screenshots/nexus-*.jpg`。默认在 `.artifacts/readme-screenshots/` 下用当前 HEAD 的独立工作树构建生产前端，不受工作区未提交改动和开发调试按钮影响，复用 `dev:all` 后端的演示数据，因此运行前需要后端就绪；全程约 3 分钟，结束后删除工作树与中间文件。`--base-url` 直接截已在运行的站点并跳过构建，`--api` 指定演示数据所在的 API，`--out` 改写输出目录（试跑或对比时用），`--keep` 保留中间文件。脚本只生成图片、不改动 Git，检查无误后再提交。

## 常用组合

| 场景               | 命令                                                              |
| ------------------ | ----------------------------------------------------------------- |
| 日常完整开发       | 先 `corepack pnpm dev:check`，再按需 `corepack pnpm dev:all`      |
| macOS 分窗看日志   | 自检后 `corepack pnpm dev:terminal`，完成后再次自检               |
| 查看数据库状态     | `corepack pnpm db:dev status`                                     |
| 预览前端生产构建   | `corepack pnpm build`，然后 `corepack pnpm preview`               |
| 发版前试装部署流程 | `corepack pnpm trial`，改代码后 `trial:update`，结束 `trial:down` |
| 前端单元测试       | `corepack pnpm --filter web-blog test`                            |
| 后端检查与单元测试 | `corepack pnpm --filter server-main lint`、`typecheck`、`test`    |

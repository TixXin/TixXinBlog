### 升级说明

- 正式版，从 0.5.3 升级时一并包含 0.6.0-beta.1 至 beta.4 的全部变化，逐项说明见下方各测试版段落。`install.sh` 与 `tixxin update` 默认取 0.6.0
- 自 0.5.3 起累计一项数据库迁移（`20261203080000_add_admin_api_tokens`），`tixxin update` 升级前会自动完整备份：新增 `admin_api_token`（管理员个人访问令牌）与 `api_idempotency_record`（外部写入幂等记录）两张表，不改变既有业务表结构；个人访问令牌不进入内容包，完整备份恢复时自动吊销
- 编排与环境模板新增可选 `BACKUP_TRANSFER_DRIVER` / `BACKUP_S3_*` 变量（S3/R2 异地备份，默认关闭，完全兼容既有 `BACKUP_TRANSFER_URL/TOKEN`）与 `deploy/compose.agent.yaml`（后台一键升级，默认关闭，需在含 systemd 的 Linux 服务器上显式执行 `sudo tixxin agent enable` 开启）；既有站点升级无需修改 `.env`
- 内容包导出与兼容范围不变（仍为 v20，接受 v1–v20）

### 新增

- **外部自动化写作链路**：后台「账号安全」页支持签发最小权限个人访问令牌（PAT，`Bearer txb_...`，草稿权限硬兜底禁止直发），文章与闪念写入支持 `Idempotency-Key` 幂等防重；配套零重型依赖 `tixxin-cli`、Agent Skill（`tixxin-publish`、`tixxin-cover-image`）、stdio MCP Server 与 Mac 本机 Agent 会话随机定时总结发布器 `tools/session-digest/`。
- **编辑部级 Markdown 与 Mermaid 图表**：文章正文原生支持 Mermaid 12 图表（顶层 `htmlLabels: false` 纯 SVG 安全净化渲染、按需懒加载、明暗主题自动重绘、图表/源码切换、放大预览与源码复制）、GitHub Alerts 提示框、任务列表与带标题代码块，全面优化长文排版视觉层次。
- **自动完整备份直传 S3 / Cloudflare R2**：零依赖 AWS SigV4 客户端、逐文件 `x-amz-content-sha256` 校验、≥64 MiB 自动分片上传与失败中止、`complete.json` 原子标记，并提供 `operations.mjs check-transfer` 只读探针及后台运行状态脱敏展示。
- **后台一键升级（systemd 代理）**：不挂载 Docker socket，通过单向权限隔离的通信目录与 `tixxin agent enable | disable | status` 触发既有 `tixxin update <版本> --yes`；接口仅限浏览器管理员会话且需现场核验密码并写入 `system.upgrade` 审计日志，后台弹窗支持阶段进度、日志查看与重启窗口 502 自动重连。

### 安全

- 覆盖生产依赖安全通告涉及的依赖版本（`cross-spawn`、`ws`、`tar` 与 `dompurify ^3.5.0`）。

### 新增

- 新增极薄命令行发布工具 `tools/tixxin-cli/`（`corepack pnpm blog:cli`）、配套 Agent Skill（`tixxin-publish`）与零依赖 stdio MCP Server（`corepack pnpm blog:mcp`），统一复用 PAT 鉴权、自动维护 `X-Content-Context` 与幂等键，默认以草稿写入并支持文章 7 天预览链接。
- 新增与博客后端解耦的 Mac 本机 Agent 会话随机定时总结与发布器 `tools/session-digest/`（`corepack pnpm digest`），支持 Claude Code / Codex / Antigravity / Cursor 白名单增量采集、确定性密钥阻断与 PII 脱敏、防流水账价值路由、可插拔 LLM（含本机 `agy-cli` / `claude-cli` 零额外 Key 方案）与通知，以及兼容合盖休眠唤醒补跑的 `launchd` 随机时间调度。

### 安全

- 覆盖安全公告涉及的依赖版本（`cross-spawn`、`ws` 与 `tar`）。

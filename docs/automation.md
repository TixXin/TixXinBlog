# 自动化发布、PAT 令牌、CLI / MCP 与本机 Agent 会话总结

本文说明如何在保证最小权限、草稿优先与隐私脱敏的前提下，通过 **个人访问令牌（PAT）**、**极薄 CLI / Agent Skill**、**极薄 MCP Server** 与 **Mac 本机 Agent 会话随机定时总结器** 将本地研发笔记沉淀到 TixXinBlog。

> 本方案适用于带运行中后端的动态部署。若使用[静态发布](static-publish.md)且无常驻后端，应改走[内容仓库](content-repo.md)与 Git 推送构建。

---

## 一、在后台创建最小权限 PAT

1. 使用博主账号登录后台，进入 **账号安全（`/admin/account`）** 的 **API 令牌（PAT）** 区块。
2. 填写令牌名称（如 `mac-session-digest`）和有效期（建议 `90 天`），点击 **推荐：仅草稿与上传** 预设。
3. 点击 **生成令牌**，立即复制一次性明文令牌（格式 `txb_...`）。数据库只保存 SHA-256 哈希，离开页面后无法再次查看明文。

### 权限边界与安全硬兜底

| 权限域 | 作用 |
| :--- | :--- |
| `posts:read` / `posts:write_draft` / `posts:publish` | 读取文章、写入文章草稿与签发 7 天预览链接、发布/修改已发布文章 |
| `moments:read` / `moments:write_draft` / `moments:publish` | 读取朋友圈、写入草稿、发布朋友圈 |
| `flashes:read` / `flashes:write_draft` / `flashes:publish` | 读取闪念、写入闪念草稿（需显式 `isDraft: true`）、发布闪念 |
| `media:upload` | 上传受管图片 |

- 仅有 `*:write_draft` 权限时，请求直接发布或修改已发布内容会被服务端 403 硬拒绝。
- PAT 严禁访问改密、会话管理、PAT 增删、站点设置、备份恢复、审计日志及任何删除接口，一律返回 403。
- 完整备份恢复时会自动吊销所有有效 PAT，且不进入内容包。

---

## 二、极薄 CLI 与 Agent Skill

CLI 位于 [tools/tixxin-cli/bin/tixxin-blog.mjs](../tools/tixxin-cli/bin/tixxin-blog.mjs)，零额外第三方依赖，默认全部以**草稿**写入，自动获取并刷新 `X-Content-Context`，支持 `Idempotency-Key` 幂等与 `--dry-run`。

### 1. 保存本机配置（`0600` 权限）

```sh
corepack pnpm blog:cli config set --url https://<你的博客域名> --token txb_<你的PAT>
corepack pnpm blog:cli whoami
```

也可改用环境变量 `TIXXIN_BLOG_URL` 和 `TIXXIN_API_TOKEN`（优先于配置文件）。

### 2. 常用命令

```sh
# 查看站内已有专栏与标签
corepack pnpm blog:cli taxonomy list

# 试跑（不发网络请求）
corepack pnpm blog:cli post create --title "排查记录" --file ./note.md --dry-run

# 创建文章草稿并签发 7 天免登录预览链接
corepack pnpm blog:cli post create \
  --title "PostgreSQL 索引排查复盘" \
  --summary "一次真实慢查询的定位与验证" \
  --folder "技术笔记" --category tech --tags "PostgreSQL,复盘" \
  --file ./note.md --idempotency-key "post-2026-12-03-pg" --preview-link

# 创建朋友圈草稿与闪念草稿
corepack pnpm blog:cli moment create --content "完成了自动化写作链路。" --topics "折腾记录"
corepack pnpm blog:cli flash create --content "launchd 唤醒会合并补跑一次。" --type memo --tags "macOS"

# 上传受管图片
corepack pnpm blog:cli media upload ./cover.png --alt "示意图"
```

### 3. 配套 Agent Skill

终端 Agent（Claude Code、Codex、Antigravity 等）可直接参考 [tools/tixxin-cli/skills/tixxin-publish/SKILL.md](../tools/tixxin-cli/skills/tixxin-publish/SKILL.md)，让 Agent 在对话中安全调用 CLI 写入草稿与签发预览链接。

---

## 三、极薄 MCP Server（交互式写作）

MCP Server 位于 [tools/tixxin-cli/mcp/server.mjs](../tools/tixxin-cli/mcp/server.mjs)，使用标准 stdio JSON-RPC 2.0，复用同一套 PAT API 客户端，暴露 8 个精选工具：`tixxin_whoami`、`tixxin_list_taxonomy`、`tixxin_list_recent_content`、`tixxin_create_post_draft`、`tixxin_get_post_preview_link`、`tixxin_create_moment`、`tixxin_create_flash`、`tixxin_upload_media`。

在 Claude Desktop / Cursor / Antigravity 的 MCP 配置中加入：

```json
{
  "mcpServers": {
    "tixxin-blog": {
      "command": "node",
      "args": ["/绝对路径/TixXinBlog/tools/tixxin-cli/mcp/server.mjs"],
      "env": {
        "TIXXIN_BLOG_URL": "https://<你的博客域名>",
        "TIXXIN_API_TOKEN": "txb_<你的PAT>"
      }
    }
  }
}
```

---

## 四、Mac 本机 Agent 会话随机定时总结与发布器

本机总结器位于 [tools/session-digest/](../tools/session-digest/)，与博客后端完全解耦。

### 核心机制

1. **多 Agent 只读增量采集**：支持 Claude Code（`~/.claude/projects`）、Codex CLI（`~/.codex/sessions`）、Antigravity（`~/.gemini/antigravity/brain`）与 Cursor（`workspaceStorage`），并可选结合白名单仓库当日 `git log --stat`；维护本地 `state.json` 游标增量读取。
2. **三道安全防线**：
   - **严格目录白名单**：默认 `allowedWorkspaces: []`，未显式配置允许公开总结的项目路径前不扫描任何目录。
   - **确定性前置与发布前双道脱敏**：正则与高熵检测拦截私钥、API Key、JWT、Cookie、数据库连接串（命中直接阻断片段）；自动将本机路径、内网 IP、邮箱与手机号替换为安全占位符。
   - **分级发布**：文章始终仅写 `draft` 并附带 7 天预览链接；朋友圈和闪念默认同样 `draft`（仅当显式配置 `publish.allowDirectPublish` 且 PAT 具备对应 publish 权限才直发，并受每日条数上限约束）。
3. **防流水账分流**：支持本机已登录的 **Antigravity CLI（`agy-cli`，零额外 API Key）**、`claude-cli`，以及 OpenAI 兼容 / Anthropic / Gemini（及离线 `mock`）总结器；无高价值内容时静默 `skip`。
   ```json
   "llm": {
     "provider": "agy-cli",
     "binPath": "~/.local/bin/agy",
     "model": ""
   }
   ```
4. **macOS `launchd` 随机时间调度**：每 15 分钟唤醒一次极轻 `scheduler tick`，比对当日随机生成的目标时间（默认 `19:00`–`23:30`）——未到点或今日已跑则毫秒级退出；合盖休眠错过目标时间后，唤醒联网自动补跑一次且依靠幂等键防重。

### 3 步快速启用

```sh
# 1. 初始化配置（随后编辑 ~/.config/tixxin-digest/config.json，填入 allowedWorkspaces 与 llm 配置）
corepack pnpm digest init-config

# 2. 试跑确认白名单、脱敏与路由输出（不写博客、不改状态）
corepack pnpm digest run-now --dry-run

# 3. 确认无误后安装 macOS LaunchAgent（随时可 uninstall 或查看 status）
corepack pnpm digest launchd install
corepack pnpm digest launchd status
```

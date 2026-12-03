---
name: tixxin-publish
description: 使用 tixxin-blog CLI 安全向 TixXinBlog 写入文章草稿、朋友圈、闪念、上传图片并签发草稿预览链接；适用于终端 AI Agent（Claude Code、Codex、Antigravity 等）协助整理写作或自动汇总。
---

# TixXinBlog 发布技能（CLI 优先）

## 核心原则

1. **默认草稿优先**：除非用户明确要求公开发布且 PAT 拥有对应 `*:publish` 权限，否则始终以默认草稿模式写入（`post create`、`moment create`、`flash create` 默认均为草稿）。
2. **先对齐站内分类**：创建文章前先运行 `taxonomy list`，优先复用博主已有的专栏（`folder`）和标签（`tags`）。
3. **长文附带预览链接**：创建文章草稿时加 `--preview-link`，将 7 天免登录预览链接交由博主审阅后再到后台发布。
4. **配图与封面优先用站内受管媒体**：为文章制作封面时，参考仓库技能 `.agents/skills/tixxin-cover-image/SKILL.md`（16:9、纯视觉无文字、重心略偏右、暗色克制编辑部风格），通过 `media upload` 上传后将返回的 `/api/v1/media/<uuid>.webp` 写入 `--cover`。
5. **可重试幂等**：自动化或脚本调用时始终携带确定性的 `--idempotency-key`（文章/闪念）或 `--request-id`（朋友圈 UUID v4），避免网络重试重复创建。
6. **严禁泄露隐私与凭据**：提交前确认正文不含本机绝对路径、API Key、内网地址或未公开项目细节。

## 凭据来源

CLI 优先读取环境变量，未设置时读取 `~/.config/tixxin-cli/config.json`（`0600` 权限）：
- `TIXXIN_BLOG_URL`：博客站点地址（如 `https://blog.example.com`）
- `TIXXIN_API_TOKEN`：在后台 `/admin/account` 签发的 `txb_...` 个人访问令牌（推荐勾选“仅草稿与上传”预设）

## 常用命令

```sh
# 1. 检查连通性与当前 PAT 权限域
node tools/tixxin-cli/bin/tixxin-blog.mjs whoami --json

# 2. 查看现有专栏与标签
node tools/tixxin-cli/bin/tixxin-blog.mjs taxonomy list --json

# 3. 上传配图并获取站内受管媒体地址
node tools/tixxin-cli/bin/tixxin-blog.mjs media upload ./cover.png --alt "架构示意图" --json

# 4. 创建文章草稿并签发 7 天预览链接（先 --dry-run 确认载荷）
node tools/tixxin-cli/bin/tixxin-blog.mjs post create \
  --title "文章标题" \
  --summary "一句话摘要" \
  --folder "技术笔记" \
  --category tech \
  --tags "Node.js,架构" \
  --file ./draft.md \
  --idempotency-key "post-2026-12-03-topic" \
  --preview-link --json

# 5. 创建朋友圈草稿
node tools/tixxin-cli/bin/tixxin-blog.mjs moment create \
  --content "今天把博客的 PAT 与自动化发布链路打通了。" \
  --topics "折腾记录,博客" \
  --device "MacBook" --json

# 6. 创建闪念草稿
node tools/tixxin-cli/bin/tixxin-blog.mjs flash create \
  --content "launchd 的 StartCalendarInterval 在合盖唤醒后会自动合并补跑一次。" \
  --type memo \
  --tags "macOS" \
  --idempotency-key "flash-2026-12-03-launchd" --json
```

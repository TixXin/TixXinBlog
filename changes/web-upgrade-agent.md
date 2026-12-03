### 升级说明

- 后台一键升级默认关闭，不影响既有站点编排与手动部署；需在含 systemd 的 Linux 服务器上显式执行 `sudo tixxin agent enable` 开启，不含数据库迁移，内容包仍为 v20

### 新增

- `tixxin` 新增 `agent enable | disable | status` 子命令与独立编排 `deploy/compose.agent.yaml`：通过单向权限隔离的通信目录与宿主机 `systemd .path` / `.service` 单元触发既有 `tixxin update <版本> --yes`（不挂载 Docker socket），严格校验语义化版本号升序、10 分钟冷却与 `.tixxin.lock` 锁，若本机已存在目标镜像自动附加 `--no-pull`，严格按退出码落盘成败。
- 后端新增 `GET/POST /admin/operations/upgrade` 接口：仅限浏览器管理员会话调用（PAT 返回 403），发起升级前现场核验管理员密码并写入审计日志（`system.upgrade`，不记录密码明文）。
- 后台顶栏版本弹窗在代理启用后提供「一键升级」按钮、管理员密码二次确认、阶段进度、日志尾部查看与重启窗口 502 自动重连；未启用时保持原有命令行复制体验。

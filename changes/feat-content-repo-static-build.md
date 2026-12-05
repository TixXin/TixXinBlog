### 新增

- 支持以 Git 内容仓库为事实源直接构建静态站（`corepack pnpm static:build --repo <仓库目录>`）：在一次性临时空库自动执行迁移与站点重建、启动只读后端并导出完整静态产物、分享卡片与受管图片变体，结束后自动清理临时库。
- 内容仓库新增本地图片登记命令 `corepack pnpm content:repo media-add`：按后端同一规范校验 PNG/JPEG/WebP、剥离元信息重编码为受管 WebP，按 SHA-256 幂等去重并输出站内引用地址。
- 静态发布支持可选的 `redirects.yaml`（或 `--redirects`）声明自定义站内 301/302 重定向，同步生成 Cloudflare `_redirects` 与 EdgeOne `edgeone.json`。
- 后端新增仅限空库的维护命令 `corepack pnpm --filter server-main site:rebuild --pack <内容包.json> [--apply]`（不暴露 HTTP 路由），保留来源编号、发布状态、时间、地址与关联关系并同步自增序列。

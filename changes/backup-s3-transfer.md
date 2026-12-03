### 升级说明

- 编排与环境模板新增可选 `BACKUP_TRANSFER_DRIVER` 与 `BACKUP_S3_*` 变量，默认值保持关闭且完全兼容既有 `BACKUP_TRANSFER_URL/TOKEN` 配置，不含数据库迁移，内容包仍为 v20

### 新增

- 自动完整备份支持直传 S3 兼容对象存储（Cloudflare R2、AWS S3、MinIO 等）：零依赖 AWS SigV4 签名、逐文件 `x-amz-content-sha256` 校验、大文件分片上传与失败自动中止，上传完成并核对清单后写入原子标记 `complete.json`。
- 运行任务脚本新增只读探针 `operations.mjs check-transfer`，可在不写入对象的前提下校验异地备份配置与 S3 桶连通性。
- 后台「运行状态」页展示脱敏后的异地备份传输状态（未配置 / 自建接收器 / S3 / R2 对象存储）。

### 升级说明

- 环境文件与容器编排不变；若已在 `0.6.0` 上运行过 `sudo tixxin agent enable`（旧单元名末尾带连字符），升级前先执行 `sudo tixxin agent disable`，完成 `tixxin update 0.6.1` 后再执行 `sudo tixxin agent enable`。

### 修复

- 修复 `tixxin agent` 清洗 `RELEASE_PROJECT` 生成 systemd 单元名时将末尾换行转换为连字符的问题（统一生成 `tixxin-upgrade-<项目名>.path`）。

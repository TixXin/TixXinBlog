### 修复

- 修复后台点击「重新检查」更新（`/api/releases.json?refresh=1`）时响应仍带 `max-age=300`，导致提前点过一次后在 5 分钟节流解除时仍被浏览器缓存命中旧结果的问题（改为返回 `private, no-store`）。

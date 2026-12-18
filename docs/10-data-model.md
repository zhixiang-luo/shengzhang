# 数据模型与迁移

字段基线以 [技术架构的本地/服务端数据表](./09-technical-architecture.md#53-本地数据表) 为唯一结构来源。本文件只补充关系、约束、迁移和恢复规则，避免重复维护字段清单。

## 1. 核心关系

```mermaid
erDiagram
  CATEGORIES ||--o{ CATEGORIES : "parent"
  CATEGORIES ||--o{ TRANSACTIONS : "category"
  VOICE_BATCHES ||--o{ TRANSACTIONS : "batch"
  USERS ||--o{ REFRESH_TOKENS : "sessions"
  USERS ||--o{ BACKUPS : "snapshots"
```

- 一级分类 `parent_id = NULL`，二级分类引用一级分类。
- 交易只引用分类 ID；分类改名不改写历史显示。
- 同一语音批次共享 `voice_batch_id`，`voice_entry_index` 保留原始顺序。
- 屏幕识别账单使用 `source = 'screen'`，`captureId` 直接作为账单 `id`；不建立第二张草稿业务表。
- 服务端 `users` 不直接关联交易明细，交易只存在于加密备份对象。

## 2. 领域不变量

- `amount_minor > 0` 且为整数；退款和冲正使用收入分类表达。
- `type` 只有 `expense/income`。
- `currency` MVP 固定 `CNY`。
- 一级分类必须与交易 `type` 一致，二级分类必须属于该一级分类。
- 语音批次 1–5 笔；所有条目必须在同一 SQLite 事务中写入。
- 缺金额时不能入账。
- 交易来源只能是 `voice | manual | screen`；屏幕识别账单金额必须为正安全整数，备注自动 trim。
- `occurred_at` 新写入及恢复统一用 UTC 毫秒 ISO，日分组按设备当前时区计算。旧偏移时间按实际时刻参与范围、排序和翻页。数据库版本保持 v3。
- 软删除后列表和统计默认过滤，但备份保留 `deleted_at` 供撤销和审计。
- 分类被引用后不可物理删除，只能归档。

## 3. 查询与索引

- 账本首页按本地月份范围查库，使用 `transactions_occurred_at_idx`。游标包含 `occurred_at`、`created_at` 和 `id`，每批最多返回 60 笔。
- 日明细：按本地日起止换算 UTC 范围。
- 首页与统计由 SQLite 聚合整月、整日及分类金额，完整汇总独立于列表分页。
- 语音撤回：按 `voice_batch_id` 一次查询；仅撤销未单独修改的条目。
- 屏幕识别幂等：写入前按 `captureId` 查询同一主键；已存在时直接返回既有 ID，不更新、不新增，确保同一草稿只入账一次。
- 分类排序：`(type, parent_id, sort_order)`。
- 账单搜索按条件读取分页明细和完整匹配笔数。关键词覆盖备注和两级分类名，金额范围在整数分上比较。读取复用 SQLite v3 的表和索引。
- 月度回顾：读取目标月与上月的未删除账单，在领域层聚合；不为回顾新增冗余表或持久化派生指标。

## 4. SQLite 迁移

1. 每个 schema 变化新增 migration，不修改已发布 migration。
2. 迁移在事务中执行；失败回滚，不更新 `schema_migrations`。
3. App 启动时读取版本并顺序应用。
4. 升级前创建内部备份；成功迁移后保留至下一次成功启动。
5. 任何迁移都必须覆盖：空库、上一版本 fixture、已有自定义分类、软删除账单。

### 4.1 v3：付款页识别来源

`0.3.0` 新增 migration v3，将 `transactions.source` 的 CHECK 从 `voice/manual` 扩展为 `voice/manual/screen`：

1. 在 `BEGIN IMMEDIATE` 事务中创建 `transactions_v3`，保留全部列、CHECK、外键和索引。
2. 原样复制 `transactions` 数据，包括软删除记录和语音批次引用。
3. 删除旧表、重命名新表、重建四个账单索引，再提交事务。
4. 写入 `schema_migrations(version=3)`，最后把 `PRAGMA user_version` 设为 3。

迁移测试必须验证旧版 `voice/manual` 行完整保留、`screen` 行可写、分类/语音批次外键有效，以及重复执行 migration handler 不会破坏数据。

## 5. 备份与恢复

- `0.1.7` 本地备份格式、字段和事务写入顺序以 [本地数据备份与恢复](./31-local-data-portability.md) 为事实来源。
- `0.1.8` 搜索匹配、输入校验和隐私边界以 [账单搜索规格](./32-ledger-search.md) 为事实来源。
- `0.2.0` 月度聚合、空月份和分享摘要以 [月度回顾与隐私分享卡](./33-monthly-review.md) 为事实来源；本轮无 schema 迁移。
- `0.3.0` 屏幕识别账单、`captureId` 幂等和 SQLite v3 以 [付款页快捷记账规格](./35-payment-screen-capture.md) 为事实来源。
- 本地 JSON 文件包含分类、语音批次、账单、应用设置、计数和 `fnv1a32` 完整性校验。
- 恢复前先验证 schema、计数、分类层级、账单分类引用和语音批次引用。
- 恢复在独立连接的 `BEGIN IMMEDIATE` 事务中复核预览版本并分批覆盖可携带表，失败或取消整体回滚。
- 未来上传前再把本地 JSON 规范化、计算 SHA-256、加密和 gzip。
- 服务端校验格式版本、大小、计数和 checksum，再写入私有对象存储。
- 下载后在临时库重放；全部通过才替换当前 SQLite。
- 恢复不会自动合并两份账本。本机有数据时必须由用户选择覆盖或放弃。

## 6. 数据保留

- 本地账本：用户主动删除前保留。
- 录音：请求完成即删除，不进入数据库。
- 转写：只在请求内存中存在，不持久化。
- 分享卡 PNG：只存在于应用临时目录，系统分享调用结束后清理；不进入账本、JSON 备份或云端。
- 付款页截图：只存在于 `noBackupFilesDir/screen-capture/`，最长 5 分钟；读取、保存、取消、过期或下次启动时清理。截图路径、页面无障碍原文和 OCR 正文不进入账单、JSON 备份、CSV、日志或服务端。
- 云备份：每账号保留最近一份有效快照；旧对象在事务成功后清理。
- 登录令牌：refresh token 只保存哈希，到期或撤销后清理。
- 语音额度：按安装哈希和日期保留计数，不保存原始安装 ID。

### 导入来源

在本地 `app_settings` 保存第三方导入行的文件标识、可选来源流水号索引和首次导入的对照信息。账单和索引同时提交。导入的账单按本机手动记录保存，适配现有备份格式。见 [追加导入规则](./31-local-data-portability.md)。

# 安全策略

## 报告安全问题

请不要通过公开 Issue 报告可能泄露账单、录音、Token、账号或服务器权限的问题。

请使用 GitHub 仓库的 [Security advisories](https://github.com/zhixiang-luo/shengzhang/security/advisories/new) 私密报告功能，并提供：

- 受影响版本或提交；
- 复现步骤；
- 可能的影响；
- 建议的修复方向。

## 依赖安全复核

仓库有两份独立的依赖锁文件。应用、网关和共享包由根目录的 pnpm 工作区管理。宣传视频工具另用 npm，位于 `design/video/shengzhang-shotcraft`。从仓库根目录可分别检查这两份锁文件。

```sh
pnpm audit
npm --prefix design/video/shengzhang-shotcraft audit
```

在干净的检出目录里，可用 `pnpm install --frozen-lockfile` 安装主工程，按 README 运行全量测试。视频工具可用 `npm --prefix design/video/shengzhang-shotcraft ci --ignore-scripts` 安装，再运行 `npm --prefix design/video/shengzhang-shotcraft run typecheck`。

现有 CI 会在 Dependabot 提交的合并请求安装依赖前审计这两份锁文件。发现中危及以上问题时检查失败，便于发现上游补丁升级引入的旧依赖。

主工程按调用方和间接依赖的主版本限定修复范围，视频工程按对应的 Remotion 版本限定。升级 React Native SVG、Expo 指纹工具、TypeScript ESLint 或 Remotion 时，复查各自的 `overrides`、实际解析版本和兼容性。上游已正常引入修补版本后可以移除对应覆盖。合入主分支后，再用 GitHub 的原告警编号核对修复状态。

## 项目安全边界

- 密钥只允许存放在服务端环境变量或密钥管理系统中；
- 开源仓库和移动端不得包含供应商密钥；自部署者应使用自己的账号与额度；
- 维护者提供的线上 API 不属于 MIT 源码许可的一部分，并可能受额度、限流和停用策略约束；
- 录音只用于本次识别，不长期保存；
- 日志不得记录录音、转写正文、账单明细、Token 或微信用户标识；
- 云备份必须按用户隔离、禁止公开读取并加密存储；
- 移动端不得包含模型或对象存储密钥。

## 付款页快捷记账与屏幕数据

- 无障碍服务只观察窗口来源，不后台遍历页面正文；只有用户主动点击磁贴、系统动作或分享单图时才采集。
- 截图默认在内存中处理；首次云端识别前必须单独征得同意，关闭后立即拦截待上传任务和在途请求。
- 手机只调用声账 `/v1/screen-bill/parse`，供应商 Key 只在服务端；网关不落图、不记录正文或模型输出，响应使用 `no-store`。
- 分享副本只短期保存在应用私有目录，保存/取消/到期后清理；不写入相册、账本、JSON、CSV、日志或备份。
- 服务端和供应商的数据保留、训练使用、内容审核与跨境条款必须在上线前核对并更新隐私政策；未完成前不得宣传“零留存”。
- `FLAG_SECURE` 和安全窗口不能绕过；不申请 `SYSTEM_ALERT_WINDOW`，不监听支付通知或读取剪贴板。

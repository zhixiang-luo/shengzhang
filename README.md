<p align="center">
  <img src="design/exports/brand-lockup.png" alt="声账：说一句，就记好。" width="620" />
</p>

<p align="center">
  <a href="https://github.com/zhixiang-luo/shengzhang/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/zhixiang-luo/shengzhang/actions/workflows/ci.yml/badge.svg" /></a>
  <img alt="Expo 58" src="https://img.shields.io/badge/Expo-58-292624?logo=expo&logoColor=white" />
  <img alt="React Native 0.88" src="https://img.shields.io/badge/React_Native-0.88-61DAFB?logo=react&logoColor=111111" />
  <img alt="TypeScript 6" src="https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white" />
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-E89A96" /></a>
</p>

<p align="center">
  <b>按住说出今天的花销，松手就记下。想查上月的打车费，在搜索里问一句。</b><br/>
  <a href="https://bigai.xin/shengzhang/">官网与互动示例</a> ·
  <a href="https://github.com/zhixiang-luo/shengzhang/releases/tag/v0.3.5">下载 Android 0.3.5</a> ·
  <a href="docs/发布/0.3.5.md">升级说明</a> ·
  <a href="docs/README.md">开发文档</a>
</p>

[![声账交互示例，早餐十二、地铁三块、咖啡十八](preview/website-035.png)](https://bigai.xin/shengzhang/#demo)

**已经装了旧版？** 先在「设置 → 数据安全」导出 JSON 并保存好，再打开新版 APK，选择覆盖更新。**不要卸载旧版或清除数据。** 安装后核对账本和版本。详见[安装、备份和恢复步骤](docs/发布/0.3.5.md)。

## 在声账里试一试

| 想做的事 | 操作 |
| --- | --- |
| 同时记几笔 | 按住记账说「早餐十二，地铁三块，再加一杯咖啡十八」。一次 1 至 5 笔。结果有疑点时按提示核对，保存后可短时撤销 |
| 算上月打车费 | 搜索框输入「上月打车花了多少」，提交后查看全部匹配金额，点开每条明细核对 |
| 找到刚补录的账 | 在搜索里切换到「最近记入」，保留原来的消费日期 |
| 看本月哪里花多了 | 在统计里打开月度回顾，点变化最大的支出分类查看本期明细 |
| 换手机 | 导出 JSON，选回文件试恢复，确认与本机一致。正式恢复会替换目标机的账本 |

**适用范围**　Android 11 及以上，简体中文、人民币、个人账本。iOS 暂无公开下载。无需登录。手动记账、查账、统计和试恢复可离线使用。账本在本机，当前没有自动云备份。JSON 含明文历史数据，请私密保存。

语音记账通过网关做云端转写和结构化提取。Android 付款页快捷记账需用户主动触发，识别时提交当前压缩截图和分类。可以关闭匿名使用统计。[数据说明](docs/07-data-privacy.md) · [模型与服务说明](docs/19-ai-providers.md)

## 为什么做声账

我平时会记账。每次付款后，打开应用、选择分类、输入商品和金额，这些小步骤总会打断手头的事。我希望说一句就能把账记好，也能随时看清这笔钱去了哪里。

这是我作为独立开发者完成的第一个完整应用。从产品定义、交互设计、React Native 客户端、Fastify 语音网关到服务器部署，由我负责整体设计与实现，开发中使用 AI 编程工具辅助编码、测试和整理文档。

## 工程实现

- Expo 58、React Native 0.88、TypeScript 和 SQLite。语音会话统一管理录音、识别、核对、写入和撤销。网关与客户端共用金额和方向规则。
- Kotlin 快捷记账与移动端共用本地账本。重复请求保留原结果，编辑或删除后的记录不会随重试复活。
- 账单按条件分页，同一组筛选单独计算全量合计。试恢复把 JSON 读入临时 SQLite 库，回读并对账。沿用 SQLite v3 和 JSON v1。
- 通过持续集成运行类型检查、静态检查、测试、编译后网关兼容检查和双端 JS 导出。详见[技术架构](docs/09-technical-architecture.md)、[查账](docs/32-ledger-search.md)和[本地数据迁移](docs/31-local-data-portability.md)。

## 本地开发

需要 Node.js 22+ 和仓库指定的 pnpm。复制 `.env.example` 为本机 `.env`，在服务端配置所需的识别服务。请勿将服务商密钥写入客户端或提交到 Git。

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
pnpm --filter @shengzhang/api build
node services/api/scripts/check-compiled.mjs
```

两个终端分别执行 `pnpm dev:api` 和 `pnpm dev:mobile`。Android 原生快捷入口需要包含原生模块的构建。详见[环境配置](docs/13-development-environment.md)。

| 目录 | 内容 |
| --- | --- |
| [apps/mobile](apps/mobile) | 移动端页面、语音会话、SQLite 读写 |
| [services/api](services/api) | Fastify 网关、供应商适配和更新策略 |
| [packages](packages) | 共享契约、领域规则与 Android 原生快捷记账 |
| [deploy/site](deploy/site) | 可直接打开的官网，使用示例数据 |
| [preview](preview) · [prototype](prototype) · [design](design) | 版本预览、早期交互原型及设计资源 |

## 接下来想验证什么

想听听你能否找回刚补记的账、看懂异常金额提示，以及换机前能否独立完成一次备份核对。欢迎通过应用内反馈描述操作步骤、系统版本和看到的提示。请用虚构金额举例。

## 开源与隐私

这是一个开放源代码项目。公开代码的目的，是让用户、开发者和面试官能够看到应用如何工作、账单如何处理，以及哪些数据留在本地、哪些请求会发送到服务端。

请不要在 Issue、截图或提交中上传真实账单、录音、密钥、手机号或微信身份信息。

源码依照 [MIT License](LICENSE) 开放。“声账”名称、Logo、小猪角色和官方视觉独立保留。发布衍生版本时请使用自己的品牌，具体边界见 [TRADEMARK.md](TRADEMARK.md)。

公开源码不包含模型或云服务密钥，也不授予任何人无限调用维护者线上语音服务的权利。自部署者需要在服务端配置自己的供应商账号并承担相应费用。线上 API 应通过安装额度、限流、预算告警和停用开关控制成本，详细规则见 [开源项目运营边界](docs/28-open-source-operations.md)。

## 参与贡献

欢迎提交 Issue、改进建议和 Pull Request。开始前请阅读 [贡献指南](CONTRIBUTING.md) 和 [安全策略](SECURITY.md)。

## English Summary

**Shengzhang** is a voice-first personal bookkeeping app for young users in mainland China. Hold the record button, speak naturally, and the app creates one or more transactions automatically. It combines streaming ASR, LLM-based structured extraction, local-first SQLite storage, manual entry, category management, and monthly statistics in one Expo / React Native application.

This is an independent developer project covering product design, mobile development, backend engineering, AI integration, testing, and deployment.

## License

[MIT](LICENSE) © 2026 zhixiang-luo

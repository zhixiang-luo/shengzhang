# Android 下载目录

该目录只在服务器上保留旧版兼容下载，APK 不提交到 Git。

当前正式下载入口使用 OSS + CDN：

```text
https://download.bigai.xin/releases/shengzhang-0.3.3-preview.apk?download=latest&version=0.3.3
```

网站与 App 更新接口应引用同一个版本化路径。服务器
`/downloads/shengzhang-android-preview.apk` 只作为过渡兼容。

当前线上版本为 `0.3.3 (41)`，文件来自：

```text
apps/mobile/build-production-pig-round.apk
```

发布新构建时，先上传签名后的 APK：

```bash
./deploy/upload-oss-release.sh apps/mobile/build-production-pig-round.apk 0.3.3
```

脚本从 macOS Keychain 读取受限凭据，校验 APK 的 v2/v3 签名块、文件大小和 SHA-256，上传到
`shengzhang-releases/releases/shengzhang-<version>-preview.apk`，再核对 OSS ETag、对象大小和
CDN 响应大小。只在本地检查、不读取凭据也不上传时使用 `--check-only`；覆盖同版本路径时使用
`--force`，并额外刷新 CDN 缓存。随后再更新网站、服务端更新策略和 GitHub Release。
GitHub Release Notes 必须记录版本号、文件大小和 SHA-256。

# 词途 Android

包名 `com.wordtrail.app`，支持 Android 8.0 及以上。应用通过系统 WebView 连接现有词途站点，保留同一套账号、词库与进度；页面更新跟随服务器，原生功能更新通过 APK 安装。需要较新的 Android System WebView（Chromium 123 及以上）。

包含原生英文朗读、安卓返回键、系统栏与键盘适配。首次打开需联网，之后可离线使用网页已缓存的壳和词库分片；未下载的课程仍需联网。手机需安装可用的英语 TTS 声音数据，缺少时按网页提示跳过听力。

## 构建

安装 JDK 17、Android SDK 36 后，在本目录运行：

```sh
./gradlew testDebugUnitTest lintDebug assembleDebug assembleRelease
```

Windows 使用 `gradlew.bat`。Gradle 8.13、Android Gradle Plugin 8.13.2 和 AndroidX WebKit 1.14.0 已固定；Wrapper 及其下载包使用官方 SHA-256 校验。

- `app/build/outputs/apk/debug/app-debug.apk`：开发测试包。
- `app/build/outputs/apk/release/app-release-unsigned.apk`：发布用未签名包，需要持有者签名后安装。

`.github/workflows/android.yml` 自动完成构建、单元测试、Lint 和 Android 35 模拟器真机流程验证，并提供 APK、报告及截图。运行网页语音兼容层测试：

```sh
node --test android/tests/*.test.mjs
```

## 发布签名

发布密钥由应用持有者私下保管，不提交到仓库或上传构建服务。用 Android Build Tools 的 `zipalign -P 16` 对齐，再使用 `apksigner sign` 签名，并执行 `apksigner verify --verbose --print-certs`。密码通过文件或环境传入，避免写进脚本或命令行。升级版本需增加 `versionCode` 并使用同一份密钥；丢失密钥后无法覆盖安装旧版本。

## 连接与权限

线上入口固定为 `https://112.74.52.169/wordtrail/`，使用系统 CA 验证 HTTPS，禁止明文与混合内容。第一方 Cookie 保留登录状态，不额外申请摄像头、麦克风或文件权限。网页与原生只在可信源的主框架通过 WebMessage 通信；外链交给浏览器，证书错误不允许继续访问。

系统 TTS 接口依据 [Android TextToSpeech 文档](https://developer.android.com/reference/android/speech/tts/TextToSpeech)，WebMessage 与文档启动脚本依据 [AndroidX WebViewCompat 文档](https://developer.android.com/reference/androidx/webkit/WebViewCompat)。应用和网页代码同样使用仓库根目录的 MIT 许可证。

# PPT Control · 随身演讲者

电脑浏览器显示 PPTX 或 PDF，手机浏览器同步讲稿、当前页、下一页与计时器，支持双向翻页和指示笔。投影时请在电脑上点「全屏放映」，观众只看见放映画面。

[**直接打开网页版**](https://coolcoldplay.github.io/PPT-Control/) · [下载离线 HTML](https://github.com/coolcoldplay/PPT-Control/releases/latest/download/PPT-Control.html) · [Mac 便携版](https://github.com/coolcoldplay/PPT-Control/releases/latest/download/PPT-Control-Mac.zip) · [Windows 便携版](https://github.com/coolcoldplay/PPT-Control/releases/latest/download/PPT-Control-Windows.zip)

## 用手机看讲稿

1. 电脑打开网页版，拖入 PPTX 或 PDF。第一次可以点「用示例试一试」。
2. 电脑点「连接手机」。手机用系统相机扫码，或打开同一网址，点「用这台设备当遥控器」，输入六位连接码。
3. 核对两边显示的四位数字，确认一致后在电脑上点「确认连接」。请在投影前完成，不要将配对码展示给观众。
4. 确认手机显示正确的备注，电脑点「全屏放映」。手机和电脑都能翻页。电脑按 B 黑屏，Esc 退出全屏。

| 版本 | 如何连接 | 适合场景 |
| --- | --- | --- |
| [网页版](https://coolcoldplay.github.io/PPT-Control/) | 扫码或六位码，需要联网配对。优先使用同一 Wi-Fi 直连 | 临时借用电脑，免安装、免注册 |
| [便携版](https://github.com/coolcoldplay/PPT-Control/releases/latest) | 扫码或六位码，电脑启动本机服务，手机使用浏览器 | 个人热点或可信局域网，可断公网 |
| 单文件 HTML | 两台设备运行同一 HTML，浏览器内双向扫码 | 无公网、自带播放器，单独播放无需相机 |

### 网页版如何处理文稿

原稿在电脑上读取。在线配对使用 Cloudflare Worker 与临时房间，邀请 3 分钟有效，每次一部手机。两端交换临时公钥，浏览器使用 ECDH、HKDF 和 AES-GCM 加密协商信息。电脑确认后才会尝试连接。直连建立后关闭配对通道，备注、文件名、预览图和控制指令经过 WebRTC 传输。

如果会议室禁止设备互访，可以换个人热点，也可在电脑选择「允许加密中转」。选择中转后，两端在浏览器内加密上述演示数据，经 Cloudflare 转发，最长 2 小时。服务商可以看到 IP、连接时间和流量等元数据。程序不在服务器上归档文稿、备注或预览。在线服务有访问频率和资源配额限制。刷新网页或断线未恢复时需重新配对。敏感文稿建议提前下载离线版，在可信环境下使用。

## 手机操作

- **单手翻页**　大号蓝色按钮推进动画或进入下一页。点当前页码跳转。用「防误触」锁定遥控，仍可滚动讲稿和调节字号。
- **分步备注**　在 PowerPoint 的备注中写入 `先讲目的 [下一步] 解释图中的变化 [click] 给出结论`。有单击动画时会高亮对应段落，后退也会同步。没有标记的备注正常显示。动画数与标记数不同时仍可查看全部文字。
- **滑动指示**　点「指示笔」，在蓝色触控板单指滑动。抬手保留光点，换个位置落指可继续滑动。点「居中」复位，再点「指示笔」收起。触控板内横滑不会翻页。黑屏时暂时隐藏光点。
- **计时**　点顶部时钟开始或暂停。打开「更多」可设限时，最后一分钟变为橙色，超时变红。计时和全屏相互独立。
- **看长讲稿**　点备注右侧箭头收起预览。点 A− 或 A+ 改变字号。支持常亮的浏览器在配对后会尝试保持屏幕唤醒。

## 使用便携版

**带电脑去汇报时，推荐便携版。** 两台设备连同一个能互访的 Wi-Fi，也可让电脑连上手机热点。手机不用安装应用或注册账号。

1. Mac 双击 `dist/PPT-Control.app`。Windows x64 双击 `dist/PPT-Control.exe`，放映时保持它打开。若收到 ZIP，先解压。
2. 浏览器里点「用示例试一试」，或拖入自己的 PPTX、PDF。旧版 `.ppt` 需先另存成 `.pptx`。
3. 点「连接手机」。用手机系统相机扫码并在浏览器中打开。不能扫码时，手机浏览器先打开二维码下方的网址，再输入六位连接码。每次邀请有效 3 分钟。
4. 手机和电脑显示的四位数字一致时，电脑点「确认连接」。先核对备注，再全屏投影。请勿向观众展示配对码。
5. 手机按「下一步」播放本页动画，按「下一页」翻页。电脑也可用方向键、空格或翻页笔。按 B 黑屏，按 Esc 退出全屏。网页右上角「退出」可关闭本机连接服务。

访客 Wi-Fi 可能隔离设备。连接失败时，先检查二维码下方的网址是否对应当前上网的网卡，改用个人热点并换一个码。默认局域网传输为 HTTP 和 WebSocket，未加密，请在可信网络使用。便携版只允许一部已确认的手机。电脑页面意外关闭后，已建立过连接的本机服务约 90 秒退出。

## 下载单文件版

点网页右上角「下载离线版 HTML」，或使用 `dist/PPT-Control.html`。直接用电脑浏览器打开即可放映，推荐新版 Chrome 或 Edge。下载包含播放代码、字体资源、解码器与三页中文示例，不含你打开的文稿、演讲备注和连接码。复制给另一台电脑无需携带依赖目录。单独放映可完全断网。

两机配合仍需能互访的局域网。在电脑和手机分别用浏览器打开这份 HTML，电脑选择文稿并点「连接手机」，手机点「用这台设备当遥控器」。用手机网页内的相机扫电脑动态码，再用电脑网页内的相机扫手机回复码。两端保持对准，等页面提示读完。单文件版使用 WebRTC 直连，没有六位码配对服务。手机无法运行本地 HTML 时，请用便携版。

## 放映前的检查

- **有动画时**单独打开 PPTX。网页读取常见单击、同时、上一动画之后的动作，支持出现、淡入淡出、飞入、擦除、缩放、部分强调效果、简单直线路径和部分转场。手机显示动画步骤，预览图不是逐帧回放。复杂触发器、Morph、分段文字、字体、母版和图表可能与 PowerPoint 不同。音视频不完整支持，隐藏页会显示。请先试播。
- **版面优先时**从 PowerPoint 导出同页序 PDF，两份文件一起拖入。电脑显示静态 PDF，手机用 PPTX 的备注。系统会拒绝页数不同的文件。同页数时仍需自己确认页序。PDF 不含 PowerPoint 动画。可随时移除配套文件。
- **大文件**使用分段读取和按需加载缩略图。单文件需小于 2 GiB，这只是输入上限。PPTX 暂不支持 ZIP64 或加密文稿，超大单对象、复杂 XML 和可用内存都会影响播放。建议用 64 位浏览器，正式放映前检查首页、图表、动画、视频和末页。
- **隐私**原文件留在电脑。手机会收到文稿名称、当前/下一页预览、讲稿和控制状态。投影前完成配对并保管好设备。无需网盘、蓝牙、Office 插件或在手机端重新打开原文稿。

## 有可信证书的会议室

管理员可让手机走 HTTPS/WSS，保留扫码和六位码两种入口。准备一个在内网指向放映电脑的主机名，以及与其匹配、手机已信任的证书链和私钥。下例使用占位域名和路径。

```sh
dist/PPT-Control.app/Contents/MacOS/PPT-Control -tls-name slides.example.org -tls-cert /path/to/fullchain.pem -tls-key /path/to/privkey.pem
```

电脑通过本机回环地址打开，手机二维码指向该 HTTPS 主机的临时端口。请把私钥放在项目目录与工作包以外。便携版不调用公网配对服务，不内置证书。

## 开发与验证

`src/` 是网页源码，`tools/build.cjs` 合成单文件，`main.go` 内嵌已构建的 HTML 并启动本机服务。源自 [Presentation Remote 1.1.3](https://github.com/ttomohisa/htmlapps-presentation-remote)，授权及资源信息见 [LICENSE](LICENSE) 和 [THIRD_PARTY.md](THIRD_PARTY.md)。`assets/demo.pptx` 为内置样稿，开发和运行无需另行下载文稿或数据。

网页构建需要 Node.js。便携版构建另需 Go 1.24 或更高，生成通用 Mac 应用及 Windows ZIP 使用 macOS 的 lipo、codesign、ditto 等工具。浏览器验收需要 Python 3.9+ 以及匹配 Playwright 的 Chromium 或本地 Chrome / Edge。首次取得开发依赖需要联网。

```sh
npm ci --ignore-scripts
npm run build
go run .
```

关闭服务后，可分别运行以下命令。已安装 Chrome 或 Edge 可把环境变量 `PPT_BROWSER` 设为 `chrome` 或 `msedge`，默认使用 Playwright 的 Chromium。

```sh
go test ./...
go vet ./...
npm test
npm run test:large
PPT_LARGE=1 npm test
npm run package
PPT_EXE="$PWD/dist/PPT-Control.app/Contents/MacOS/PPT-Control" npm test
```

- `npm run package` 生成 `dist/PPT-Control.html`、`dist/PPT-Control.app`、`dist/PPT-Control.exe` 和 `dist/PPT-Control-{Mac,Windows}.zip`。Mac 使用本地签名，无 Developer ID 公证。Windows 为未签名的 x64 交叉构建。系统可能提示来源未验证。
- `tests/fixtures.py` 生成合成样稿，包括 `tmp/motion.pptx`。大文件测试临时需要约 1.2 GB 磁盘空间，输出 `tmp/large-results.json`。每份文件含 90 张不同的 1920×1080 图。检查每页图像或蓝色标记、首尾跳转、回退和缩略图数量。分段读取计数不等于浏览器峰值内存。
- `tests/app.test.cjs` 在隔离的浏览器会话中使用合成文件、模拟相机和触控事件。网页版测试默认在本地模拟配对信道，使用实际浏览器加密和 WebRTC。直连用例模拟浏览器已允许本地接口，另一条用例强制直连失败，检查用户同意后才启用加密中转。可用 `PPT_SHOTS` 指定截图目录。
- 需要联网验证时，运行 `PPT_RELAY=1 node --test --test-name-pattern=网页版 tests/app.test.cjs` 测试本地构建与线上配对服务。把环境变量换成 `PPT_LIVE=1` 可测试已发布的网页及配对服务。这两种测试仅使用内置示例。
- 合成测试覆盖两份各约 560 MB、90 页的不同图像文稿，包含逐页检查和配对后的首尾跳转。真实复杂课件、手机系统、会场 Wi-Fi 及投影仪仍需现场试播。

## 自行部署

`npm run build` 生成离线文件和 `dist/web/`。将该目录中的 `index.html` 和 `PPT-Control.html` 放在同一 HTTPS 静态目录即可提供网页与离线下载。仅需离线模式时，直接分发 `dist/PPT-Control.html`。

在线配对需要独立部署 `signaling/worker.mjs`，其 Worker 模块上传配置在 `signaling/metadata.json`。首次部署使用 SQLite Durable Object 类 `PairRoom`、命名空间绑定 `ROOM` 和限流绑定 `LIMIT`，后续同版本部署省略 migrations。请将 Worker 中的 origin 设为自己的网页来源，并将 `src/online.js`、`tools/build.cjs` 和测试中的服务地址、网页地址换成自己的域名，重新构建后发布。授权凭据只在部署环境提供。

本项目以 MIT 许可发布。第三方库、字体及解码器遵循各自许可，见 [THIRD_PARTY.md](THIRD_PARTY.md)。

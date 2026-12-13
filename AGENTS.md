# PPT Control 开发约定

- 页面入口在 `src/index.html`，使用 `tools/build.cjs` 内联资源。改源文件后运行 `npm run build`，再运行 Go 命令。不要直接改 `dist`。
- `src/vendor/runtime.js` 保留上游压缩资产和版本清单。更换渲染器时同时检查 `src/motion.js` 的形状标记与 ZIP 适配、`src/slides.js` 的 PDF 工作线程及第三方许可。
- `src/online.js` 只编入 `dist/web/index.html`。配对服务在 `signaling/`。在线验证仅使用合成样稿，参见 README。
- `main.go` 负责便携版配对，`src/local.js` 和 `src/vendor/webrtc.js` 共用 `src/transport.js` 的消息。保持未确认设备不能读取讲稿。网页端只发送光点的归一化坐标，不发送原始传感器数据。
- `src/laser.js` 处理触控板光点和显隐，`src/motion.js` 处理幻灯片动画。两者不要混淆。修改后验证锁屏、切后台、断线和单指续滑。
- 常规验证用 `npm test`、`go test ./...` 和 `go vet ./...`。大文件读写或缓存变动另跑 `npm run test:large` 和 `PPT_LARGE=1 npm test`。验收使用合成样稿，截图与临时数据不进 Git。
- `npm run package` 在 Mac 上生成两个平台的分发文件。测试打包结果时通过 `PPT_EXE` 指向 Mac 包内的可执行文件。不要把本地证书私钥、配对凭据或用户文稿加入安装包。

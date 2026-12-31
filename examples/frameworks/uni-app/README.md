# uni-app 在鸿蒙宿主里的两页回放

首页点击「增加一次」，把计数带到「核对输入」页。输入 `Sample42`，收起键盘后检查回显。返回首页时计数仍为 1。这样能分别检查切页参数、输入后的视图更新和返回时的首页状态。

## 准备应用

1. 取一份可独立安装的 [uni-app Vue 3 工程](https://uniapp.dcloud.net.cn/tutorial/project.html)。HBuilderX 项目使用项目根目录，CLI 工程使用 `src`。复制本目录的 [App.vue](App.vue)、[main.js](main.js)、[pages.json](pages.json)、[manifest.json](manifest.json) 和 [pages](pages) 到该目录。请使用空白工程，保留自己的应用标识、包名和签名。
2. 选择鸿蒙目标 `app-harmony`。只在此构建中，首页才有「填写编号」按钮。用工程已有的 DCloud 鸿蒙运行时和打包流程生成 HAP，在目标设备安装。若使用 CLI 工程，构建资源可用 `npx --no-install uni build -p app-harmony`。仅生成资源还需要对应的原生宿主。
3. 确认冷启动后出现「本机计数器」和「增加一次」。在仓库根目录执行以下命令。[设置 CLI 和目标设备](../README.md#先跑一条)。

```powershell
$bundle = 'org.harmonypanda.maestro.uni' # 换为测试包名
$env:MAESTRO_HARMONYOS_ABILITY = 'EntryAbility'
& $cli --platform harmonyos --device $device test -e "BUNDLE_ID=$bundle" examples/frameworks/uni-app/flows/details.yaml
```

[details.yaml](flows/details.yaml) 保留 `uni-detail` 和 `uni-return` 两张截图。横屏时短边只剩 1256 像素，按钮和回显可能落在可视区外。用例向下找入口、返回后向上找计数。早期版本在软键盘打开时就检查「当前编号 Sample42」，系统仍能读到输入框里的值，读不到下方回显。把 `hideKeyboard` 放在断言前，横竖屏均通过。

## 哪些字段可用

在这个调试包上，首页八个标识和详情页四个标识都没有按源码值出现在系统的 `id/key` 中。可以用「填写编号」「上页计数 1」「输入测试编号」定位。把首页和详情页各存一份 UITest 布局，运行下列命令检查自己的构建。

```powershell
node examples/frameworks/inspect.mjs --sample uni-app --bundle $bundle --layout home.json --after detail.json
```

页面调试端口曾同时列出两个地址相同的 `__uniappview.html` 目标。只看 URL 无法确认哪个承载当前页面。本轮 CSS 探测没有获得可用 DOM，因此用例使用系统树。需要测试网页 CSS 时，另看[独立 ArkWeb 宿主](../web/README.md)。

## 复测环境

Vue 3.4.21，Vite 5.2.8，`@dcloudio/uni-app-harmony` 与 `@dcloudio/vite-plugin-uni` 均为 `3.0.0-5030920261208001`。本次从 HBuilderX 的 `launcher-harmony` 模板准备独立调试工程，模板里的 `UniAppRuntime.har` 对应 `5.37.2026112001`。构建结果中的网页资源放入宿主 `entry/src/main/resources/resfile/apps/HBuilder/www`，对应应用 ID 为 `HBuilder`，并接入生成的 `uni_modules` 入口。此路径对应本次模板，实际使用请以自己的模板和运行时为准。

用两个测试包分别验证默认方向和横屏。横屏包由宿主窗口的 `setPreferredOrientation` 设置方向。系统布局实测为 1256 × 2760 和 2760 × 1256。两次均在同一台 API 22 x86_64 模拟器上运行。[本轮数据与限制](../../../docs/progress/2027-01-01-frameworks/README.md)

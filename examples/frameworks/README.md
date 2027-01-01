# 在三方框架页面上验证 Maestro 选择器

这几个页面回答同一个问题。源码里的按钮叫 `counter.add`，编译到鸿蒙后，自动化用例还能找到它吗？

把页面放进自己的调试工程，用项目已配置的 SDK、引擎和签名构建，确保冷启动直接进入示例页。这里提供页面入口和标准 Flow，框架运行库、工程模板和签名由宿主提供。每个宿主独立构建，选用与项目相符的页面。

| 框架 | 工程里替换的文件 | 值得核对的细节 |
| --- | --- | --- |
| Flutter | [lib/main.dart](flutter/lib/main.dart) | 四个按钮依次为仅 `ValueKey`、仅语义标签、`Semantics.identifier` 和标签、未标注图标。它们分别点击一次，计数应增加一次。最后一个是反例，产品中应补无障碍说明 |
| React Native for OpenHarmony | [App.tsx](rnoh/App.tsx) | 入口沿用原来的 `AppRegistry`。对比同时提供 `testID/nativeID`、仅有 `nativeID`、无显式 ID、同名按钮、图标和无障碍分组。交换顺序会重建列表元素 |
| uni-app | [pages/index/index.vue](uni-app/pages/index/index.vue) | 在 Vue 3 模板中保留原来的首页路由。对比普通、加载和禁用按钮，核对系统布局与实际网页 |
| uni-app x | [pages/index/index.uvue](uni-app-x/pages/index/index.uvue) | 使用 UTS 工程。对比源码 `testButton` 和树中的 `id/key`，记录编译器及渲染模式 |
| Taro React | [计数器和构建配置](taro/README.md) | `harmony_cpp` 按钮的 ID 和文字分别落在哪个节点，切换文案后还能否按 ID 点击 |
| Kuikly | [两个 Kotlin 页面和宿主渲染示例](kuikly/README.md) | 对比原生绘制的自定义节点与由宿主提供的 ArkUI 文本 |
| ArkUI 对照页 | [entry/src/main/ets/pages/Index.ets](reference/Index.ets) | 用基础 Stage 工程测试相同的四条原生 Flow。可用来分辨用例、设备和三方框架导出字段的问题 |

## 先跑一条

准备已安装的测试包和开机已解锁的测试设备。以下 PowerShell 示例从仓库根目录执行。把三个值换成当前 CLI、HDC 目标和包名。

```powershell
$cli = 'C:\tools\maestro\bin\maestro.bat'
$device = '127.0.0.1:15555'
$bundle = 'org.example.counter'
& $cli --platform harmonyos --device $device test -e "BUNDLE_ID=$bundle" examples/frameworks/flows/counter-text.yaml
```

[按文字点击](flows/counter-text.yaml)从“计数 0”开始，点击“增加一次”，要求变为“计数 1”且不再显示“计数 0”。每次点击均关闭未变化时的重复派发，便于发现一次输入触发多次的情况。运行前确认界面语言和起始计数。页面没导出文字时先看下面的字段检查。

| 下一步 | 需要具备的前提 | 成功时看到什么 |
| --- | --- | --- |
| [切换文案后按 ID 点击](flows/counter-id.yaml) | 界面导出 `counter.add` 和实际标题 | 文案从“增加一次”变成“Add once”，两次按同一 ID 点击后显示“计数 2” |
| [交换同名按钮](flows/list-rebuild.yaml) | RNOH 或对照页导出 `row.A` 和 `row.B` | 先显示“已选 A”，顺序交换并重建后显示“已选 B” |
| [核对禁用状态](flows/button-state.yaml) | uni-app、uni-app x 或对照页能读到 `testButton` 和 `enabled` | 禁用期间只断言状态。再次启用后点击，计数加一 |
| [鸿蒙宿主内跨页输入](uni-app/flows/details.yaml) | Vue 3 `app-harmony` 宿主有「填写编号」入口，支持系统文字定位 | 收起键盘确认回显，返回原页后计数仍为 1 |
| [在指定网页上按 CSS 点击](web/bound-document.yaml) | 调试包确有网页，已按[绑定方式](../arkweb-probe/README.md)核对目标应用、进程、端口和页面，DOM 中确有指定 ID | 从计数 0 开始，计数变为 1。Flow 保持当前页面，避免重启后连接指向旧进程 |

按页面条件逐条选用。不要对任意应用执行整个示例目录。若业务应用只能修改部分代码，先选可稳定识别的一条断言验证。设备只暴露图像时可以手动选择坐标，再加业务结果断言。禁止向真实账号、支付或删除操作发送探测点击。

## 从布局里找证据

在插件选中节点即可看匹配数。需要比较两次布局时，保留调试环境中同一页面的两个 UITest `dumpLayout` JSON 文件，例如应用重启前后各一份。布局可能包含个人信息，请保存在本机，避免上传。

```powershell
node examples/frameworks/inspect.mjs --sample rnoh --bundle $bundle --layout before.json --after after.json
```

`--sample` 可选 `flutter`、`rnoh`、`uni-app`、`uni-app-x`、`kuikly`、`taro`、`canvas`、`reference`。单帧可省略 `--after`。脚本按布局中的 `bundleName` 筛选目标子树，拒绝无法确认归属的布局，只输出预置标识、标签的计数和字段覆盖情况。

- `present` 为带有该字段的节点数。`populated` 为值非空的节点数。两者都为零时只能说明这份布局没提供字段。
- `ids` 逐项列出 `id` 与 `key` 的精确匹配数。同一节点的两个字段均匹配时，`nodes` 只计一次。
- `labels` 分别统计 `text`、`hint` 和 `accessibilityText`。这些数字用于核对导出结果。实际选择器还要在完整树上执行 Maestro 匹配，并检查可见性和可用状态。
- 仅在设备确实支持 `uitest dumpLayout -e accessibility` 时，才考虑启用 `MAESTRO_HARMONYOS_ACCESSIBILITY=true`。设置应同时传入插件进程和回放 CLI。设备拒绝该参数时取消设置。框架源码写了语义标签，系统仍可能不导出它。

复制[记录模板](record.example.json)到本地，填写框架、引擎、编译器、系统与 API、HAP 摘要、取树方式、结果和释放状态。保留 JUnit 与截图。换设备、换 HAP 或换渲染模式后单独记录。

## 当前验证边界

本次在 HarmonyOS API 22 x86_64 模拟器的 ArkUI 对照页上通过上述 4 条原生 Flow，JUnit 合计 32.71 秒，HDC 与常驻 RPC 返回的候选和匹配数一致。普通布局未提供 `accessibilityText`，该镜像不接受 `-e accessibility`。此结果只说明该镜像、该对照页有效。

### Flutter 的语义标识和系统控件 ID

将 [控件测试](flutter/test/counter_test.dart) 和页面一并复制到 Flutter 工程，执行 `flutter test test/counter_test.dart`。测试在 Flutter 内部能找到 `Semantics.identifier = counter.add`，用 `ValueKey` 标记的按钮却没有同名语义标识。依次点击四种按钮，再切换文案并点击一次，计数应变成 5。

用 [Flutter 鸿蒙适配](https://atomgit.com/openharmony-sig/flutter_flutter/tree/fda3a43c32421c5cba9bcd5488b82903575e448d) 的 3.44.9+ohos-1.0.0、Dart 3.12.2 构建 x86_64 调试包。在本机 API 24 SDK 上，宿主依赖 `OhosAutoFillHelper.ets` 引用了 API 26 的自动填充类型。隔离工程保留低版本不支持自动填充的处理，移除了高版本分支。未改动计数器、引擎和无障碍逻辑。该结果只覆盖这个调试包。

API 22 模拟器中，`counter.add` 在 UITest 的 `id` 和 `key` 上各命中 0 次。“增加一次”命中 1 次，改文案后“Add once”命中 1 次。这里应选[文字用例](flows/counter-text.yaml)，直接运行耗时 44.775 秒。打包插件的桥接模块录制了 3 次点击和 3 条断言，全部按唯一文字生成。加上启动和截图，保存的 YAML 共 8 条命令。CLI 经常驻 RPC 从冷启动回放，计数从 0 到 2，JUnit 测试项用时 10.221 秒。两次用例和取树方式不同。

如页面静止但录制器一直等不稳，比较短时间内的两份布局。这页连续 4 帧共用相同的 56 个节点位置，其中 17 个虚拟节点每帧重发 `accessibilityId` 和 `hashcode`。录制器比对当前应用的 `XComponent(oh_flutter_数字) → root` 子树时忽略这两个字段。文字、位置、焦点、窗口、原生宿主或可用状态变化，仍须刷新后重新选取。

录制器和驱动现在共用这条稳定判断规则。在同一台 API 22 模拟器上，固定调试包、HDC 取树和操作顺序，各录制一遍。两份 YAML 逐字节相同。按录制动作统计，3 次点击各自的布局导出次数从 9 次降到 5 次，截图保持 2 张，点击耗时中位数从 14.806 秒降到 9.432 秒。该组数据只覆盖这 3 次点击。新录制的用例另经 HDC 冷启动回放，JUnit 测试项用时 33.112 秒，断言全部通过。

### RNOH 的 ID 和文字

本次使用 React 18.3.1、React Native 0.77.1、`@react-native-oh/react-native-harmony` 和对应 CLI 0.77.78。将仓内 [App.tsx](rnoh/App.tsx) 直接放入模板，通过 `AppRegistry.registerComponent('CounterRn', () => App)` 注册。宿主使用 C-API 和 `ResourceJSBundleProvider` 加载 `bundle.harmony.js`，无需连接开发服务器。

本机编译 SDK 为 API 24。模板依赖的 `WebSocketTurboModule.ts` 引用了 API 26 才有的 `WebSocketOpenInfo`。本轮在隔离的测试工程中保留原有低版本 `headerReceive` 分支，去掉 API 26 的分支后才编译通过。计数器不用 WebSocket。首次用字节码包时应用启动失败，换成 `bundle-harmony --dev false --js-engine any` 生成的离线 JavaScript 资源后通过。不能据此推断未改动的模板、所有引擎或字节码版本都可用。

| 页面元素 | 设备上实际读到的结果 | 录制选择 |
| --- | --- | --- |
| “增加一次”同时声明 `testID` 与 `nativeID` | `counter.add` 命中 1 个节点，文字命中 2 个 | 用 ID，切换到 “Add once” 仍命中同一按钮 |
| “切换文案”只声明 `nativeID` | `counter.language` 命中 1 个，文字命中 2 个 | 用 ID |
| 两行“选择” | 文字命中 4 个节点。`row.A`、`row.B` 分别命中 1 个 | 按 ID 选择，在交换顺序后断言“已选 B” |
| 无文字图标 | 这次布局中没有 `accessibilityText` | 不把运行时生成的地址当成稳定 ID |

文字用例通过，JUnit 34.800 秒。常驻 RPC 下，文案切换和列表重建两条合计 17.757 秒。另用打包插件的桥接模块记录 6 个动作和断言，将保存的 YAML 交给 CLI 回放，计数依次为 0、1、2，测试项用时 10.050 秒。三次运行的初始条件和步骤不同，耗时不能直接相减。

### uni-app 与 uni-app x 分开验证

- uni-app 使用 [DCloud 鸿蒙宿主](uni-app/README.md)加载 `app-harmony` 资源，在 API 22 模拟器上按文字完成跨页输入和返回。横竖屏使用同一份 Flow。
- uni-app H5 用本仓库的[独立 ArkWeb 测试页](web/README.md)加载 H5，API 22 模拟器上两条 CSS 用例依次通过。计数 0 → 1 用时 15.593 秒，文案切换和计数 1 → 2 用时 21.458 秒。两次均确认会话释放。这两条 CSS 结果只对应独立网页宿主。
- uni-app x 使用 [UTS 页面](uni-app-x/pages/index/index.uvue)编译鸿蒙 VDOM 产物，打包进 DCloud 的鸿蒙宿主，安装到 API 22 模拟器。四条 Flow 分别核对计数、文案切换、禁用期间的点击结果和输入保存。[实测记录与可运行命令](uni-app-x/README.md)

要复核 uni-app x，使用自己的 uni-app x 工程编译本页，选择鸿蒙 VDOM 构建。在仓库根目录执行以下命令。脚本会加载项目中的 Vue 和编译出的 JavaScript，只应传入自己构建的可信产物。它能检查 10 个源码标识和事件处理函数。是否能在系统树按这些标识定位，还要单独用设备布局验证。路径按本地输出替换。

```sh
node examples/frameworks/uni-app-x/check-vdom.mjs /path/to/app-harmony/assets/pages/index/index.js
```

### Taro 与 Kuikly 共用计数器用例

[Taro 宿主](taro/README.md)把按钮 ID 暴露给系统，Kotlin 编写的 [Kuikly 对照页](kuikly/README.md)需在宿主侧接入带 ID 的 ArkUI 文本。两个可定位的宿主用同一份 `counter-id.yaml` 和 `counter-text.yaml` 跑过横竖屏。实际执行时只替换包名和启动 Ability。[运行数据、失败样本与范围](../../docs/progress/2027-01-01-frameworks/README.md)

## 自绘文字和可点击区域

将 [CanvasProbe.ets](reference/CanvasProbe.ets) 放到独立 Stage 工程的 `pages/Index.ets`。启动后有两个蓝色区域。上面的「仅绘制的按钮」写在画布像素里，下面的按钮额外设置了 `canvas.add`。运行 [canvas.yaml](reference/canvas.yaml)，打开 `canvas-start` 截图，和 `assertNotVisible` 的结果一起看。截图里能读到上方文字，而布局里没有该文本。只看这个否定断言，不能推断按钮不在屏幕上。

该用例按 ID 点击下面的按钮，计数从 0 到 1。点错上面的区域会加 100，重复点击也过不了最后的断言。只有整块画布的 ID 时，里面绘制的多个图形不能沿用同一个 ID 做区分。可为业务动作提供独立节点，再检查操作后的状态。

## 系统主题和应用主题

这是另一份独立的 ArkUI 对照页。在 API 20 及以上的空白 Stage 工程中用 [ThemeProbe.ets](reference/ThemeProbe.ets) 替换 `pages/Index.ets`。只用于初始跟随系统、未做额外主题设置的测试应用。用该应用的包名作为 `BUNDLE_ID`，运行 [theme.yaml](reference/theme.yaml)。不要和计数器入口混跑。

页面分别读取[系统设置](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-references/js-apis-uiappearance/)和本应用资源管理器的有效配置。点击按钮只调用[应用自己的 setColorMode](https://developer.huawei.com/consumer/en/doc/harmonyos-references/js-apis-inner-application-applicationcontext)，不修改系统设置。恢复按钮重新跟随系统，回读取值与初始值相符才显示成功。初始两项不同或无法读取时不切换。

在 API 22 模拟器上，系统设置一直是浅色，应用资源依次为浅色、深色、浅色。三次截图和两次变化断言均通过，JUnit 48.003 秒。这里验证测试应用自己报告的配置。要在其他应用运行期间核对系统设置，可选用[只读主题测试包](../theme-probe/README.md)和 `assertDarkMode` 或 `assertLightMode`。它们不能证明应用自己的资源颜色已切换。

## 应用内测试路线

[LocationProbe.ets](reference/LocationProbe.ets) 演示如何在独立测试应用内换用一组固定数据。将它复制到另一个空白工程的 `pages/Index.ets`。应用不申请位置权限，也不读写设备位置。[route.yaml](reference/route.yaml) 逐点检查距离 222 米、111 米、0 米、进入到达范围、路线结束后按钮禁用、重置后可再次读取。这个用例适合验证到达提示和按钮状态，不涉及 GPS 精度、地图服务或其他应用。

对上述三个独立页面，先用对应的包名和入口启动测试包，再分别执行需要的文件。以下以路线页为例。

```powershell
$bundle = 'org.harmonypanda.maestro.route'
$env:MAESTRO_HARMONYOS_ABILITY = 'EntryAbility'
& $cli --platform harmonyos --device $device test -e "BUNDLE_ID=$bundle" examples/frameworks/reference/route.yaml
```

OpenHarmony 的 [enableLocationMock](https://github.com/openharmony/docs/blob/master/zh-cn/application-dev/reference/apis-location-kit/js-apis-geoLocationManager-sys.md#geolocationmanagerenablelocationmock) 标为系统接口，需要 `ohos.permission.MOCK_LOCATION`。本轮使用的公开 SDK 没有为普通测试应用提供该入口。驱动仍将 `setLocation` 和 `travel` 判为不支持。

## 对照源码

- [鸿蒙 Flutter 自动化样例](https://atomgit.com/openharmony-sig/flutter_samples/blob/29b724e0e7224efd8119a82cf9f86a92b36c3dd4/ohos/automated_testing_demo/lib/main.dart)与 [Flutter 的 identifier 定义](https://api.flutter.dev/flutter/semantics/SemanticsProperties/identifier.html)。
- [RNOH View 参考实现](https://atomgit.com/openharmony-sig/ohos_react_native/blob/db0a87240ddd7e8345dd3403d97c8372812cec55/packages/tester/harmony/react_native_openharmony/src/main/cpp/RNOH/CppComponentInstance.h#L1056)与[无障碍控件示例](https://atomgit.com/openharmony-sig/ohos_react_native/blob/db0a87240ddd7e8345dd3403d97c8372812cec55/packages/tester/tests/ViewTest/ViewAccessibilityTest.tsx)。
- [uni-app 按钮页](https://atomgit.com/dcloud/hello-uniapp/blob/601470c7ddd11ba28aef4388e6c798072d7dfcc4/pages/component/button/button.vue)与 [uni-app x 按钮页](https://atomgit.com/dcloud/hello-uni-app-x/blob/6e12dbfb796a87b4bf90734d636048ef5a79c71e/pages/component/button/button.uvue)。

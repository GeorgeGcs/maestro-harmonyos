# Flow 调试、取树次数与录制回放

2026 年 12 月 30 日。以下结果来自开发分支，已发行的 0.2.4 不包含这些改动。

## 在点击之前停住

在 API 26 平板安装的 ComponentCollection 上，使用本地构建的 CLI 和 VSIX 调试一条入口 Flow。父流程启动应用、执行脚本、进入子流程，返回后检查「弹窗」并截图。子流程检查 `tabBar3` 并点击。

| 操作 | 在 VS Code 看到的下一条命令 |
| --- | --- |
| 启动调试 | `debug.yaml:6`，尚未启动应用 |
| 继续并请求暂停 | `debug.yaml:7`，尚未执行脚本 |
| 单步跳过 | `debug.yaml:8`，即将调用子流程 |
| 单步进入 | `child.yaml:3`，调用栈的上一层是 `debug.yaml:8` |
| 继续到行断点 | `child.yaml:5`，尚未点击 |
| 跳出子流程 | `debug.yaml:9`，准备检查弹窗 |

脚本执行后读取三个预先指定的变量，`CITY` 显示 `Hangzhou`，`output.count` 显示 `1`，`PASSWORD` 显示 `[redacted]`。继续执行后首轮通过。再次调试同一设备，在入口停止，第二轮状态为 `cancelled`。两次运行都核对了 `cleanup.state=complete` 和对应的 `.released` 文件。

[真机调试测试入口](../../packages/vscode/test/deviceDebugHost.ts)记录了断点行号、变量值、退出状态和释放检查。平板测试针对调试改动。完成等待和录制修改后，又在 API 22 模拟器上用最终构建的 VSIX 和 CLI 复测。正常结束和主动停止各一次，变量遮盖、断点行号和两次设备释放均通过检查。

## 一次点击前后读几次树

使用相同的模拟 HDC 设备和 `adjacent-target.yaml`。依次断言表单入口可见、点击入口、检查输入框和「提交」。每种条件各跑三次。两版均从驱动打开后开始计数，各执行 12 次。每次都只点击一次，最后停在表单页，模拟设备无文件残留。

| 模拟条件 | 调整前每次读树 | 调整后每次读树 |
| --- | ---: | ---: |
| 控件身份和窗口稳定 | 6 | 4 |
| 入口控件被重新创建 | 6 | 5 |
| 表单输入框延迟出现 | 6 | 5 |
| 调试模式 | 6 | 7 |

对照使用源码 fork 的 `b2f6396e` 与 `f9633caf`。稳定场景省了两次查询。点击位置取自新布局，前一条断言只提供较早的一次观察。点击后的两个正向断言可复用已经稳定的布局。调试时每条命令都可能暂停，上一步的布局不再复用。

## 在 DevEco 模拟器上计时

同一台 HarmonyOS 6.0.2（API 22）手机模拟器、同一份 ComponentCollection、HDC 直连取树，关闭录屏。先跑旧、新两次，再反向跑新、旧两次。对照构建分别对应源码 fork 的 `b2f6396e` 和 `2b98963a`。从 `retry-trace.jsonl` 的 `LaunchAppCommand` 开始事件计到 `TakeScreenshotCommand` 完成事件，使用同一条时间轴上的 `elapsedNanos`。不计 JVM 启动、生成报告和释放设备的耗时。

| 执行顺序 | 构建 | 启动至截图 | 两次点击各自耗时 | 读取布局 | 设备释放 |
| --- | --- | ---: | ---: | ---: | --- |
| 1 | 调整前 | 32.442 秒 | 7.830、8.345 秒 | 14 | 已确认 |
| 2 | 调整后 | 19.805 秒 | 5.252、5.372 秒 | 9 | 已确认 |
| 3 | 调整后 | 19.226 秒 | 5.411、5.449 秒 | 9 | 已确认 |
| 4 | 调整前 | 27.435 秒 | 6.977、6.724 秒 | 14 | 已确认 |

四次均执行完九条命令，各收到两次点击回执，生成 `final-tabs.png`。两组平均耗时分别为 29.94 和 19.52 秒，减少 34.8%。两次点击前各少一次确认读，两次点击后的可见断言直接命中稳定布局，不可见断言少构造一次未使用的异常快照。每轮合计少读五次。

每个构建只跑两次。平板在调整前跑过两次同一用例，调整后未连接，不能拿模拟器耗时与平板混算。数据不代表完整套件、RPC 取树或其他设备的提速幅度。

```yaml
appId: ohos.samples.componentcollection
name: target-reuse
---
- launchApp
- assertVisible:
    id: tabBar3
- tapOn:
    id: tabBar3
    retryTapIfNoChange: false
- assertVisible: 弹窗
- assertNotVisible:
    id: test_oneButton
- assertVisible:
    id: tabBar0
- tapOn:
    id: tabBar0
    retryTapIfNoChange: false
- assertVisible:
    id: tabBar3
- takeScreenshot: final-tabs
```

## 切换页签后生成断言

在上述 API 22 实例上加载 VSIX 中的录制模块，连接配套 CLI，操作已在前台的 ComponentCollection。第一次测试从九项列表切到只有两项的菜单，插件没有推荐断言。两幅画面共用了十个标识，原来的占比判断漏掉了短菜单。修正后按两幅画面的标识并集计数。

再次录制，点 `tabBar3` 后面板建议检查「弹窗」。接受这条建议，再点 `tabBar0` 返回首页，忽略检查「空白与分隔」的建议。最终文件如下。

```yaml
appId: "ohos.samples.componentcollection"
---
- tapOn:
    id: "\\QtabBar3\\E"
    retryTapIfNoChange: false
- assertVisible:
    text: "\\Q弹窗\\E"
- tapOn:
    id: "\\QtabBar0\\E"
    retryTapIfNoChange: false
```

共取得四次画面，连接一次、两次点击和断言后各一次。核对选择器使用已有快照。断开录制后，用普通 CLI 回放，三个步骤均为 `Completed`，从第一次点击开始到第二次点击结束用时 15.84 秒，清理结果为 `complete`。面板按钮和消息在 [Webview 测试](../../packages/vscode/test/recorder-panel.test.ts)里单独验证。

## 三次点击的回放

用打包后的插件导入一组构造的 UITest 事件。入口的 ID 和文字分别重名，组合后只命中一个节点。进入表单后，连续两次点击同一输入框。插件生成原始步骤、合并相邻点击并附带注释、采纳可见断言三份 YAML。分别用 Maestro 编排器、HarmonyOSDriver 和模拟 HDC 执行。

| 用例 | 点击次数 | 读树次数 | 结束页面 |
| --- | ---: | ---: | --- |
| 三条原始点击 | 3 | 10 | 表单 |
| 后两条写成 `repeat`，断言保留为注释 | 3 | 11 | 表单 |
| 启用建议的 `assertVisible` | 3 | 11 | 表单 |

三次均通过并清理临时文件。`repeat` 用来减少重复书写，本例没有减少设备操作。另用 [VSIX 集成测试](../../packages/vscode/test/packagedExtensionHost.ts)在 VS Code 中调用实际 CLI，核对组合选择器、重复命令和取消断言注释后的语法。

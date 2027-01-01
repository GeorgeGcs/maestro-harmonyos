# 用应用自己的状态核对手势、输入和启动行为

`app` 是一个独立的 ArkUI Stage 工程，`flows` 放了六条可以分别运行的用例。本例使用测试数据，不需要账号、网络权限或后端服务。为了便于重复观察，页面在前台时保持亮屏。

## 运行

1. 用 DevEco Studio 打开 [app](app)，安装并运行 `entry` 模块。真机请配置自己的调试签名。应用包名为 `org.harmonypanda.maestro.commandlab`，入口为 `EntryAbility`。
2. 在测试设备上确认屏幕已解锁。运行 `hdc list targets`，选定这台设备。使用与本分支代码配套的 CLI，确保 `maestro` 和 `hdc` 在当前终端的 PATH 中。
3. 从适配仓根目录执行。示例用 PowerShell，替换第一行的设备地址。每条 Flow 都会重启测试应用。

```powershell
$device = '127.0.0.1:5555'
$env:MAESTRO_HARMONYOS_ABILITY = 'EntryAbility'
maestro --platform harmonyos harmonyos-check --format json -- examples/command-lab/flows
maestro --platform harmonyos --device $device test -- examples/command-lab/flows/gestures.yaml
```

最后一行的文件名可以换成下表中的其他文件。`retry.yaml` 使用相对路径加载脚本，复制时请保留 [scripts](flows/scripts) 目录。

| Flow | 操作 | 通过时能观察到什么 |
|---|---|---|
| [gestures.yaml](flows/gestures.yaml) | 单击手势区，再执行 `doubleTapOn` | 从“单击 0 双击 0”变成“单击 1 双击 0”，最终为“单击 1 双击 1”。单击三次不能通过断言。 |
| [lifecycle.yaml](flows/lifecycle.yaml) | `scroll`、`extendedWaitUntil`、`killApp` 和带查询参数的 `openLink` | 页面先显示“已向下滚动”。通过自定义链接重新启动后，参数匹配且页面回到列表顶部。 |
| [clipboard.yaml](flows/clipboard.yaml) | `copyTextFrom`、`pasteText`、`setClipboard`、再次粘贴 | 文本框下方先显示 `收到 Review27`，再显示 `收到 Review27Plus9`。这里验证的是 Maestro 的复制缓冲区。 |
| [generated-input.yaml](flows/generated-input.yaml) | 用 Maestro 生成数字、邮箱、人名、城市、国家、颜色和普通文本，`action: hideKeyboard` 后等待画面静止 | 断言应用回显中有 7 个非空字段，首段是数字，第二段含邮箱的 `@`。不依赖某个随机样本，也不检查内容在现实中是否真实存在。 |
| [child-of.yaml](flows/child-of.yaml) | 在两个同名、同 ID 的“查看”按钮中指定订单，换序并再次选择 | 结果依次显示“当前订单 B”“当前订单 A”“当前订单 B”，最后保存截图。 |
| [retry.yaml](flows/retry.yaml) | 使用 `evalScript` 初始化计数，在 `retry` 中执行 `runScript` 和 `assertTrue` | 第一次计数为 1，断言失败。第二次为 2，断言通过。重试块以外也要断言计数为 2。 |

## 录制两个同名的按钮

在 VS Code 或本地 Web 工作台的控件树里选中订单 B 下的“查看”。文字 `查看` 和 ID `order.open` 都命中两项。选择“控件 ID · 容器内”，点“跟踪定位”，再点击控件。录制器从当前控件向上查找同一应用中有稳定 ID 的容器，导出标准的 `childOf` 写法。

```yaml
- tapOn:
    id: "\\Qorder.open\\E"
    childOf:
      id: "\\QorderCardB\\E"
    retryTapIfNoChange: false
```

点“换序”，观察跟踪栏中的位置变化。选择订单 A 下的“查看”，再录一条文字断言“当前订单 A”，保存后回放。这里的字面量会转义正则字符，生成的 YAML 不依赖控件在树中的序号。

最多向上检查 12 层。容器 ID 必须在整棵树中唯一，控件必须在该容器内唯一。被折叠的重复匹配也参与计数。网页节点、其他应用、带时间戳或运行时地址的容器不会被推荐。没有唯一候选时请手动选择，不会自动改用坐标。

## 同一条双击用例，为什么一次失败一次通过

在同一台 API 22 模拟器上打开同一份应用，两次都执行 [gestures.yaml](flows/gestures.yaml)。第一条单击通过后，应用显示“单击 1 双击 0”。下面分别是检查双击计数失败时的自动截图和通过断言后用例主动保存的截图。

| v0.2.5，单击 3 次，双击 0 次 | 源码版，单击 1 次，双击 1 次 |
|---|---|
| <img src="double-tap-025.png" alt="双击被应用识别为两次单击，单击数累计为三" width="237"> | <img src="double-tap-native.png" alt="原生双击动作被应用识别，两个计数各为一" width="237"> |

旧版 v0.2.5 在测试模拟器上把手势区的双击发成两次单击。配套源码版在没有指定 `delay` 时用一次 UITest `doubleClick`。显式给出 `delay`（包括 0 和 100）或使用 `tapOn.repeat` 时仍逐次派发，设备通信可能拉长两次触摸的间隔。`killApp` 沿用 `stopApp` 的实现，重新启动不能证明应用发生过崩溃。

## 用录制器检查选择器

打开 VS Code 或本地 Web 工作台，连接测试应用，刷新画面。在控件树中选“选择 A”，确认使用控件 ID `row.A`，点“跟踪定位”。下面每一步都可以直接在测试应用操作，然后刷新录制器。

| 应用上的操作 | 原定位的预期结果 |
|---|---|
| 点“文案” | 按钮改成 `Pick A`，仍命中一项，提示文案发生变化。按钮宽度变化时，中心位置也可能变动。 |
| 点“换序” | 按钮移动到另一侧，仍命中一项，提示位置变化。 |
| 点“重名” | 两个按钮都使用 `row.A`，显示有两个匹配。 |
| 再点“重名” | 唯一匹配恢复。 |
| 重新启动应用 | 回到初始文案和位置，匹配数仍为 1。 |

还可以选“选择 B”，固定 `row.B` 后点“重名”。此时两个按钮都用 `row.A`，原定位应显示 `1 → 0`。取消重名后，原定位恢复。改为跟踪文字“选择 B”再点“文案”，可以看到按文字和按 ID 的区别。

比对沿用录制器当前帧和原来的选择器。它不会在后台轮询，也不会因为匹配失败改用坐标点击。一个匹配只能说明此时能定位，业务上是否选中了正确记录还要检查结果。点“选择 A”后，页面下方应显示“选择结果 A”。

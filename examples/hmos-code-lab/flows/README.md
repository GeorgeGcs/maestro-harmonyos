# HMOS代码工坊用例

这里的单页 Flow 根据固定版本的官方源码编写。2026-11-03，输入和弹窗用例在 API 26 平板和一台手机上各通过一次；原按钮用例在两台设备上都未通过 Toast 可见性断言。新增的按钮样式用例在手机上固定版本单 Flow 20/20 轮首次通过、每轮清理完成。平板结果见[平板记录](../../../docs/progress/2026-11-03-hmos.md)，手机结果见[手机记录](../../../docs/progress/2026-11-03-phone.md)，重复验证见[稳定性记录](../../../docs/progress/2026-11-03-hmos-stability.md)。

源码版本固定为 [`7aa95cac4eca15e39fc6638cdf1de7db6fb70ad6`](https://atomgit.com/HarmonyOS_Samples/sample_in_harmonyos/tree/7aa95cac4eca15e39fc6638cdf1de7db6fb70ad6)。获取和构建方法见[样例说明](../README.md)。原工程包名为 `com.huawei.hmos.sample`，手机和平板使用 `phone` 模块的 `EntryAbility`。如果签名时修改了包名，需要同步修改 Flow 的 `appId`。

## 完整场景套件

[suite/](suite/README.md) 提供一个总入口，依次运行中文输入、按钮样式和警告弹窗，自动完成列表导航并返回应用内的起始区域。使用时只把 `suite/` 作为入口。按各自冻结的 CLI 和 YAML，[手机 11 月 5 日](../../../docs/progress/2026-11-05-hdc-cleanup.md#完整套件-20-轮)和[平板 11 月 6 日](../../../docs/progress/2026-11-06-tablet-v012.md)均为 20/20 轮首次通过。复算旧批次要使用原冻结输入，新版本改动后需单独建计划。

## 单页用例的运行前准备

先手动完成首次引导，将界面语言设为简体中文，再进入对应的组件详情页。每次只执行一条 Flow。用例的起始页不同，不要直接批量执行整个目录。

运行期间保持应用前台和屏幕亮着。这些 Flow 不启动或停止应用，不点击页面返回，不关闭软键盘，也不依赖全量 Sample 下载。本仓获取脚本会给官方工程应用前台常亮补丁，退到后台时释放常亮；直接从官方仓库获取的原版没有这项改动。本次前台测试期间未出现锁屏，重新安装后首次启动仍需手动解锁。

| Flow | 起始状态 | 检查内容 |
|---|---|---|
| [01-button.yaml](01-button.yaml) | Button 详情页，预览区“按钮示例”可见，operation 为默认 `Click` | 点击后立即断言“按钮被点击”。12 月 3 日 API 26 平板独立两次通过 |
| [02-input.yaml](02-input.yaml) | TextInput 详情页，预览输入框为空，type 为默认 `Normal` | 断言输入焦点，输入 `maestro-hmos`，截图后清空本流程写入的 12 个字符 |
| [03-alert-dialog.yaml](03-alert-dialog.yaml) | AlertDialog 详情页，“点击警告弹窗”可见，未打开弹窗 | 打开弹窗，断言标题、正文和两个按钮，截图后点击“按钮1”关闭 |
| [04-button-style.yaml](04-button-style.yaml) | Button 详情页，“按钮示例”可见，样式为 `Emphasized` | 切换到 `Textual` 并断言，截图后恢复 `Emphasized`；手机单 Flow 20/20 轮通过 |
| [05-list-preview.yaml](05-list-preview.yaml) | List 详情，默认第一组顶部，末组尾项尚未进入视野 | 从列表项起滑，确认第四组的 `item 16` 出现 |

12 月 3 日用同一 v0.1.5 CLI、API 26 平板和按钮详情页对照。原 Flow 的点击步骤用时 12.52 秒，随后的 Toast 断言失败。直接点击后立即读取布局，从派发到取得布局共 1.809 秒，有两个节点的文字精确等于“按钮被点击”。只将这一步 `tapOn.waitToSettleTimeoutMs` 设为 `0`，保留原 `assertVisible` 正则，重新执行两次均为 1/1 通过、CLI 回报 13 秒，均已释放设备。此设置只适合需要立刻观察瞬时结果的点击。

输入用例成功后会恢复空输入框并保留键盘。若它中途失败，重新执行前需手动清空输入框。弹窗用例中途失败时，也应先手动关闭残留弹窗再执行。

## 选择器来源

下列路径均相对于固定版本官方工程的 `features/componentlibrary/`。所有中文文字均来自 `src/main/resources/zh_CN/element/string.json`，Flow 使用完整文字正则，未猜测控件 ID 或坐标。

| 选择器 | 资源名 | 使用该资源的源码 |
|---|---|---|
| `按钮示例`、`按钮被点击` | `button_text`、`btn_click` | `src/main/ets/componentdetailview/buttonview/component/ButtonBuilder.ets` |
| `请输入文字` | `text_placeholder` | `src/main/ets/componentdetailview/textinput/component/TextInputBuilder.ets` |
| `点击警告弹窗` | `alert_dialog_tip` | `src/main/ets/componentdetailview/alertdialogview/component/AlertDialogBuilder.ets` |
| `标题`、`副标题`、`内容` | `title`、`subtitle`、`content` | 同上 |
| `按钮1`、`按钮2` | `button_one`、`button_two` | 同上 |

`ButtonAttributeMapping.ets` 将按钮默认操作设为 `Click`，其 `styleMapData` 包含 `Emphasized` 和 `Textual`；`TextInputAttributeMapping.ets` 将输入类型默认为 `InputType.Normal`。`TextInputBuilder.ets` 未对该输入框设置 `maxLength`。Flow 中的测试字符串为本仓选择的输入值，不是官方页面固有文字。

## 验证边界

源码核对能确认控件声明和文字来源，无法确认设备上一定能找到唯一节点。字体大小、窗口布局、语言、Toast 生命周期和系统弹窗节点都会影响实际执行。YAML 解析成功也不代表设备操作通过。

完整套件的[组件目录导航](suite/common/find-below.yaml)已在手机和平板运行，包含 `scrollUntilVisible` 与短距离 `swipe`。[List 预览区单页用例](05-list-preview.yaml)另测详情页内部滚动。进入「列表」详情页，保持默认设置，回到第一组顶部。用例先检查 `item 1` 可见、`item 16` 尚不可见，再从预览中的列表项向上滑，直至第四组的 `item 16` 出现。固定源码的 `list/entity/ListAttributeMapping.ets` 给出各组数据。2026-12-03，v0.1.5 CLI 在 API 26 平板的双列布局中执行此 Flow 一次。原来的第二组在初始视口内就能看到，故选择滑动前不可见的最后一项为目标。一次 swipe 后断言通过、截图保存，1/1 通过，用时 37 秒，会话清理完成。该次单页用例单独登记。

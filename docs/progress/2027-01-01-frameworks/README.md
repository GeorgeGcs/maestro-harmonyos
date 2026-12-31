# 在同一台模拟器上核对三种鸿蒙宿主

三种宿主使用同一个 `HarmonyOSDriver`。先看 UI 树，再决定写 `text`、`id` 还是需要应用配合。这个差别在「切换文案」时最明显。Taro 能直接把按钮 ID 交给系统。Kuikly 的调试包增加了 ArkUI 渲染组件才读到 ID。uni-app 在这次构建中适合按文字和输入提示定位。

## 可直接复跑的用例

Windows，JDK 17，HarmonyOS API 22 x86_64 模拟器，驱动源码 `8cfb2f86`。竖屏截图为 1256 × 2760，横屏为 2760 × 1256。是同一台模拟器上为两种窗口方向准备的应用包。下表为每种组合单次最终验证，不用它比较框架速度或计算稳定性。

| 测试包 | Flow 与结果 | 竖屏用时 | 横屏用时 |
| --- | --- | ---: | ---: |
| [uni-app 鸿蒙宿主](../../../examples/frameworks/uni-app/README.md) | [details](../../../examples/frameworks/uni-app/flows/details.yaml) 计数、跨页、输入、返回后核对 | 48.862 秒 | 56.016 秒 |
| [Taro React](../../../examples/frameworks/taro/README.md) | [counter-id](../../../examples/frameworks/flows/counter-id.yaml) 切换文案后再点相同 ID | 24.615 秒 | 23.670 秒 |
| Taro React | [counter-text](../../../examples/frameworks/flows/counter-text.yaml) 点击后确认旧值消失 | 17.351 秒 | 16.897 秒 |
| [Kuikly 宿主自定义标签](../../../examples/frameworks/kuikly/README.md) | counter-id | 22.260 秒 | 21.651 秒 |
| Kuikly 宿主自定义标签 | counter-text | 16.090 秒 | 15.614 秒 |
| [ArkUI 自绘](../../../examples/frameworks/reference/canvas.yaml) | 截图存在字形，文本选择器无匹配，按下方画布 ID 点一次后计数为 1 | 19.359 秒 | 未测 |
| [应用主题](../../../examples/frameworks/reference/theme.yaml) | 系统保持浅色，应用切换后恢复初始读数 | 21.222 秒 | 未测 |
| [应用内固定路线](../../../examples/frameworks/reference/route.yaml) | 三个测试点、进入到达范围、路线结束后禁用和重置 | 35.953 秒 | 未测 |

计时从启动 CLI 到进程退出，包含解析、建立会话、截图和清理。构建、安装应用和准备前台不计。最终 13 次执行通过，19 张截图。三种宿主的依赖、适配和测试包差异见各自说明。没有在真机、其他系统版本或正式签名包上复测这些新增页面。

## 失败记录

[runs.csv](runs.csv) 同时保留 8 次有意制造的失败和排障时的失败。它们没有混入上表，也没有计作通过。表格选取能代表问题和结果的执行，未收录构建尝试及所有开发中间过程。

| 记录 | 观察与处理 |
| --- | --- |
| `kui1-plain`、`kui2-semantics` | 画面有文字。先加 `testTag`，再补无障碍文案，普通布局里三个目标均为 `Custom`。两次「计数 0」断言均失败。换成由 Kotlin 提供属性、宿主渲染的 `Text` 再跑 |
| `uh1-css1-bound-document` | CSS 探测报无法取得 ArkWeb DOM。另查调试目标，两个页面的 URL 相同。未证明失败只由重复 URL 引起，不能任取第一个页面继续点击 |
| `uh3-details1` | 横屏输入框已显示测试值，布局里有键盘节点，查找下方回显得到 0 项。收键盘后再查，最终两种屏幕方向用同一份 YAML 通过 |
| `taro2-id` | 横屏初次尝试失败，缺少足以确定根因的记录 |
| `taro3-text`、`taro4-id` | 系统报告定位到宿主 `avoidAreaChange` 读取未初始化的布局对象。横屏包补齐初始化后，两条用例都通过。详见[Taro 说明](../../../examples/frameworks/taro/README.md#横屏启动时的注意点) |
| `retry-scene1` | 对自绘文字故意断言可见。子 Flow 在重试中执行两次，两次都失败。最后失败步骤的执行序号是 17，读取到同一次尝试中序号 15 的截图，未采用前一次的序号 9。保存的布局里文本匹配数为 0 |

上述 21 次执行各有独立的运行记录。逐项核对了结果、JUnit、重试事件序列、步骤归属、附件摘要以及清理结果。共 35 张截图，21 次会话均确认释放。CSV 中的 `elapsedMs` 是主机计时，`screen` 来自截图文件的实际尺寸，`flow` 从 `examples/frameworks/` 起算。`-` 表示排障用文件或特意制造失败的临时入口。摘要用于对照相同文件，公开表不包含用户路径、设备标识、完整布局、HAP 或日志。

## 复现同一行重试两次的失败

使用独立的[自绘测试包](../../../examples/frameworks/reference/CanvasProbe.ets)。在正常测试套件之外新建下面两份文件，按实际安装包替换 `appId`。这里只为观察步骤与附件的对应关系。两次点击都会改变计数，预期用例失败。

`main.yaml`

```yaml
appId: org.harmonypanda.maestro.canvas
name: failure-scene-retry
---
- launchApp
- assertVisible: 自绘控件对照
- evalScript: ${output.n = 0}
- retry:
    maxRetries: 1
    commands:
      - runFlow: child.yaml
```

`child.yaml`

```yaml
appId: org.harmonypanda.maestro.canvas
---
- evalScript: ${output.n += 1}
- takeScreenshot: before${output.n}
- tapOn:
    id: 'canvas\.add'
    retryTapIfNoChange: false
- extendedWaitUntil:
    visible: "仅绘制的按钮"
    timeout: 1600
```

先后执行的截图名称不同，可按 `stepId`、`parentExecutionSequence` 和 `retryContext` 查 `retry-trace.jsonl` 与 `evidence-index.json`。工作台调试模式可能另外保存本步执行前的截图，回看时优先使用本步附件。没有本步附件才向前查找。打开[只读回看](../../workbench.md#对照失败现场)不会重放这两次点击。

## 工作台回看

在独立 VS Code 扩展宿主中加载从测试 VSIX 解压的插件，运行[故意漏点页签的四步用例](../../workbench.md#对照失败现场)。失败后打开和关闭现场，两张图片均加载完成，匹配数为 0，等待条件未满足。对面板发送到宿主的请求计数，回看期间增量为 0。随后明确确认调试，停在失败步骤执行前，停止后设备释放。

再从同一个 VSIX 启动本地 Web 工作台。相同用例只产生一份执行结果。回看显示第 4 步、第 8 行，两张图相差 3.13 秒，布局共 130 个节点。关闭页面后再次从设备会话记录读到 `clean`。[现场截图](../../images/workbench-review.jpg)

## 系统能力的边界

本轮另外准备了六份语法合法的 YAML，在没有 HDC 的检查环境里运行 `harmonyos-check`。`assertDarkMode`、`assertLightMode`、`setDarkMode: enabled`、`toggleDarkMode`、`setLocation`、`travel` 均报 `UNSUPPORTED_COMMAND`，指向第 3 行第 3 列。把 `setDarkMode` 的对象参数误写成 `enabled: true` 时先报 `FLOW_SYNTAX`。主题读取与路线样例只验证可控测试包，不能作为系统级命令的通过证据。

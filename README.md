# Maestro HarmonyOS

**用 Maestro YAML 给鸿蒙应用写 UI 回归测试。** 在电脑上运行一条命令，让手机、平板或模拟器打开应用、操作控件、检查页面并保存截图。测试工具装在电脑上，应用无需引入测试 SDK。

[下载 v0.2.5](https://github.com/GeorgeGcs/maestro-harmonyos/releases/tag/v0.2.5) · [AtomGit 发行页](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/releases) · [跑一个 Flow](#跑一个-flow) · [主干新增功能](#主干新增功能) · [VS Code 录制](#在-vs-code-里录制和回放) · [演示视频](docs/demo.md) · [鸿测 Agent](https://atomgit.com/HarmonyPandaWorkshop/hongce-agent)

![两台鸿蒙模拟器并行回放 ComponentCollection，左侧滚动和输入，右侧操作警告弹窗](docs/images/component-collection-parallel.gif)

两台鸿蒙模拟器正在并行测试 ComponentCollection。左侧[滚动到输入框](examples/component-collection/flows/04-scroll.yaml)，输入 `panda-scroll` 后收起键盘。右侧同时[检查警告弹窗](examples/component-collection/flows/02-dialogs.yaml)。[查看分配方式和命令](docs/device-shards.md#真正执行)

## 跑一个 Flow

Maestro 把一段用户操作写成一个 YAML 文件，称为 Flow。下面这份 [ci-smoke.yaml](examples/component-collection/ci-smoke.yaml) 启动鸿蒙官方示例 ComponentCollection，等首页出现，点开「全局方法」，确认看到「弹窗」分类，再存一张截图。

```yaml
appId: ohos.samples.componentcollection
name: component-collection-ci-smoke
---
- launchApp
- assertVisible:
    id: tabBar0
- tapOn:
    id: tabBar3
    retryTapIfNoChange: false
- assertVisible: 弹窗
- takeScreenshot: component-collection-ci-smoke
```

### 选下载包

| 你要做什么 | 下载什么 |
| --- | --- |
| 第一次试用，想先跑示例 | Windows 便携包 `maestro-harmonyos-portable-v0.2.5-windows.zip`，里面有 CLI、示例、脚本和文档 |
| 已有自己的 YAML 或接入 CI | 独立 CLI `maestro-harmonyos-cli-v0.2.5-windows.zip` |
| 在 VS Code 里录制、回放和排错 | 上面任选一份，再装同版 `maestro-harmonyos-recorder-0.2.5.vsix` |

用 `SHA256SUMS` 核对下载文件，解压到新目录。以下命令在 **Windows 便携包的解压根目录**执行。准备 JDK 17，设置 `JAVA_HOME`。配套脚本还需要 Node.js 22.12+ 和 PowerShell 7。[安装与升级](docs/releases/0.2.5.md#附件与安装) · [环境配置](docs/setup.md) · [完整使用指南](docs/user-guide.md) · [在线下载与离线核验](docs/release-verification.md)

### 不接设备，先检查语法

```powershell
$cli = '.\cli\bin\maestro.bat'
$flow = '.\source\examples\component-collection\ci-smoke.yaml'
& $cli --version
& $cli check-syntax $flow
```

v0.2.5 的 CLI 显示上游 Maestro 版本 `2.14.0`。第二条命令应输出 `Checked 1 file: 0 with errors, 0 errors.`。此时还没有运行应用。

### 接上设备，执行用例

把 DevEco Studio 随附的 `hdc` 加入 `PATH`，连接已授权、已解锁的鸿蒙设备或启动模拟器。示例应用需要[自行构建、签名和安装](examples/component-collection/README.md)，界面使用简体中文。先处理首次启动弹窗，再用 `hdc list targets` 确认设备标识。

在同一个 PowerShell 窗口运行以下命令，将 `YOUR_DEVICE_ID` 换成实际标识。

```powershell
$device = 'YOUR_DEVICE_ID'
$out = New-Item -ItemType Directory -Path ("run-" + [guid]::NewGuid())
& $cli --platform harmonyos --device $device test --format JUNIT `
    --output "$out\junit.xml" --test-output-dir "$out" $flow
if ($LASTEXITCODE -ne 0) { throw "回放失败，请检查 $out" }
Get-ChildItem $out -Recurse -File -Include *.xml,*.png
```

回放成功后，报告目录里应有 JUnit 和「全局方法」页的截图。`launchApp` 默认先停止应用，保留应用数据。需要保持当前页面时，改用[前台单页用例](examples/component-collection/foreground/README.md)。

**换成自己的应用**。从[参数化冒烟用例](examples/flows/smoke.yaml)开始。把包名、首页文字、按钮 ID 和点击后的预期文字换成自己的值。要在测试前安装指定 HAP，可用 [CLI 的安装选项](docs/user-guide.md#安装后直接运行)或 [VS Code 的准备 HAP 命令](packages/vscode/README.md#准备-hap-后运行)。

## 主干新增功能

当前发行包仍为 **v0.2.5**。以下介绍源码版的功能，使用时请从[同一份源码构建](docs/build-reproducibility.md) CLI 和 VSIX。常驻执行、容器内录制、局部比图、系统主题断言和完整 Trace 需要包含这些改动的开发分支。

- **反复调试同一组用例时**，用 [`harmonyos-replay`](docs/local-replay.md) 在一个 JVM 里连跑多批。每批单独出报告、释放设备，发现子 Flow 或依赖有改动就重新检查。普通 `test` 保留原来的用法。
- **还没连设备时**，可以检查入口和子 Flow。比如把 `text` 写成 `txet`，会提示子文件的具体行列。`pressKey: Lock` 符合上游语法，但当前鸿蒙驱动没有这个键的映射。参见 [56 个命令名及参数限制](docs/flow-check.md#命令和参数速查)。
- **同名按钮分不清时**，在 VS Code 或本地 Web 工作台选择「容器内」。例如两个订单都叫“查看”，录制器可[生成带 `childOf` 的选择器](examples/command-lab/README.md#录制两个同名的按钮)。点「跟踪定位」，换序后检查同一目标的位置和匹配数。
- **只关心一块画面时**，先裁剪控件，再指定要比较的矩形，排除时间等允许变化的内容。[图标样例](docs/visual-calibration.md#只比较图标)只比较 7,600 个像素，校准和实际断言都检出 3,482 个变化。
- **检查系统主题时**，可在 API 20+ 测试设备上安装[只读测试包](examples/theme-probe/README.md)，启用 `assertLightMode` 和 `assertDarkMode`。应用自己的主题仍需单独断言。
- **核对单击和双击时**，用[独立的 ArkUI 示例](examples/command-lab/README.md)观察两个计数。省略 `delay` 的 `doubleTapOn` 会发出一次原生双击。显式指定间隔时按两次点击执行。
- **想知道同一行第二次点到了哪里时**，在工作台勾选[完整 Trace](docs/workbench.md#回看操作前后画面)。选中那次执行，点图看控件，切换前后画面。要实际复现，可从原入口重跑，在这一次点击前暂停。只查历史无需重跑。
- **排查失败时**，在「执行报告」中点「查看失败现场」，对照同一次尝试的截图、布局、匹配数量和等待耗时。只读取已有记录，不会重新点击或提交数据。
- **给跨框架页面写用例时**，先看系统能读到什么。[横竖屏实测](docs/progress/2027-01-01-frameworks/README.md)里，Taro 可以凭 ID 再次点到已改名的按钮，uni-app 按文字和输入提示完成跨页回放。Kuikly 样例需要宿主用 ArkUI 渲染标签，系统树里才有对应的 ID。

[77 份示例](docs/progress/2027-01-01-scope-and-theme.md)用到了 42 个不同的命令名。查某条命令能否直接运行，请看[设备条件和参数限制](docs/flow-check.md#命令和参数速查)。

## 在 VS Code 里录制和回放

1. 在 VS Code 1.95+ 中选择「从 VSIX 安装」，打开便携包的 `source` 目录。将 `harmonyosRecorder.cliDirectory` 设为解压后包含 `bin` 和 `lib` 的 `cli` 目录。[配置 Java 和 HDC](packages/vscode/README.md#安装与配置)
2. 在命令面板运行 `HarmonyOS: 打开流程录制`。连接设备，启动应用，在截图或控件树里选中目标。先看匹配数，再选「点击控件」或「断言控件可见」。也可以[直接在设备上做手势](packages/vscode/README.md#在-vs-code-里录制真机触摸)。
3. 保存 YAML，点击「回放流程」。运行时可以看当前行、子 Flow 和重试记录。失败后点选步骤，跳到对应源码、截图和日志。停止后等设备释放，再重跑失败入口。

### VS Code 与本地 Web 工作台

在 VS Code 运行 `HarmonyOS: 打开流程录制`，或[从终端启动本地 Web 工作台](docs/workbench.md)。两边都能从截图选控件、保存标准 YAML、在子 Flow 上打断点。执行报告把每一步的耗时、源码、截图和设备释放结果放在一起。要把失败现场发给同事，可导出离线 HTML。

[用 ComponentCollection 跑一次](docs/workbench.md#在子-flow-里停一次) · [模拟器对照记录](docs/progress/2026-12-30-workbench.md)

**逐步调试**　使用配套的 CLI 和 VSIX。打开入口 YAML，在命令起始行添加断点，执行 [HarmonyOS: 调试当前 Flow](packages/vscode/README.md#在-vs-code-逐步调试-flow)。支持暂停、继续、单步进入子 Flow、跳出和只读变量。[平板断点与取树次数对照](docs/progress/2026-12-30-flow-debug-and-recording.md)

**重现断言失败**　选中失败的断言，点「调试到失败步骤」。确认后，工作台在原设备从头运行这个入口，在原先失败的那一次断言执行前暂停。先前的点击、输入会再次执行。若脚本变了，先保存并重新运行。[复现一次第 8 行的断言失败](docs/workbench.md#对照失败现场)

**录制时推荐断言**　从列表点进详情，面板会根据新出现的控件[建议一条可见断言](packages/vscode/README.md#录制时检查页面变化)。确认后才执行并记录。手指录制可选把断言写成注释。相邻的相同操作也可写成 `repeat`，保留实际次数。

[录制与回放](packages/vscode/README.md#录制与回放) · [从测试侧栏运行](packages/vscode/README.md#在测试侧栏运行和复测) · [语法检查和快速修复](packages/vscode/README.md#批量检查快速修复和跳转)

## 测试 Flutter 和其他三方框架

先看设备实际返回的控件树。不同框架共用 `HarmonyOSDriver`，能否按文字或 ID 定位，取决于页面向系统提供了什么。可以在录制面板查看，也可以从命令行读取当前页面。

```powershell
& $cli --platform harmonyos --device $device hierarchy
```

| 页面 | 用什么定位 | 已验证的例子 |
| --- | --- | --- |
| ArkUI | 优先选唯一 ID，其次选稳定文字 | [ComponentCollection](examples/component-collection/README.md) 的按钮、输入、滚动和弹窗，[HMOS 代码工坊](examples/hmos-code-lab/README.md) 的完整组件套件 |
| Flutter | 先看语义节点是否进入系统树 | [计数器](examples/frameworks/README.md#flutter-的语义标识和系统控件-id)的源代码 ID 没有出现在系统树里，改按唯一文字回放通过。手机上也曾用文字切换 My BMW 的「车型」和「热点」 |
| React Native for OpenHarmony | 同名按钮可用唯一 ID 区分 | [两个按钮文字相同](examples/frameworks/README.md#rnoh-的-id-和文字)，`counter.add` 只命中一个，切换文案后仍能找到 |
| ArkWeb 和 uni-app H5 | 系统节点可用文字或 ID。使用 `css:` 前需开启网页调试、转发端口并核对目标 WebView | [双 WebView](examples/arkweb-probe/README.md) 和[在独立 ArkWeb 宿主加载的 uni-app H5](examples/frameworks/web/README.md) |
| uni-app 鸿蒙宿主 | 按系统返回的可见文字和输入提示定位 | [Vue 3 双页样例](examples/frameworks/uni-app/README.md)在 API 22 模拟器横竖屏完成计数、详情输入、返回并核对原页面状态 |
| uni-app x | 先在系统树中查找源码 ID，未命中再看文字或输入提示 | [鸿蒙 VDOM 样例](examples/frameworks/uni-app-x/README.md)中，10 个源码 ID 都没有进入系统树。在 API 22 模拟器上，按文字计数、切换文案、检查禁用前后结果和输入保存均通过 |
| Taro React | 在系统树里核对目标 ID 和按钮文字 | [C-API 宿主](examples/frameworks/taro/README.md)切换文案后仍能按 ID 点击。横屏测试包修正了启动时的布局初始化 |
| Kuikly | 先确认渲染结果是否露出文字和 ID | [Kotlin 页面和宿主对照](examples/frameworks/kuikly/README.md)中，自带文本组件的 `testTag` 未出现在系统树里。由宿主渲染 ArkUI 文本后，文字和 ID 两条用例均通过 |
| Canvas、自绘控件 | 优先给可操作区域增加 ID，配合业务结果断言 | [自绘对照页](examples/frameworks/README.md#自绘文字和可点击区域)重现了截图可见、文字无法匹配的情况。也可以[比较指定区域的画面](examples/visual-regression/README.md) |

## 从运行报告定位问题

一次平板回归中，`tapOn` 用了 4,811 毫秒。展开第 5 行，能看到驱动只发出一次点击，计数从 2 变成 3。慢在点击后读界面时 RPC 断开，驱动转用 HDC 取树。[断连测试记录](docs/progress/2026-12-23-rpc-disconnect.md)

![运行报告按 YAML 步骤列出操作回执、取树方式和耗时](docs/images/run-navigation.png)

在 VS Code 中选择「导出证据包」，或用[命令行导出离线 HTML 和 JSON](docs/user-guide.md#离线查看运行证据)。查失败先看对应步骤有没有操作回执。若设备操作结果或清理状态为 `unknown`，先[核对原会话](docs/session-maintenance.md)，避免重复点击或提交。

**文字对了，图标可能只剩一半。** [支付结果示例](examples/visual-regression/receipt/README.md)把状态区域裁成 770 × 245 像素。完整、裁切和恢复时，文字断言都能找到“支付成功”。图标被裁切后，匹配度降到 95.07%，截图断言在第 4 行报错。可以对照同一步的[基准图](examples/visual-regression/receipt/approved/status.png)、[实测图](examples/visual-regression/receipt/observed/actual.png)和[差异图](examples/visual-regression/receipt/observed/diff.png)。

## 改动后如何安排回归

- **只改了一个子 Flow**。从 [VS Code 查询引用它的入口](docs/flow-impact.md)，或在 Git 工作区执行 `harmonyos-plan --changed-since HEAD` 查看建议复测范围。
- **有两台设备**。用 `--shard-split 2` 分担用例，或用 `--shard-all 2` 让两台各跑完整套件。[规划、运行和合并报告](docs/device-shards.md)
- **接入 CI**。先检查语法和设备，再按退出码判断执行结果，归档 JUnit、截图与日志，并核实设备释放。首次结果和重试后结果分别统计。[单设备 CI](docs/ci.md) · [多轮统计](docs/device-shards.md#从多轮记录计算中位数) · [按作业 ID 停止](docs/ci.md#停止单设备任务)

## Agent 接入

[**鸿测 Agent 开源仓库**](https://atomgit.com/HarmonyPandaWorkshop/hongce-agent)提供 MCP、HTTP 和 CLI 入口。可以让智能体根据测试需求起草用例和 YAML，审核后登记到 worker。鸿测负责提交任务、查进度和生成 HTML 报告，设备动作与清理由 Maestro HarmonyOS 执行。

例如，向已接入鸿测的智能体发送下面的请求。

> 跑一遍已登记的登录回归。把失败的 YAML 行、截图和设备释放结果放进报告，单列未执行的用例。

[配置鸿测 worker](https://atomgit.com/HarmonyPandaWorkshop/hongce-agent/blob/main/docs/worker-device-execution.md) · [直接调用本地 JSONL 协议](docs/agent-protocol.md) · [Node.js 客户端示例](examples/agent-client/README.md)

### 直接使用仓库里的 Skill

从本仓库的 `integrations/skills/` 选择一个目录，加载到支持本地 Skill 的工具中。保留目录里的脚本，运行这些脚本只需 Python 3.10 以上版本的标准库。回放用例需要适配版 CLI，分析已有报告或复算表格无需连接设备。

| 要做的事 | 加载的 Skill | 示例请求 |
| --- | --- | --- |
| 写一条用例 | [maestro-harmonyos-flow](integrations/skills/maestro-harmonyos-flow/SKILL.md) | 查看当前页控件树，写一条输入后保存的 Flow，检查保存结果。 |
| 定位失败 | [maestro-harmonyos-triage](integrations/skills/maestro-harmonyos-triage/SKILL.md) | 从这份运行目录找到失败步骤，确认设备是否已释放。 |
| 比较两个版本 | [maestro-harmonyos-benchmark](integrations/skills/maestro-harmonyos-benchmark/SKILL.md) | 用两版都通过的批次比较耗时，另外列出全部批次的通过率。 |
| 核验发行包 | [maestro-harmonyos-release](integrations/skills/maestro-harmonyos-release/SKILL.md) | 核对源码锁、补丁和这一版下载的六个附件。 |

## 实测数据

| 场景 | 结果 | 复现条件 |
| --- | --- | --- |
| 1 月 1 日，API 22 模拟器，ComponentCollection 六条 Flow，新旧各 3 批 | 按批启动与常驻执行的中位耗时为 89.659 秒和 74.307 秒，缩短 **17.12%**。三批含退出共省 **53.748 秒（19.16%）**。36 次 Flow 均通过，6 批都已释放设备 | [最终复测与计时明细](docs/progress/2027-01-01-local-replay/README.md#最终复测) |
| 同日，同一模拟器和用例，首次性能对照 | 单批中位耗时从 104.637 秒降至 74.394 秒，三批总耗时缩短 **16.46%**。首批较慢。两轮对照均开启自动选路，另测强制 ID 查询时定位反而变慢 | [首次对照](docs/progress/2027-01-01-local-replay/README.md#首次对照) · [单独查 ID 的耗时](docs/progress/2027-01-01-local-replay/README.md#单独验证设备侧-id-查询) |
| 1 月 1 日，VS Code 检查 YAML，v0.2.5 与源码版各 20 次 | 把 `text` 写成 `txet` 时，源码版一次调用就能返回行列。中位耗时从 3.94 秒降至 1.87 秒，缩短 **52.62%**。正确文件耗时接近 | [正确与错误文件对照](docs/progress/2027-01-01-flow-runtime/README.md#检查一个-yaml-文件要启动几次-java) |
| 1 月 1 日，单台 API 22 模拟器，HDC 直连 | v0.2.5 与性能改动提交 `695a26ba` 各 20 次，40 次首跑通过。启动应用至截图的中位耗时从 14.961 秒降至 13.767 秒，缩短 **7.98%**。两次点击合计的 P95 增加约 201 毫秒 | [分步计时和逐次结果](docs/progress/2027-01-01-flow-runtime/README.md) |
| 1 月 1 日，两台 API 22 模拟器，RPC 并行跑 5 条 Flow | 同一对构建各跑 20 批，200 次用例首跑通过，80 个分片均已释放。整批中位耗时从 61.213 秒降至 59.248 秒，缩短 **3.21%** | [分片耗时和复算方法](docs/progress/2027-01-01-flow-runtime/README.md#两台模拟器并行执行五条-flow) |
| 12 月 31 日，单台 API 22 模拟器，HDC 直连 | 优化前后各 6 次，全部通过。启动应用至截图的中位耗时从 15.469 秒降至 12.864 秒，缩短 **16.84%**。两次点击合计缩短 **20.41%**，每轮 HDC 调用从 44 次降至 26 次 | [9 步 Flow 和逐步耗时](docs/progress/2026-12-31-release-025/README.md#同机切换页签) |
| 12 月 31 日，两台 API 22 模拟器，RPC 并行跑 5 条 Flow | 优化前后各 6 批，60 次 Flow 首跑通过，24 个分片全部释放。单批中位耗时从 55.588 秒降至 53.572 秒，缩短 **3.63%**，新版在 6 对中快了 5 对 | [分片计划、逐批结果和复算脚本](docs/progress/2026-12-31-release-025/README.md) |
| 12 月 30 日优化取树次数，同一台 API 22 模拟器切换页面 | 两个构建各跑两次，均通过并释放设备。每轮读树 14 次降到 9 次，启动应用至截图平均 29.94 秒降到 19.52 秒，耗时缩短 **34.8%** | [9 步 Flow、HDC 直连、逐轮耗时](docs/progress/2026-12-30-flow-debug-and-recording.md#在-deveco-模拟器上计时) |
| 12 月 29 日构建与 v0.2.4 同机对照 | 两台 API 22 模拟器分担 5 条 Flow，旧版通过 13/20，开发版通过 18/20。共同通过的 13 对中，单批中位耗时从 98.859 秒降至 85.489 秒，缩短 **13.52%** | [5 条 Flow、并行准备、失败原因及逐批记录](docs/progress/2026-12-29-batches/README.md) |
| 两台 API 22 模拟器分担 5 条 Flow | 20 批全部通过，单批中位数 **57.654 秒**，P95 为 59.391 秒。100 次用例执行，40 个会话全部释放 | [v0.2.3 便携包，含逐批记录](docs/progress/2026-12-27-v023-package.md) |
| 同一台平板执行 HMOS 完整套件 | HDC 取树用时 9 分 33 秒，RPC 取树用时 6 分 03 秒。两次运行的 98 条步骤结果逐条一致 | [单组对照与 RPC 使用条件](docs/development-design.md#rpc-取树) |
| 鸿蒙手机执行 HMOS 完整套件 | **20/20 首次通过**，共 4 小时 17 分 34 秒，单轮平均约 12 分 52 秒 | [手机固定版本记录](docs/progress/2026-11-05-hdc-cleanup.md#完整套件-20-轮) |
| HarmonyOS 7 平板执行同一套件 | **20/20 首次通过**，共约 3 小时 29 分钟，单轮平均约 10 分 25 秒 | [平板固定版本记录](docs/progress/2026-11-06-tablet-v012.md) |

各行使用各自记录中的构建、设备和用例。手机和平板各自连续执行，均未重试或人工干预。[API 26 真机的点击、滚动和取树耗时](docs/device-benchmarks.md) · [跨框架录制实测](docs/progress/2026-12-28-framework-and-hap.md)

## 能力与边界

Maestro 负责解析 YAML、编排 Flow、等待和断言。电脑端的 `HarmonyOSDriver` 把 UITest 布局转换成 Maestro 节点，通过 HDC 执行动作。常规运行使用已安装的应用，录屏默认关闭。

- 支持子 Flow、参数、条件分支、显式重试、截图断言和录屏。权限变更、清理应用数据、旋转屏幕和导入媒体有设备及签名要求。[命令支持范围](docs/user-guide.md#当前支持范围) · [录屏与恢复](docs/recording-diagnostics.md)
- CLI 支持同机多设备并行。一次 VS Code 回放和单个底层会话各使用一台设备。现有 MCP 服务由鸿测提供。跨主机调度和云端设备尚未接入。
- 已有 HarmonyOS 手机、平板和模拟器记录。独立 OpenHarmony 设备尚未实测。[系统兼容范围](docs/platform-compatibility.md)

## Maestro 源码 fork

本仓维护鸿蒙补丁、VS Code 扩展、脚本和示例。调试 Kotlin 驱动时，可以直接检出 [AtomGit 上的完整源码](https://atomgit.com/GeorgeGcs/maestro-source-fork)或 [GitHub 稳定分支](https://github.com/GeorgeGcs/Maestro-fork/tree/harmonyos/stable)。复现指定构建时，请按 [源码锁](source-fork.lock.json)选择提交。

[开发设计](docs/development-design.md) · [从源码构建](docs/build-reproducibility.md) · [补丁与源码核对](docs/ci.md#核心回归与源码-fork) · [主机测试](host-tests/README.md) · [参与贡献](CONTRIBUTING.md)

## 许可证

本仓新增内容采用 [Apache-2.0](LICENSE)。引入内容保留各自的许可证和版权声明，见 [NOTICE](NOTICE)、[第三方来源](THIRD_PARTY.md)和[图片来源](docs/images/README.md)。

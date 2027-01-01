# 录制、调试和报告工作台

第一次接触 Maestro，可以先在「操作录制」里点一次控件，看看生成的 YAML。用例写好后，在「运行调试」里进入子 Flow，停在准备执行的命令上。断言失败时，「执行报告」把运行时的源码、截图、日志和清理结果放在同一页。

VS Code 和本地浏览器使用同一套页面和执行逻辑。使用同版的 CLI 和 VSIX。v0.2.4 仍可按[原来的步骤](user-guide.md)录制回放。

## 选择入口

| 要做的事 | VS Code | 本地浏览器 |
| --- | --- | --- |
| 点选控件、检查匹配数量、生成和保存 YAML | 支持，使用编辑器保存对话框 | 支持，新建文件到启动时指定的项目 |
| 调试入口、进入子 Flow、设置断点、观察变量 | 工作台和 VS Code 原生调试器 | 工作台，暂停后在可执行命令旁设置断点 |
| 运行结束后看截图、源码和日志 | 可继续跳回编辑器或打开文件 | 可直接查看当前运行的证据 |
| 查看失败现场 | 只读核对本次执行的画面、布局和等待记录 | 同样可以只读查看，设备释放后也可打开 |
| 调试到失败步骤 | 在已保存的单个入口里重现失败，保留已有断点 | 选择原设备，确认后重跑，停在断言前 |
| 离线报告 | 从当前运行导出 | 下载 HTML，浏览器关闭后仍可打开 |
| 手指触摸录制、安装 HAP、测试侧栏、历史复测 | 使用原有插件命令 | 使用插件完成这些操作 |

### 准备应用和 CLI

以下示例使用已安装的 [ComponentCollection](../examples/component-collection/README.md)，包名 `ohos.samples.componentcollection`，启动入口 `MainAbility`。打开应用，回到「组件」首页，确认屏幕上有「按钮与选择」。更换应用时，需要同时替换包名、入口和测试步骤。

先准备 JDK 17、Node.js 22.12+ 和 HDC。检查 `JAVA_HOME` 和 `MAESTRO_HARMONYOS_HDC`，或将工具加入 PATH。

**使用发行包**　下载并核验 [Windows 便携包和 VSIX](releases/0.2.5.md#附件与安装)。在解压后的便携包根目录打开 PowerShell，将 VSIX 放在当前目录。只使用 VS Code 时，直接安装 VSIX 即可。要在浏览器中使用同一份工作台，执行下列命令。扩展里已经包含运行所需的 Node 依赖。

```powershell
$cli = (Resolve-Path ./cli).Path
$project = (Resolve-Path ./source/examples/component-collection/workbench).Path
$vsix = (Resolve-Path ./maestro-harmonyos-recorder-0.2.5.vsix).Path
$webDir = Join-Path $PWD 'workbench-0.2.5'
[IO.Compression.ZipFile]::ExtractToDirectory($vsix, $webDir)
$web = Join-Path $webDir 'extension/dist/src/web-workbench.js'
```

只需解压一次。更新版本时使用新的目录，避免混用旧文件。

**从源码构建**　按[环境准备和构建 CLI](setup.md)生成 `installDist`。在仓库根目录执行以下命令。

```powershell
$cli = (Resolve-Path ./.upstream/maestro/maestro-cli/build/install/maestro).Path
$project = (Resolve-Path ./examples/component-collection/workbench).Path
npm --prefix packages/vscode ci --ignore-scripts
npm --prefix packages/vscode run compile
$web = (Resolve-Path ./packages/vscode/dist/src/web-workbench.js).Path
```

### 从 VS Code 打开

1. 使用发行包时，安装已下载的 VSIX。从源码构建时，在上面的终端执行 `npm --prefix packages/vscode run package`。在 VS Code 的扩展视图选择「从 VSIX 安装」，选择 `packages/vscode/dist` 中刚构建的文件。
2. 打开并信任 `$project`。按[设置说明](../packages/vscode/README.md#安装与配置)填写 `harmonyosRecorder.cliDirectory` 的绝对路径。要跟随示例查看变量，在用户设置里配置 `"harmonyosRecorder.debugVariables": ["CITY", "output.count"]`。
3. 执行 **HarmonyOS: 打开流程录制**。从「操作录制」连接设备，或切到「运行调试」点「启动调试」，按提示选择文件和设备。编辑器里改过的入口、子 Flow 和脚本都应先保存。也可以用 [F5、F10 和 F11](../packages/vscode/README.md#在-vs-code-逐步调试-flow)直接调试。

### 从本机浏览器打开

在刚才的 PowerShell 中运行下方命令。若项目里已有自己的用例，将 `$project` 改为该项目目录。

```powershell
node "$web" `
  --root "$project" --cli "$cli" `
  --app ohos.samples.componentcollection --ability MainAbility `
  --watch CITY --watch output.count
```

在本机浏览器打开终端打印的完整地址。启动地址只能使用一次，五分钟内有效。程序只监听 `127.0.0.1`，默认自动分配端口。不要把链接放进日志或转发给别人。

- 只选择可信项目。Flow 和它引用的脚本会以当前用户权限在主机上执行。请在执行前检查来自其他人的文件。
- 用页面内的「刷新设备」「刷新文件」更新列表。**刷新整个标签页、关闭标签页或在终端按 Ctrl+C 会结束本次工作台会话。** 先保存录制草稿，停止运行，等界面确认设备已释放。再次使用时重新运行命令。
- 测试设备较多时，可用 `--device <HDC 设备 ID>` 限定一台。`--module` 可指定启动模块。未填写 Ability 时由适配层查询应用入口。工具未加入 PATH 时可用 `--java` 和 `--hdc` 指定原生可执行文件。完整参数见 `node "$web" --help`。
- 同一设备在同一时刻只交给一个入口。两边用同一套设备状态目录。自定义时，浏览器的 `--device-state`、VS Code 的 `harmonyosRecorder.deviceStateDirectory` 和已设置的 `MAESTRO_HARMONYOS_SHARED_DEVICE_STATE` 应指向同一目录。若显示「释放未确认」，请先[检查原会话](session-maintenance.md)。

## 录一条能连续回放的用例

1. 在「操作录制」选中设备，填写应用包名并连接。点击画面上的「全局方法」可以选中文字节点。在控件树中选 `tabBar3` 可以改用父控件 ID。看右侧的匹配数量，确认是一个，再点「点击控件」。
2. 页面进入全局方法列表，右侧会建议检查「弹窗」。核对中间预览后选择「加入断言」。这会在设备上检查目标，通过后把 `assertVisible` 追加到草稿。若建议不同，手动选中文字并断言可见。
3. 从控件树选择 `tabBar0`，点击回到首页。跳过多余建议，保存为 `tabs.yaml`。浏览器会在项目根目录新建文件，重名时要求换名。撤销只移除最后一条草稿记录，设备画面保持不变。
4. 点「回放」直接执行草稿。要回放磁盘上修改后的内容，在「运行调试」选择文件再点「运行」。上面三步都在应用内执行，起点和终点相同，适合复测。

![选中全局方法后预览可见断言](images/workbench-recorder.jpg)

### 切换语言或列表换序后，原来的定位还能用吗？

先在控件树里选中一个有唯一 ID 的目标，点「跟踪定位」，再改变页面并刷新。面板会用同一个选择器核对新画面。`1 → 2` 表示原本唯一的选择器现在匹配两项。`1 → 1` 还要看控件是否可见、可用，中心位置是否被遮挡，以及所在 WebView 是否变化。页面只暴露文本时，切换语言可能让原来的文字匹配不到。

跟踪只读取已有的录制快照。它不会自动改用坐标，也不会把跟踪动作写进 Flow。选中同一位置的业务记录是否正确，仍应由一条断言确认。可用[独立样例](../examples/command-lab/README.md)检查文案、换序、重名和重启。

## 在子 Flow 里停一次

选 [debug.yaml](../examples/component-collection/workbench/debug.yaml) 作为入口，点「启动调试」。[child.yaml](../examples/component-collection/workbench/child.yaml) 由主文件调用。

| 位置 | 操作和预期结果 |
| --- | --- |
| 主文件第 6 行 | 停在 `launchApp` 之前。点两次「跳过」，每次等下一条命令停住 |
| 主文件第 8 行 | `output.count` 变成 1。「进入」后停在子文件第 3 行 |
| 子文件第 3 行 | 在第 5 行 `tapOn` 左侧点出红点，再点「继续」 |
| 子文件第 5 行 | 首页尚未切换。点调用栈可核对主文件第 8 行和子文件第 5 行 |
| 主文件第 9 行 | 从子文件点「跳出」，确认页面已切换，再点「继续」完成断言和截图 |

![子流程断点和两层调用栈](images/workbench-debug.jpg)

右上角可切换[深色界面](images/workbench-debug-dark.jpg)。预览是异步采集的最近一帧，时间显示在画面下方。暂停要等正在执行的命令结束。调试变量只读，默认不观察额外变量。图中额外观察了示例中的占位字段 `PASSWORD`，用来检查遮盖效果。不要把真实密码写进用例。

## 回看操作前后画面

订单 A 和 B 各有一个“查看”按钮。两次换序都执行 `swap.yaml` 第 8 行。只看行号，分不清哪一次把订单 B 移到了左侧。

下面使用从当前源码一起构建的 CLI 和工作台。先在专用设备安装并打开[操作核对样例](../examples/command-lab/README.md)，在同一目录保存这两个文件。只运行 `double.yaml`。

`double.yaml`

```yaml
appId: org.harmonypanda.maestro.commandlab
---
- launchApp
- repeat:
    times: 2
    commands:
      - runFlow: swap.yaml
- assertVisible: 当前订单 B
- takeScreenshot: last
```

`swap.yaml`

```yaml
appId: org.harmonypanda.maestro.commandlab
---
- tapOn:
    id: order[.]open
    childOf:
      id: orderCardB
    retryTapIfNoChange: false
- tapOn:
    id: demo[.]order
    retryTapIfNoChange: false
```

1. 勾选右上角 **完整 Trace**，运行 `double.yaml`。成功并释放设备后，在「执行报告」搜索 `swap.yaml`。结果包括两次进入子流程和四次点击。选第 5 步，检查第一次换序。
2. 在控件列表点 `orderCardB / order.open`，切换左下角的操作前后画面。可以看到 B 从右侧移到左侧。直接点截图也能定位控件。多次点同一位置可切换重叠的节点。这里的点击只选中截图内容，不操作设备。
3. 选择第 8 步。这是第二次换序，B 又回到右侧。两步都对应 `swap.yaml` 第 8 行。步骤详情可核对本次定位、点击前确认、输入回执和稳定等待。采集本身也花时间，请勿拿整步时间当作点击耗时。
4. 只想查以前的结果，断开录制连接，点 **历史回看**，选中项目中保存的一次运行，点 **只读打开**。只读模式禁用重跑和设备操作。**退出回看** 后回到当前报告。将来要离开项目查看，可在本轮报告中先导出离线 HTML，用鼠标悬停或 Tab 键选中控件行，查看截图中的位置。

![第 5 步完成后，订单 B 在左侧，右栏显示第 8 行的定位和点击耗时](images/workbench-step-trace.png)

**在设备上复现第 8 步**　回到本轮通过的报告，选第 8 步，点 **调试到所选步骤**。确认设备和入口后从头重跑，前三次点击会再次执行。到第二次换序前停在 `swap.yaml` 第 8 行。此时可以单步，也可以停止并检查释放结果。需要已保存的单入口，源码、静态依赖、退出状态、设备释放和操作回执均能核对。草稿、目录套件、按变更选取的用例或带安装的任务请手动调试。执行路径发生变化会停止。用例如果涉及支付或提交数据，先准备可以重复执行的环境。

**留存范围**　默认关闭。开启后，同一次运行最多为 100 个可见叶子步骤额外采集前后画面和控件树，每份补充布局最多 4 MiB，合计最多 32 MiB。达到上限后原有的步骤事件、失败证据和 `takeScreenshot` 仍按原规则处理。截图与布局分开采集，时间差显示在列表上方。图像尺寸、步骤归属或摘要不符时不画框，不能确定对应关系时不推断位置变化。列表最多显示 512 项，优先保留有变化的节点。原始布局、截图和日志可能含用户数据，建议只在测试账号和受控目录中打开。

[查看模拟器记录和独立 CLI 命令](progress/2027-01-01-step-trace.md)

## 对照失败现场

要复现下面的报告，在上述示例项目里新建一个单独文件 `expected-miss.yaml`。不要加入正常回归套件。先确认应用重新启动会回到「组件」首页。这个样例刻意省略切到「全局方法」的点击。

```yaml
appId: ohos.samples.componentcollection
name: expected-miss
---
- launchApp
- assertVisible:
    id: tabBar3
- takeScreenshot: before-check
- extendedWaitUntil:
    visible: 弹窗
    timeout: 1800
```

运行这份文件。预期第 4 步失败，定位到第 8 行。选中「执行报告」中的失败步骤，点 **查看失败现场**。本例第 7 行主动保存了一张首页截图。失败时如果仍在首页，且保存的布局里“弹窗”匹配 0 项，先检查有没有漏点页签。等待超时本身无法说明页面为什么没有出现。

### 先看已有记录

- 左侧优先展示本步执行前的附件。没有时，向前找本次调用、同一份源码、同一层子 Flow、同一轮重试里最近一个有附件的成功步骤。图注会标明早先的执行序号。两张截图可能隔着其他动作，留意时间差。
- 右侧展示失败时的附件。截图和布局分别标注采集时间。选区坐标来自布局，只有唯一命中且边界有效时才显示。布局与图片来自两次采集，不能据此推断点击瞬间是否存在遮挡。
- 只对可还原的简单文字或 ID 做离线计数。正则、变量、复合条件和 CSS 等选择器不推算数量。没有可用布局与匹配 0 项是两种结果。系统键盘标识只说明这份布局里有键盘节点。
- 文件损坏、超过 4 MiB、时间或归属不符时，回看省略对应附件。执行记录不完整、源码摘要不匹配时，不提供现场入口。可继续查看已有日志和设备释放状态。

这是 VS Code 与本地 Web 工作台共用的源码版功能。打开和关闭现场只切换已有报告内容，不新拍截图，不连接设备，不运行 YAML。面板仅接收布局统计和命中区域，不传递原始控件树。截图、原文和错误信息仍可能包含敏感内容。

![第 8 行断言失败，回看两张截图、可见布局和查询耗时](images/workbench-review.jpg)

**三个时间怎么看**　上图的 YAML 写的是 1800 毫秒。Maestro 根据距上次交互的时间计算实际查询预算，前面的显式截图等操作可能已占去一部分时间。查询开始时只剩 10 毫秒，已经发出的查找用时 877 毫秒。整步耗时 2.23 秒，还包含失败时取树等工作。判断等待问题时，应分别核对脚本设置、查询耗时和整步耗时。

### 需要重新执行时

点「返回步骤列表」。以下步骤会再次执行用例。

1. 选中失败断言，点「调试到失败步骤」。核对提示中的设备、入口文件和暂停行。取消会留在报告页。
2. 点「确认调试」。应用从入口重新执行，到第 8 行执行前停住。之前的点击、输入、脚本和截图会再次执行，请先确认测试数据能重复使用。已有断点可能先停住，点「继续」即可。
3. 查看当前画面和调用栈。点「停止」，等报告出现「已释放」。在 `extendedWaitUntil` 前加上对 `tabBar3` 的点击，保存，再点「运行」验证修改。

「调试到失败步骤」只适用于本轮已保存的单文件入口及其静态依赖，且失败原因是已核实的断言。草稿、目录套件、安装任务、设备回执不完整或释放未确认时不会启动。修改过文件就重新运行生成报告。循环或子 Flow 会按执行次序匹配，若分支提前改变，会在不匹配的命令执行前停止。

![缺少页面跳转时的第 4 步和第 8 行](images/workbench-failure.jpg)

每次运行在项目下的 `artifacts/recorder/` 建独立目录。步骤详情只展示能核对到本次运行的证据。运行中保留最近 200 条步骤记录。结束后最多载入 4,096 条，每页显示 40 步。超过上限会标注“最近”，其余记录请查看原始运行产物。历史列表按目录时间倒序列出最近 100 次，打开时再核对执行记录。需要分享时可从当前运行导出离线 HTML。**截图、日志、运行路径和用例原文可能含有私有信息，分享前请检查。** 导出的 HTML 可以离线查阅，启动调试和控制设备仍需要本地服务或插件。

## 常见情况

| 现象 | 处理 |
| --- | --- |
| 文件没有列出 | 从包含用例和依赖的最小项目目录启动。文件列表跳过链接、生成目录和除 `.maestro` 外的隐藏目录，最多列 600 个 YAML，扫描深度上限 12 |
| 无法确认依赖 | 使用项目内可核对的静态 YAML 和 JS 路径。Web 入口单文件上限 4 MiB，单次最多核对 200 个文件、合计 64 MiB |
| 设备正在使用 | 回到持有会话的窗口断开录制或停止运行。释放后点「刷新设备」。仍可先在「运行调试」离线检查语法 |
| 没有源码或截图 | 核查本次运行目录是否保留，文件是否已被修改。缺少可验证的文件时，面板不会拿当前编辑器内容替代原始证据 |

[模拟器实测记录](progress/2026-12-30-workbench.md) · [VS Code 插件说明](../packages/vscode/README.md)

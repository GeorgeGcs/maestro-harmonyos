# 使用指南

本文面向第一次使用本项目的应用开发者和测试人员。命令按 Windows PowerShell 编写，路径均从仓库根目录计算。当前能力与验证状态见 [README](../README.md#能力与边界)及[测试记录](acceptance.md)。

## 这个项目用来做什么

Maestro HarmonyOS 让电脑按照 YAML 测试脚本操作鸿蒙应用：启动应用、找控件、点击、输入文字、滑动，再检查页面结果并保存截图。应用改版后可以重复运行同一份脚本，用来发现原本能走通的页面流程是否被改坏。

例如，一个“输入姓名并检查显示结果”的流程可以写一次，后续每次构建应用后重新执行，失败时查看对应日志和截图。已有 Maestro 用例的团队可以复用 Flow、参数和部分选择器写法；用例涉及的设备命令仍需按本项目的支持范围逐项检查。

本项目安装在开发或测试电脑上，不需要作为运行时库引入应用，也不是一个 ArkTS/ohpm 依赖。测试应用需要事先安装到手机。主要入口如下：

| 部分 | 用途 |
| --- | --- |
| 带鸿蒙适配的 Maestro CLI | 在终端执行标准 YAML，输出结果和截图 |
| VSCode Recorder 扩展 | 看截图、选择控件、执行操作，生成 YAML 并回放 |
| [多设备回归](device-shards.md) | 离线看计划，多个设备分担用例，或每台运行完整套件 |
| 逐台验证脚本 | 在指定设备上顺序执行相同流程，按设备和轮次整理结果 |
| CI 与固定验证计划 | 核对输入、构建文件和场景报告；需要重复统计时，另行固定轮次、必测步骤与统计口径 |

适合先接入已有测试应用中的启动检查、表单输入、页面跳转和回归流程。移植 Android/iOS 用例时，需要核对鸿蒙支持的命令和选择器，并按测试现场准备签名 HAP、账号和业务数据。

## 安装方式和前置条件

首次使用可下载已发布的 **CLI、VSIX 或便携包**，按对应版本的安装说明校验文件并配置工具。便携包包含源码、脚本和 CLI，从包内 `source` 运行脚本时用 `-CliDir ../cli` 指定随包分发。 [发行页](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/releases)

需要开发或自行构建时，按下文获取固定 Maestro 上游版本、应用适配补丁，再构建 CLI 与 VSIX。下文构建步骤及默认 CLI 路径按源码工作区编写。仅安装普通 Maestro 分发包不能替代本项目的适配版本。

| 项目 | 要求 |
| --- | --- |
| 开发电脑 | 本文提供 Windows 操作步骤；PowerShell 7、Windows PowerShell 5.1 已做运行脚本回归 |
| Git | 可获取本仓库和固定的 Maestro 上游提交 |
| Java | 完整 JDK 17，包含 `java`、`javac`；本文按已验证版本配置 |
| Node.js | 本指南统一使用 22.12 或以上并安装 npm，供 CLI 前端资源与 VSIX 构建使用；本项目实测为 24.14.0 |
| HDC | 与手机匹配的 DevEco SDK/HDC，可发现已经授权的本机设备 |
| VSCode | 使用录制扩展时需 1.95 或以上；本次实际验证为 1.140 |
| 手机 | 开启 USB 调试并授权、已解锁、保持亮屏；设备应提供适配所需的 UITest 能力 |
| 测试应用 | 已安装，已知 bundle 名称、入口 Ability、可选 module；页面和权限已准备好 |

首次构建会下载 Gradle、依赖和上游资源，需要联网。CLI 与 VSIX 是两个独立产物；VSIX 不包含 JDK、HDC 或 Maestro CLI。只使用 CLI 时不必安装录制扩展。

应用的 bundle 名称通常从 `AppScope/app.json5` 获取，入口 Ability 和 module 从应用的 `module.json5` 核对。以下示例中的 `org.example.demo`、`EntryAbility`、`entry`、页面文字及工具路径都需要换成自己的值。仓库不附带这个示例包名的可安装应用。

还没有测试应用时，可以按 [HMOS 代码工坊说明](../examples/hmos-code-lab/README.md)获取固定版本的官方工程，用 DevEco 构建、为自己的设备签名并安装。该样例需要 API 24 SDK，兼容 API 23 及以上设备；本仓附带前台常亮补丁、单页 Flow 和串联输入、按钮、弹窗及导航的[完整套件](../examples/hmos-code-lab/flows/suite/README.md)，已测范围见[手机记录](progress/2026-11-05-hdc-cleanup.md)与[平板 20 轮记录](progress/2026-11-06-tablet-v012.md)。已有 ComponentCollection 应用时，可直接使用[对应场景](../examples/component-collection/README.md)。两组应用的包名、页面和控件不同，不能混用 Flow。

## DevEco 电脑模拟器的社区复测

一位使用者用 v0.1.5 Windows CLI 和同版 VSIX 测试了 ArkUI 应用「质检抽样台」（`com.aasd23.ugcarkuisample`）。环境为 Windows 11 25H2、VS Code 1.148.0、JDK 17.0.20.1、HDC 3.2.0f，设备为 DevEco MateBook Pro 电脑模拟器（`2in1`、x86_64、API 24、`6.1.0.125(SP12DEVC00E47R1P3)`）。[社区原始报告与 YAML](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/issues/48)

1. 在模拟器安装测试应用，用 `hdc list targets` 取得设备 ID。保存原报告的六步 Flow，从 CLI 解压目录执行 `./bin/maestro.bat --platform harmonyos --device '<设备 ID>' test ./pc-arkui-smoke.yaml --format junit --output ./junit-01.xml`。每轮单独保存报告，核对退出码和 JUnit。
2. 社区报告中，启动应用、检查「原始件号」、切换排序并恢复的单条 Flow 为 **20/20**。每轮 JUnit 为 1 项通过、0 项失败，耗时 20.00～34.95 秒。这组数据与 HMOS 手机和平板的完整套件分别统计。
3. 在录制面板依次添加启动、点击「倒转原序」、断言「恢复原序」，保存并回放。报告记载 1/1 Flow 通过，耗时 17 秒。该版本在启动早期停止、带 BOM 和 CRLF 的步骤跳转上另有两项反馈。[启动停止](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/issues/3) · [源码行跳转](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/issues/12)

## 从源码构建 CLI

### 1. 获取仓库、配置工具

在准备存放项目的目录执行：

```powershell
git clone https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos.git
if ($LASTEXITCODE -ne 0) { throw '仓库获取失败。' }
Set-Location ./maestro-harmonyos

# 以下两个路径是示例，必须改为本机实际路径。
$env:JAVA_HOME = 'D:\tools\jdk-17'
$env:PATH = (Join-Path $env:JAVA_HOME 'bin') + [IO.Path]::PathSeparator + $env:PATH
$env:MAESTRO_HARMONYOS_HDC = 'D:\tools\openharmony\toolchains\hdc.exe'

./scripts/check-environment.ps1 -HdcPath $env:MAESTRO_HARMONYOS_HDC
if ($LASTEXITCODE -ne 0) { throw '请先补齐环境检查中未通过的项目。' }
& $env:MAESTRO_HARMONYOS_HDC list targets
```

环境检查只查工具，不证明设备已经连接。最后一条命令应列出目标设备；为空时先处理 USB 连接、调试授权和 HDC，再往下执行。`-HdcPath` 接受文件路径；若 HDC 已在 PATH，环境检查可不传此参数。

可以将上述环境变量设置保存在本机 `config.local.ps1` 中，后续用 `. ./config.local.ps1` 加载。该文件已被 Git 忽略。运行脚本会加载它，VSCode 扩展不会加载它。

### 2. 获取固定上游并应用补丁

```powershell
# 仅在首次准备未修改的上游工作副本时执行。
./scripts/prepare-upstream.ps1
./scripts/apply-upstream-patches.ps1
```

固定版本来自 [upstream.lock.json](../upstream.lock.json)，工作副本在 `.upstream/maestro`。已有适配改动时不要重复执行 `prepare-upstream.ps1`；脚本遇到本地修改会停止并保留文件。后续开发流程见[开发设计](development-design.md)。

### 3. 构建分发目录

```powershell
$env:GRADLE_USER_HOME = Join-Path (Get-Location) '.gradle-user-home'
./.upstream/maestro/gradlew.bat -p ./.upstream/maestro :maestro-cli:installDist --no-daemon --console=plain
if ($LASTEXITCODE -ne 0) { throw 'CLI 构建失败，请先检查构建输出。' }
```

成功后分发目录为 `.upstream/maestro/maestro-cli/build/install/maestro`，其中包含 `bin` 和 `lib`。后面的运行脚本和插件都使用这份分发目录。

构建遇到网络或资源下载错误时，不要先操作手机。按[环境与上游接入](setup.md)检查失败的构建阶段；主机测试方法见[测试说明](../host-tests/README.md)。主机测试通过不等于 CLI 分发包已构建。

## 跑通第一个 YAML 流程

### 1. 先验证启动、标题和截图

选择一个启动后能看到固定标题的测试页面。创建 `my-flows/first-flow.yaml`，用 UTF-8 保存：

```yaml
appId: ${APP_ID}
---
- launchApp
- assertVisible: ${START_TEXT}
- takeScreenshot: first-screen
```

在仓库根目录执行，替换包名、Ability、module 和页面标题：

```powershell
./scripts/run-harmonyos.ps1 `
  -FlowPath ./my-flows/first-flow.yaml `
  -BundleId org.example.demo `
  -AbilityName EntryAbility `
  -Module entry `
  -Env @{ START_TEXT = '输入演示' }
if ($LASTEXITCODE -ne 0) { throw '首次流程未通过，请查看上方错误和产物目录。' }
```

不需要 module 的应用可省略 `-Module`。`APP_ID` 由 `-BundleId` 自动传入，不必再写到 `-Env`。多台设备连接时加 `-DeviceId '替换为目标设备标识'`，标识来自 HDC 的输出。

脚本会打印本次 `Artifacts:` 路径。通过表示应用已启动、标题断言成功、截图步骤完成；应再打开截图，确认操作的确是预期页面。默认 `launchApp` 会先停止应用，不会清除数据、修改权限或解除锁屏。首次授权弹窗、登录状态和测试数据需要事先准备。

### 2. 再运行输入示例

现成的 [input-smoke.yaml](../examples/flows/input-smoke.yaml) 会定位输入框、输入文字、断言结果、返回并截图：

```powershell
./scripts/run-harmonyos.ps1 `
  -FlowPath ./examples/flows/input-smoke.yaml `
  -BundleId org.example.demo `
  -AbilityName EntryAbility `
  -Module entry `
  -Env @{
    START_TEXT = '输入演示'
    INPUT_HINT = '请输入姓名'
    INPUT_TEXT = '熊猫测试'
  }
```

运行前输入框应为空。`back` 应关闭键盘或回到仍显示 `START_TEXT` 的页面；目标应用行为不同时，应复制示例并调整步骤。该示例没有登录、支付或提交按钮，新增此类步骤时要使用专门的测试环境和数据。

文字和 ID 选择器按 Maestro 的匹配规则执行，可能使用正则表达式；不要把页面中缺失的文字或其他平台的控件 ID 直接照搬。定位失败时查看真实布局：

```powershell
$maestroCli = Join-Path (Get-Location) '.upstream/maestro/maestro-cli/build/install/maestro/bin/maestro.bat'
& $maestroCli --platform harmonyos list-devices
& $maestroCli --platform harmonyos hierarchy
# 多设备时，将 --device '目标设备标识' 放在 hierarchy 前。
```

鸿蒙布局中的 `hint` 会映射为 `hintText`，`id` 或 `key` 会映射为 `resource-id`。`tapOn.text` 可匹配提示文字。先看布局中实际存在什么，再选择 ID、文字或明确的坐标；截图里看得到的自绘内容不一定有可定位节点。

其他示例包括 [smoke.yaml](../examples/flows/smoke.yaml) 的控件 ID 点击和 [scroll-input.yaml](../examples/flows/scroll-input.yaml) 的滑动后重新定位。各文件开头注明所需参数和页面条件，不能在未调整参数时直接批量运行整个示例目录。

## 用 VSCode 生成流程

### 1. 安装扩展

使用发行附件时，在 VS Code 扩展视图选择“从 VSIX 安装”，选择与发行版本匹配的 VSIX（本版为 `maestro-harmonyos-recorder-0.2.5.vsix`）。CLI 可选独立分发或便携包内的 `cli` 目录。安装后打开并信任本地测试项目，继续下面的工具配置。[GitHub 附件](https://github.com/GeorgeGcs/maestro-harmonyos/releases/tag/v0.2.5) · [AtomGit 发行页](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/releases)

从源码构建插件时，在仓库根目录执行以下命令。

```powershell
Push-Location ./packages/vscode
try {
  npm ci --ignore-scripts
  if ($LASTEXITCODE -ne 0) { throw '扩展依赖安装失败。' }
  npm run package
  if ($LASTEXITCODE -ne 0) { throw '扩展打包失败。' }
} finally {
  Pop-Location
}
```

然后选择“从 VSIX 安装”，打开 `packages/vscode/dist` 中本次生成的文件。

### 2. 配置工具和应用

在 VSCode 工作区的 `settings.json` 中设置以下项目。JSON 中使用 `/` 可以避免 Windows 反斜杠转义，下面的绝对路径仍需替换：

```json
{
  "harmonyosRecorder.cliDirectory": "D:/tools/maestro-harmonyos/cli",
  "harmonyosRecorder.javaPath": "D:/tools/jdk-17/bin/java.exe",
  "harmonyosRecorder.hdcPath": "D:/tools/openharmony/toolchains/hdc.exe",
  "harmonyosRecorder.appId": "org.example.demo",
  "harmonyosRecorder.abilityName": "EntryAbility",
  "harmonyosRecorder.moduleName": "entry"
}
```

`cliDirectory` 留空时，插件使用当前工作区下的 `.upstream/maestro/maestro-cli/build/install/maestro`。如果在自己的应用工程里使用插件，应把它设为已经构建的 Maestro 分发目录的绝对路径，指向包含 `bin` 和 `lib` 的目录。无需 module 时将 `moduleName` 设为空字符串。

已经打开的 VSCode 不会自动取得后来在 PowerShell 中设置的环境变量，所以这里直接填写 `javaPath` 和 `hdcPath`。个人路径不要提交到公共仓库。

### 用浏览器录制和调试

本地 Web 工作台和 VS Code 使用同一套设备会话、回放与调试逻辑。按[启动说明](workbench.md)选择可信的测试项目。连接后从设备画面或控件树生成 YAML，保存再回放。切到「运行调试」可以启动已保存的 Flow。在「执行报告」选择失败步骤，查看对应的源码行、截图和日志，按需导出 HTML。

同一台设备一次只能由一个入口操作。准备从 VS Code 切到浏览器时，先断开录制或等上一轮显示「设备已释放」，再在另一端刷新设备列表。浏览器刷新整页会结束会话，未保存的录制不会保留。

### 调试已保存的 Flow

使用 v0.2.5 配套的 CLI 和 VSIX。打开入口 YAML，单击命令行号左侧添加断点，选择 **HarmonyOS: 调试当前 Flow**。默认先停在第一条命令前。F5 继续，F10 单步跳过，F11 进入子 Flow，Shift+F11 返回外层。暂停在下一条命令前生效。默认不显示变量值，确需查看时请在本机用户设置中列出非敏感变量。详见[调试和只读变量](../packages/vscode/README.md#在-vs-code-逐步调试-flow)。

当前源码版在「执行报告」里提供「查看失败现场」。它读取本次执行已有的附件，展示截图时间差、布局中的匹配数和等待情况，打开和关闭都不操作设备。

要重现断言失败，可以从报告点击「调试到失败步骤」。工作台核对入口、依赖和设备释放记录。确认后从头重跑，之前执行过的操作会重复。处理支付、删除或其他有副作用的场景时，使用可重复操作的测试数据。参见[工作台示例](workbench.md#对照失败现场)。

### 3. 录制、保存和回放

1. 从命令面板执行 **HarmonyOS: 打开流程录制**，连接设备并确认应用和 Ability。
2. 点击“启动应用”，等待截图与控件树出现。
3. 点击截图或控件树选中目标。确认位置后，再点“点击控件”执行操作；点击截图本身只做选择。
4. 继续输入文字、滑动、返回、添加可见断言或截图步骤。只有确认执行成功的步骤才追加到 YAML。
5. 点击“保存 YAML”，选择文件位置。面板中的“回放流程”先结束录制会话并释放设备锁，再用 CLI 执行当前面板步骤。
6. 查看回放结果和“打开产物”。回放完成后可重新连接继续录制，关闭编辑器前先保存 YAML。

优先使用唯一 ID 或文字选择器。控件无法唯一定位时，换一个节点，或明确使用“按所选坐标点击”；坐标会受尺寸和布局变化影响。保存后的 YAML 可以手工修改并用 `run-harmonyos.ps1` 运行；面板“回放流程”执行的是面板中的步骤，不会自动读取你另外修改的文件。

使用 v0.2.5 配套的 CLI 和插件时，从列表进入详情或打开弹窗后，可在「选择与操作」里查看[断言建议](../packages/vscode/README.md#录制时检查页面变化)。点「验证并加入断言」会在设备上执行 `assertVisible`。如果页面已变化，刷新后重新选取控件即可。不要重复原来的点击。

面板底部可选用 `repeat` 表达相邻的相同点击或滑动，预览、保存和回放使用同一份 YAML。取消勾选即可恢复逐条显示。开启「将断言建议写成注释」只影响之后生成或导入的触摸流程。

以上步骤通过插件点选控件生成 YAML。要记录手指在设备上的操作，请看[直接触摸录制](../packages/vscode/README.md#在-vs-code-里录制真机触摸)。录制面板在动作后刷新截图，回放时可另行勾选“预览设备画面”。需要视频时使用 `startRecording` 和 `stopRecording`。

屏幕旋转或尺寸变化后请重新连接。动作已完成但面板刷新失败时，先检查已生成的步骤和设备状态。会话仍可用时手动刷新，避免重复点击或输入。若设备显示“待核查”，保留本次记录，按[会话恢复说明](session-maintenance.md)核对后再运行。

## 批量执行和逐台验证

把同一轮要执行的流程放在单独目录，确保各文件有明确初始状态、参数齐全，再把 `-FlowPath` 换成目录即可：

```powershell
./scripts/run-harmonyos.ps1 `
  -FlowPath ./my-flows `
  -BundleId org.example.demo `
  -AbilityName EntryAbility `
  -Module entry `
  -Env @{ START_TEXT = '输入演示' }
```

一次 `test` 可为多台设备分别打开独立会话。分担入口用 `--shard-split`，每台全量用 `--shard-all`。建议先看[分配计划和时间线示例](device-shards.md)，再选择设备。按 Git 改动复测时，在本地仓库中执行 `harmonyos-plan --changed-since HEAD 套件目录` 查看范围。

需要逐轮串行记录时，显式传入设备列表：

```powershell
./scripts/test-device-matrix.ps1 `
  -FlowPath ./my-flows/first-flow.yaml `
  -BundleId org.example.demo `
  -AbilityName EntryAbility `
  -Module entry `
  -DeviceIds @('替换为设备一', '替换为设备二') `
  -Env @{ START_TEXT = '输入演示' } `
  -Repeat 1
```

只有一台设备时，数组里只写一个标识。此工具按设备和轮次顺序执行，不并行、不自动重试失败轮次。`-Repeat 20` 表示计划执行 20 轮；它不会清除应用数据或替你恢复初始状态。判断稳定性前，应固定应用、脚本、设备环境和初始状态，再按测试计划统计结果。

汇总生成 `matrix.json` 和 `matrix.md`，各轮独立留存日志与产物。通过率分母包含全部计划轮次；未执行不计为通过。详细参数、退出码和环境探测含义见[逐台设备验证](device-matrix.md)。需要 JUnit 报告时使用[CLI 批量报告命令](setup.md#批量执行与报告)。

### 在 YAML 中使用 retry

`retry` 重跑整个命令块。下面只重试只读断言；通过运行脚本的 `-Env @{ READY_TEXT = '首页' }` 传入自己的页面文字：

```yaml
appId: ${APP_ID}
---
- launchApp
- retry:
    maxRetries: 2
    commands:
      - assertVisible: ${READY_TEXT}
```

`maxRetries` 是首次执行之外的重试次数：这里最多执行断言三次，成功即结束。当前固定上游默认额外一次，最多额外三次；请显式使用 0～3 的整数，0 表示只执行一次。大于 3 的值会按 3 处理，不能据此安排更多尝试。也可用 `file: common/check.yaml` 替换 `commands`，两者只能选一个；文件路径相对当前 Flow。

重试沿用上游的 `MaestroException` 捕获边界，常见情况包括找不到元素和断言失败；部分参数错误也属于这一类。其他异常直接向外传播，不能把取消、HDC 传输异常或 JS 错误都当成会被自动重试的测试失败。

重试不会撤销已完成的动作，也不会从失败那一步继续。如果块内先点击“提交”再断言，断言失败后的下一次尝试会再次点击。输入、发送、计数累加等步骤只有在确认可重复执行、并在 YAML 中安排好恢复状态后才适合放入块中。未知结果的动作不能靠重试确认是否发生；驱动不会自动清空应用数据。YAML retry 与矩阵的 `-Repeat`、调用方重新提交整次执行分别记录。

### 固定场景并统计重试结果

需要比较首次通过与重试后通过时，使用 [test-validation-plan.ps1 的验证计划](validation-plan.md)。先声明每轮按单个 Flow 还是整套场景计数，再固定设备、源码、应用参数、轮次和必测步骤。所有计划槽位都占分母，失败后不自动补跑；不同设备和计数单位不混算。

工具用实际步骤证据核对必测动作和断言。当前 retry trace v2 同时保存来源文件身份和步骤实例，因此同内容的两个子 Flow 也能分别判断是否执行。进入第二次 retry 后，即使最终成功，也不算首次通过。旧 v1 只有来源唯一时才可证明覆盖；缺失或不完整的证据保持未知。

原始通过率、设备清理和最终资格分别展示。当前计划结束时人工介入状态为 unknown、`qualified=false`，入口返回 1；后续按计划文档复核，不改写原始执行结果。这与普通 CLI 或 CI 的退出规则不同。工具已有开发场景验证，不代表正式 20 轮稳定性统计已完成。

### 接入通用 CI 入口

需要在本机或自托管 Windows runner 固定输入并检查场景报告时，使用[CI 说明](ci.md)中的 `scripts/ci/run-device-suite.ps1`。新运行采用 v2 清单，列明源码根、预期顶层 Flow 的路径和名称、应用配置及构建记录。入口使用实际 Maestro 解析器检查静态 YAML/JS 依赖，不执行脚本或设备命令；JS 运行时的外部读写与网络访问不在此静态证明范围内。

构建完成后可用 `snapshot-build.mjs` 生成本次实际 JAR 的观察记录；它本身不构建，也不证明源码与二进制对应。旧 v1 清单需按 CI 文档迁移后才能启动新运行，已有占用记录与恢复核销入口仍可使用。

CI 分别报告原生 `execution`、设备 `released` 和 `quality.status`。质量检查按路径和名称核对原生 JUnit；格式和场景完整不代表用例成功，质量失败也不会撤销已确认的释放。该入口已有本机真机验证；[Jenkins 第 6 次模拟器作业](ci.md#gitee-和-jenkins-验证记录)已归档 JUnit 和截图。平台直接硬停之后的归档仍待实测。

## 结果存在哪里

| 入口 | 默认位置和查看方法 |
| --- | --- |
| `run-harmonyos.ps1` | `artifacts/harmonyos-日期时间-唯一标识/`；以控制台打印的 `Artifacts:` 路径为准，可用 `-Artifacts` 改输出根目录 |
| CLI 测试 | 指定的 `--test-output-dir` 下按运行和 Flow 保存报告；通过 `manifest.json` 找产物，PNG 在相应的 `takeScreenshot/` 目录 |
| VSCode 录制与回放 | 当前工作区 `artifacts/recorder/` 的独立目录；回放含 `recorded-flow.yaml`、`cli.log` 和 CLI 产物，诊断也写入 **HarmonyOS Recorder** 输出面板 |
| 逐台验证 | `artifacts/device-matrix/` 的独立目录，含汇总、每台设备每轮的 `runner.log` 与 CLI 产物 |
| 固定验证计划 | 本次 `validation-<id>/` 内的 `plan.json`、`validation-summary.json` 及其引用的各轮材料；位置见[计划说明](validation-plan.md) |
| 通用 CI | 由持久设备记录定位本次 `ci-inputs.json`、`ci-result.json`、`ci-quality.json` 与原生报告；归档范围见[CI 说明](ci.md#结果与归档) |

运行脚本保留 CLI 退出码，非零不能当作通过。逐台脚本退出 0 表示全部计划调用成功，存在失败或未执行时返回 1。不要只看截图是否生成；流程可能在截图后失败。

### 一次点击会不会执行两遍

使用 v0.2.0 或更新版 CLI 和插件时，在 VS Code 回放结果中打开“步骤通道日志 · RPC / HDC”，或展开 HTML 报告中对应步骤的同名日志。使用 `--harmonyos-agent-output` 时，可在证据索引中按 `stepId` 找到 `transport-<stepId>.log`。普通 CLI 日志可以搜索 `MAESTRO_TRANSPORT`。下面是 [API 26 平板断连实测](progress/2026-12-23-rpc-disconnect.md)中的关键记录。

```text
step=4 input=1 kind=INPUT_TAP hdc=requested
step=4 input=1 kind=INPUT_TAP receipt=confirmed
step=4 layout=1 rpc=failed reason=rpc_read_failed_HdcException policy=fallback
step=4 layout=1 hdc=ok route=fallback
```

前两行是请求点击和收到 UITest 成功回执。后两行是同一次控件树查询，RPC 失败后由 HDC 读取布局。若看到 `tap=retry reason=no_change`，说明启用了 `retryTapIfNoChange` 并触发了再次点击。这个选项默认关闭。

`hdc=process_started` 只说明主机进程已启动，可用 `callId` 核对 HDC 阶段日志。`receipt=confirmed` 也不能证明订单等业务已成功，仍需断言。若看到 `receipt=unknown` 或日志中断、缺少回执，请先核对应用实际状态再重试。步骤附件最多保留末尾 48 条，较早记录的省略数量标为 `omitted`。日志仅供排查，不能据此解除设备隔离。

日志、报告和截图可能包含设备标识、应用内容、输入文字及本机路径，分享前检查并脱敏。默认生成目录已被 Git 忽略；自己的测试工程也应设置相应忽略规则。YAML 和脚本按普通可执行测试代码审查，避免直接运行来源不明的流程。

## 检查 Flow 语法

检查文件时，CLI 会按完整 Flow 读取配置和命令。缺少 `---` 后的命令列表会提示 `Commands Section Required`，只有命令列表会提示 `Config Section Required`。同一处重复写键、在命令列表后再写一段 YAML 都会报错。`repeat.times` 和 `retry.maxRetries` 只接受非负整数。表达式在执行前求值，结果也要符合该规则。`maxRetries: 0` 会执行一次，`times: 0` 跳过循环。

```powershell
# 在 Windows 便携包的 source 目录执行
../cli/bin/maestro.bat check-syntax examples/hmos-code-lab/flows/suite/01-components.yaml
'- tapOn: 确定' | ../cli/bin/maestro.bat check-syntax -
```

单独检查命令片段可使用标准输入，或运行 `check-syntax --fragment 文件路径`。语法检查不连接设备，也不执行 JavaScript。被 `runFlow` 引用的子文件仍要有完整的配置和命令段。

v0.2.1 至 v0.2.5 的 CLI 均使用 Maestro 2.14.0。可以一次检查多个文件，在 JSON 里收集每个文件的错误。下面的命令在适配仓根目录运行。

```powershell
$cli = '.\.upstream\maestro\maestro-cli\build\install\maestro\bin\maestro.bat'
& $cli check-syntax --format json -- examples/component-collection/ci-smoke.yaml examples/visual-regression/stable-tab.yaml
$result = $LASTEXITCODE
```

| 退出码 | 含义 | 下一步 |
| --- | --- | --- |
| `0` | 所有输入都通过语法检查 | 用 `harmonyos-check` 进一步检查鸿蒙命令、媒体和截图基准 |
| `1` | Flow 或其引用有错误 | 根据 `files[].findings` 的 `line`、`column` 和 `code` 定位 |
| `2` | 输入无法读取、参数有误或检查器异常 | 先看 `files[].error` 或标准错误输出 |

例如 `main.yaml` 引用了 `child.yaml`，子文件第 4、6 行各错拼一个参数。报告里父文件的 `affectedBy` 指向子文件，两条错误出现在子文件的 `findings`。`summary.files` 只统计命令行指定的文件。只传 `main.yaml` 时，该值为 1，`summary.errors` 为 2。

v0.2.0 发行附件使用上游 2.12.0，`check-syntax` 每次检查一个文件，成功时打印 `OK`。集成 CI 时请按退出码判断结果，避免依赖成功提示的文字。

需要为一批入口生成 JUnit 时，见[批量检查与报告](flow-check.md#批量检查与报告)。用 VS Code 检查时，可从工作区多选 YAML，右键执行“批量检查 Flow 语法”。共享子 Flow 的问题会标在实际出错的文件。用 F12 跳转到本地引用，用快速修复预览并修改命令名或参数名。详见[插件操作](../packages/vscode/README.md#批量检查快速修复和跳转)。

使用 v0.2.0 或更新版 CLI 时，可运行 `maestro --platform harmonyos harmonyos-check --format json -- 文件或目录`，在交给设备之前再检查依赖和鸿蒙命令支持情况。`deferred` 表示还有条件要在运行时判断。详见[检查结果与退出码](flow-check.md#共享结果)。需要比较两张图时，可以从[裁剪同一个页签](../examples/visual-regression/README.md)开始。

从 [v0.2.2](releases/0.2.2.md#附件与安装) 起，修改公共文件后可先[查询受影响的入口并选择复测](flow-impact.md)。视觉断言漏检或误报时，可以[离线校准阈值](visual-calibration.md)。

## 首次运行预检

在仓库根目录或便携包的 `source` 目录执行。使用源码构建的默认位置时可省略 `--cli-dir`。

```powershell
node scripts/doctor.mjs --cli-dir ../cli --hdc 'D:\SDK\toolchains\hdc.exe' `
  --device YOUR_DEVICE_ID --app ohos.samples.componentcollection --ability MainAbility --module entry --json
```

省略设备时检查 Java 和适配 CLI，并报告 HDC 是否可用。指定 `--hdc` 或 `--device` 时，HDC 是必需项。提供设备后，`agent.preflight` 会检查设备连接、会话占用、UITest、应用和启动 Ability。

默认检查包含 `launchApp`，需用 `--app` 指定包名。应用只有一个可确认的启动入口时可以省略 `--ability`，结果中会出现 `ABILITY_AUTO_DISCOVERED`。若返回 `ABILITY_REQUIRED`，请补上 `--ability`。多模块应用可用 `--module` 限定模块。也可以多次传 `--command` 选择要检查的命令。

预检只读，返回码为 `0`（所选范围就绪）、`1`（输入无效或有必需项阻塞）或 `2`（有必需项未确认）。例如发现了设备和应用，但只读接口无法确认是否锁屏时，仍返回 `unknown`。

VS Code 中用 **HarmonyOS: 检查运行环境** 运行同一协议的设备检查。鸿测和其他调用方可直接使用已有 [`agent.preflight`](agent-protocol.md#3-能力与环境)。

## 离线查看运行证据

在 VS Code 运行已保存的 YAML 后，可以点击 **导出证据包**。已结束且有完整证据清单的运行都可以导出。选择 HTML 可直接打开，ZIP 解压后打开 `index.html`，JSON 适合在流水线里提取数字。打包 ZIP 需要 PowerShell 7。导出不会连接设备或执行用例。

也可从主仓根目录或便携包的 `source` 目录执行下列命令。将路径换成本次运行中含 `agent-manifest.json` 的尝试目录。每条命令选择一个新文件名，已有文件会保留。

```powershell
$attempt = './artifacts/agent/runs/RUN_ID/ATTEMPT_ID'
node scripts/export-run-evidence.mjs --attempt $attempt --output ./run.html
node scripts/export-run-evidence.mjs --attempt $attempt --output ./run.json
```

### 看报告时先查哪一步

- **看执行结果和设备清理。** 用例通过仍可能没有完成清理。是否能继续使用设备，请以会话核验结果为准。
- **对照步骤编号。** HTML 和 VS Code 都从第 1 步开始。子 Flow 和重试会增加实际执行的步骤，步骤编号与 YAML 行号可能不同。对接脚本时按 `stepId` 关联同一次操作。
- **先查首次失败。** 如果最终通过，展开失败过的那次尝试，核对它的源码行、等待时间、画面和日志。重试在同一行执行，仍可按不同 `stepId` 分开查看。截图尺寸不同可能只有两张原图。
- **点“核对设备动作”。** 未收到命令回执时，先确认应用里的操作是否生效。点击“取树回退”可查从 RPC 切到 HDC 的步骤。只有同一次取树的 RPC 失败和 HDC 成功都能对应起来，才计一次回退成功。
- **看最慢步骤。** 条形长度按本轮最长耗时换算。步骤的开始和结束必须属于同一次执行。缺少计时的步骤显示“—”。父步骤可能已经包含子步骤耗时，不要把这一列相加当成整轮耗时。

导出时核对尝试目录、运行标识和所用文件的 SHA-256。校验失败不会留下半份报告。HTML 含 YAML 片段、截图和日志，对外分享前请核对测试数据。完整日志、录像和 JUnit 仍保留在原目录。JSON 字段和示例见[流水线运行摘要](ci.md#运行摘要)。

## 准备签名 HAP

单独使用 `harmonyos-prepare-app` 可以在运行 Flow 前安装并核验单个 HAP。填入设备标识、预期包名和构建流程给出的 SHA-256。正式设备请用它能接受的签名包。

```powershell
$receipt = & $maestroCli --platform harmonyos --device $deviceId harmonyos-prepare-app `
    --hap $hapPath --bundle $bundleId --sha256 $expectedSha256
$installExit = $LASTEXITCODE
$receipt | Set-Content -LiteralPath './hap-preparation.json' -Encoding utf8
$install = $receipt | ConvertFrom-Json
if ($installExit -ne 0 -or $install.status -ne 'installed' -or $install.cleanup -ne 'complete') {
    throw "HAP preparation failed. See hap-preparation.json."
}
```

安装准备持有 Maestro 设备会话并在释放后输出回执。回执包含包名、版本号和 HAP 摘要。设备已有同名包时，需要明确传入 `--replace`。CI 可在同一个专用设备作业中执行这条命令并归档回执，再用同一个设备标识执行 Flow。现有提前安装的用法也可继续使用。

准备命令返回非零时，先查回执中的 `error.code`、`error.message` 和 `cleanup`。例如摘要不符会返回 `HAP_INPUT_INVALID / notStarted`，表示校验阶段尚未申请设备。安装失败但会话已正常关闭时会返回 `HAP_INSTALL_FAILED / complete`。清理凭据缺失时保留 `unknown` 并停止本次作业。准备命令被外部终止或参数无法解析时，可能没有 JSON 回执，CI 也应停止。

### 安装后直接运行

使用 v0.2.4 或更高版本时，先用 `test --help` 确认 CLI 列出了 `--harmonyos-prepare-hap`。这组参数由运行者明确提供，普通 `test`、录制、语法检查和 Flow 文件本身都不会触发安装。v0.2.3 请用上面的独立命令。

以下命令在同一台测试设备上准备计数器并执行文字用例。将 `$hapPath` 设为本机 HAP 绝对路径，`$versionCode` 为包内整数版本号，`$expectedSha256` 是该构建的 64 位十六进制摘要。用例首页和文字见[样例](../examples/frameworks/README.md)。

```powershell
$receipts = Join-Path $PWD ("hap-receipts-" + [guid]::NewGuid())
& $maestroCli --platform harmonyos --device $deviceId test `
    --harmonyos-prepare-hap $hapPath --harmonyos-hap-bundle $bundleId `
    --harmonyos-hap-version-code $versionCode --harmonyos-hap-sha256 $expectedSha256 `
    --harmonyos-hap-receipts $receipts -e "BUNDLE_ID=$bundleId" `
    -- examples/frameworks/flows/counter-text.yaml
if ($LASTEXITCODE -ne 0) { throw "请核对安装回执、执行结果及清理状态" }
```

每个选中入口的 `appId` 须是同一个包名，或是通过 `-e` 明确传入的单个 `${变量名}`。入口自己的 `env` 不能同时定义它。运行前先检查语法、入口和安装文件。已有同名包会停止，需要更新测试包时才加 `--harmonyos-hap-replace`。这不会自动卸载，也不会把已安装的包回滚。

两台设备各跑一遍时，使用 `--device "设备一,设备二"`，在 `test` 后加 `--shard-all 2 --shard-output 新目录`。安装按设备顺序进行。第二台失败时，第一台可能已经安装成功，两台都不开始执行 Flow。只有所有设备准备成功、再次取得测试会话并核对应用与入口后才开始执行。

安装回执目录必须是新的本机绝对路径。`device-1.json`、`device-2.json` 按 `--device` 的顺序对应。每份回执独立核对设备摘要、包名、版本、文件摘要、安装标识、退出码、`status=installed`、`cleanup=complete` 和 `accepted=true`。安装标识来自设备包元数据中的包名、版本、安装和更新时间，用来发现两次会话之间发生的重装。文件摘要针对主机暂存的 HAP，不代表读回了整份设备安装包。缺少时间字段的设备不能用这条组合命令。

安装申请前摘要或包名不符时，回执为 `notStarted`，没有打开安装会话。测试结果仍为阻断，已确认没有待清理会话时允许重新准备。若显示 `unknown`、回执缺失或设备仍在隔离中，先核查设备和上次运行。即使安装成功，仍要看本次 Flow 结果与测试会话释放情况。使用插件时见[准备 HAP 后运行](../packages/vscode/README.md#准备-hap-后运行)。

## 当前支持范围

手机完整 HMOS 场景套件和 HarmonyOS 7 平板的 v0.1.2 完整套件各有独立的 20/20 首次通过记录。平板此前停止的失败批次保留在历史记录中。[v0.1.5 的 API 22 模拟器回归](releases/0.1.5.md)覆盖按钮、弹窗、输入、滚动和收键盘，真机批次单独登记。独立 OpenHarmony 真机仍待验证。详见[平台范围](platform-compatibility.md)、[手机记录](progress/2026-11-05-hdc-cleanup.md)和[平板记录](progress/2026-11-06-tablet-v012.md)。

| 功能或命令 | 当前实现与验证情况 | 使用限制 |
| --- | --- | --- |
| `launchApp`、停止应用 | 已实现；默认启动含停止步骤，已有单台流程实测 | 需包名；主 Ability 可自动发现，也可显式指定。HAP 安装在准备阶段处理。 |
| `tapOn` 的文字、ID、坐标定位 | 已实现；文字/提示定位有单台实测，ID、边界与选择器有主机/集成测试 | 取决于 UITest 提供的布局；真实控件和系统覆盖尚不完整 |
| `inputText`、可见断言 | 中文、单双引号及录制桥接的字面 `${...}` 有实测记录 | 不保证所有输入法和字符组合；未闭合/嵌套表达式不能无损保存时，录制接口会拒绝 |
| `back`、`swipe`、`takeScreenshot` | 已实现，单台实测通过，包含滑动后重新定位 | 返回不保证等于关闭键盘；滑动时长由速度近似换算 |
| 长按、`eraseText`、部分 `pressKey` | API 26 平板实测长按菜单、删除 50 个字符和 Back、Backspace、Enter、Escape、Tab。Tab 由应用回显键码 2049；已在本地视频播放中验证两个音量键并恢复原档位 | 删除通过逐次退格，需正确焦点。Home 和 Power 已在 API 26 平板分别验证桌面切换与熄屏，恢复后核对了原测试页面。[真机用例](../examples/component-collection/primitives/README.md) |
| Flow 参数、条件、子流程 | 复用真实 Maestro 解析和执行层，集成测试通过 | 子流程调用到未支持的设备能力仍会失败 |
| [多设备并行](device-shards.md) | 两台 API 22 模拟器上验证用例拆分、每台全量、收尾和报告 | 限同一主机，不跨主机调度 |
| 单设备批量、逐台汇总 | 单设备批量、逐台工具单设备验证及第二台平板单页验证已有记录 | 已测批次按设备和固定版本分别统计 |
| retry 追踪、固定验证计划 | 独立 v2 trace 关联实际来源、步骤与尝试；已有开发场景验证 | 首次和最终通过分别统计，缺证据不算覆盖；不是正式稳定性结论 |
| 通用 CI 入口 | v2 固定输入、真实静态解析及 JUnit 核对，已有本机真机冒烟 | GitHub Windows 主机构建已通过；通用模拟器流程已验证构建、安装、执行、归档和关停。具体运行范围见 CI 记录。 |
| VS Code 操作录制 | 支持面板点选和设备触摸录制。API 22 模拟器上生成三条 ID 定位，保存并回放通过。 | 根据动作对应的树校验选择器。缺少证据时使用坐标并提示核对，旋转后重新连接。 |
| `startRecording`、`stopRecording` | 实验性，默认关闭。可选主机采帧编码或系统录屏 | 主机端需 FFmpeg，系统端需独占录屏服务。录制后要核验成片 |
| `openLink` | 已接入系统 URI 分发；API 22 模拟器验证自定义 URI 及查询参数 | `browser: true` 仅接受 HTTP(S)，由系统选择处理应用；`autoVerify` 不可用。 |
| `addMedia` | 实验性；API 22 模拟器已验证 PNG 导入、回读 SHA-256 一致和同名拒绝 | 设备需提供 HDC 文件传输与 `mediatool`。允许 PNG、JPEG、GIF、WebP、HEIC、MP4、MOV，最多 32 个文件、合计 128 MiB。文件名使用 ASCII 字母、数字、点、下划线或连字符，并以字母或数字开头。已确认导入的文件会留在图库。 |
| `setOrientation` | 实验性；API 26 手机用标准 YAML 完成竖屏 → 横屏 → 竖屏，截图尺寸随之变化 | 需已运行的 UITest RPC 后端和支持旋转的前台页面。Flow 可在结束前显式恢复原方向。 |
| `clearState`、`launchApp.clearState` | 实验性；API 22 模拟器的普通 Stage 应用已验证清除文件和 Preferences | 仅执行包信息确认用户数据可清除的普通应用。原子化服务会被拒绝。请在测试应用重启后断言预期的初始状态。 |
| `hideKeyboard` | [v0.1.4](releases/0.1.4.md) 起可用，[v0.1.5](releases/0.1.5.md) 已在 API 22 模拟器通过[收键盘用例](../examples/component-collection/flows/05-hide-keyboard.yaml) | 先启动目标应用。已隐藏时直接返回，未知窗口格式会报错。 |
| HAP 安装 | 可单独准备应用，也可从 v0.2.4 起[安装后直接运行](#安装后直接运行) | 不在 YAML 中添加 `installApp`。设备需接受 HAP 的签名和分发类型 |
| `setPermissions`、`launchApp.permissions` | 支持单项 `allow`、`deny`，操作后核对权限状态 | API 26 及以上。应用需调试签名并声明对应的 `user_grant` 权限 |
| `setLocation`、`travel` | 暂不支持系统定位注入。[固定路线样例](../examples/frameworks/README.md#应用内测试路线)只替换测试应用的数据源 | 不会改变本机定位或其他应用的位置 |
| `assertDarkMode`、`assertLightMode` | API 20+，需[只读主题测试包](../examples/theme-probe/README.md)和 `MAESTRO_HARMONYOS_THEME_PROBE=true` | 只检查系统主题，应用资源可能独立于系统设置 |
| `setDarkMode`、`toggleDarkMode` | 暂不支持。可用[主题对照页](../examples/frameworks/README.md#系统主题和应用主题)验证应用自己的读数 | 需要改变系统设置时，请在运行用例前准备环境 |
| `setAirplaneMode`、`toggleAirplaneMode`、`clearKeychain` | 暂不支持 | 不会改写设备网络或用清空应用数据代替清除钥匙串 |
| 位置及代理设置 | 当前不支持 | 可按测试环境能力在独立准备步骤处理。 |
| Studio、MCP、云端运行 | Agent 接入见鸿测；本仓提供 CLI 与 VS Code | 模拟器自动启停由通用 CI 作业管理 |

视频录屏支持 `host-frames` 和 `huawei-system`。主机后端把设备截图编码为无声 MP4，并与运行预览复用采集通道。系统后端独占系统录屏服务，保存导出的原件与阶段记录。录屏启用方式和成片核验分别见[环境配置](setup.md#视频录屏)和[录屏检查与恢复](recording-diagnostics.md)。

诊断选项 `MAESTRO_HARMONYOS_RECORDING_RETAIN_MEDIA=true` 会保留手机媒体，即使正常停止也返回需要恢复的状态并阻止下一会话。应按原会话 ID 使用既有恢复入口，核对凭据和原件；移除环境开关不会解除旧占用。不要把此选项加入预期全部成功的常规批次。

原始结果和未完成项见[10 月 30 日记录](progress/2026-10-30.md)、[补充记录](progress/2026-10-30-followup.md)及[测试计划与验证记录](acceptance.md)。早期结果保留在[10 月 28 日](progress/2026-10-28.md)和[10 月 29 日](progress/2026-10-29.md)记录中。

## 常见问题

| 现象 | 检查和处理 |
| --- | --- |
| HDC 没有列出设备 | 检查 USB 连接、USB 调试和手机授权；先让同一个 HDC 可列出目标，再启动 CLI |
| 多设备时拒绝运行 | CLI 加 `--device`，运行脚本加 `-DeviceId`，逐台脚本用 `-DeviceIds`；不要靠设备枚举顺序猜目标 |
| 启动失败或锁屏报错 | 手工解锁并保持亮屏，核对 bundle、Ability、module 和应用是否已安装；工具不会替你解锁 |
| 找不到 CLI 的 `lib` 或 JAR | 完成 `:maestro-cli:installDist`；插件路径指向分发目录，不是仓库根、`bin` 或某个 JAR |
| `harmonyos-bridge` 不被识别 | 检查是否使用包含当前补丁的 CLI；应用补丁后重新构建，普通上游分发包没有本项目桥接入口 |
| 设备已有会话占用 | 结束控制该设备的录制/CLI 会话后再试；不要同时从多个入口点击同一台手机 |
| 原进程已退出，仍提示需要恢复 | 使用错误中的原会话 ID 按[恢复说明](recording-diagnostics.md#通过已有恢复入口解除占用)核对；不要删除门禁或原件，恢复不重放原动作 |
| 找不到控件、断言不成立 | 检查真实页面、键盘/弹窗和 `hierarchy`；确认文字、提示、ID及正则匹配条件，页面变化后重新定位 |
| `STALE_SNAPSHOT`、页面不稳定或控件有歧义 | 等页面稳定、刷新并重新选择；不能确认动作是否执行时先检查手机，不自动重复点击或输入 |
| `ORIENTATION_CHANGED` | 断开并重连，获取新尺寸后再操作 |
| 通过 `-Env` 输入 emoji 等字符被拒绝 | Windows/JDK 启动器可能无法无损传入该字符；把文字直接写入 UTF-8 YAML，或使用插件的 UTF-8 录制接口 |
| VSCode 找不到 Java/HDC，但终端可用 | 插件不会读取 `config.local.ps1`；在设置里填写原生 `java.exe`、`hdc.exe` 的完整路径 |
| 返回后流程失败 | `back` 是设备返回键；按应用的真实导航行为调整步骤，不能假设所有页面都只关闭键盘 |
| 不支持的命令失败 | 对照上表删改测试或补充适配；不要用忽略错误把未实现步骤记为通过 |

## 自动化调用方读取结果

`run-harmonyos.ps1` 默认生成[智能体协议](agent-protocol.md)的 v1 运行摘要和证据索引。桥接协议增加 v2 恢复接口后，磁盘上的这两类文件仍使用 v1。控制台会输出 `Agent result:`，本次调用目录的 `invocation.json` 同时保存结果路径和原 CLI 退出码。结果登记默认放在 `Artifacts/agent/runs/<runId>/<attemptId>/`；使用 `AgentRoot` 可以指定另一处稳定目录。保持同一登记根，重复提交相同尝试才会被识别并拒绝。

摘要的 `status` 区分通过、失败、环境阻塞、取消和未知；`error.kind/code` 给出错误分类。`failedStepId` 对应 `evidence-index.json` 中的步骤，截图、布局、日志和命令记录都有实际路径或明确的缺失说明。先保留这次结果，再决定是否重试；重试使用新 `AttemptId`，同一任务的 `AttemptNo` 递增。修改 Flow、设备或配置时使用新的 `RunId`。

这里的新 `AttemptId` 指调用方重新提交整次执行；YAML 内部 `retry` 仍属于原 attempt。它的每次尝试和步骤保存在独立 `retry-trace.jsonl` / `retry-summary.json` v2 中，并与原步骤证据关联。读取方式及旧 v1 兼容范围见[Retry 协议](protocol/retry-and-validation.md)。

调用方需要交互控制设备时，可从[完整 Node 客户端示例](../examples/agent-client/README.md)开始。它无需安装 npm 依赖，演示预检、可见断言、截图、证据核对、取消释放及可选 CLI 接管。设备、应用、Ability 和输出目录均须显式传入；预检未知时默认停止，人工确认后才能通过 `--allow-unknown` 显式允许。

桥接默认 v1 的十个方法保持兼容。需要恢复时，第一条 `agent.*` 请求使用 `agent.describe {schemaVersion:2}`，版本固定后不能切换。取消回执只表示请求已收到；会话必须释放并确认 `handoffReady=true` 才能启动另一个入口。若清理未知，按旧会话标识调用 `agent.recover` 并核对独立审计报告；恢复不改写原尝试结论。新版 CLI 和桥接会保留未确认会话的持久记录并阻止接管，不能通过删除记录规避。完整请求顺序、跨进程恢复和适用边界见[协议接入说明](agent-protocol.md#9-接入当前实现)与[恢复约定](agent-protocol.md#51-v2-受控恢复)。

提问题时提供本仓提交、构建方式、主机与设备系统版本、最小 YAML、实际退出码和脱敏日志。不要直接附设备序列号、真实账号、签名文件或私人页面截图。参与开发前阅读[贡献说明](../CONTRIBUTING.md)和[开发设计](development-design.md)。新增内容按 [Apache-2.0](../LICENSE) 开源，上游和第三方声明见 [THIRD_PARTY.md](../THIRD_PARTY.md)。

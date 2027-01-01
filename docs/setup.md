# 开发环境与使用

第一次使用先看[使用指南](user-guide.md)。本文保留环境、命令参数和功能限制的参考信息；内部实现见[开发设计](development-design.md)。

已接入 `HarmonyOSDriver` 和 CLI 会话，使用上游的标准 YAML 解析与执行流程。API 26 手机已通过中文输入、截图、VSCode 8 步录制回放；同 API 平板另有单页验证。11 月 5 日，新增 HDC 诊断和最终清理核验修复后的 HMOS 完整套件固定版本 20/20 轮首次通过，清理全部完成，见[本轮记录](progress/2026-11-05-hdc-cleanup.md#完整套件-20-轮)。旧版 16/20 以及随后 3 轮通过、1 轮未知的批次独立保留。具体覆盖范围见[测试记录](acceptance.md)，不据此声明其他系统版本兼容。

使用发行附件时，可先[核对下载与便携包自检结果](release-verification.md)。

## 环境与源码

- Git、PowerShell 和完整 JDK 17（包含 `java`、`javac`）；本仓运行脚本面向 Windows。
- Node.js 和 npm 用于完整 CLI 的前端资源构建。准备整套工具链时使用 Node.js 22.12 或以上，并确保 `node`、`npm` 在 PATH；单独构建扩展的最低要求为 Node.js 22。
- 与目标设备匹配的 DevEco SDK / HDC，可通过 PATH 或 `MAESTRO_HARMONYOS_HDC` 指定。
- 已授权 USB 调试的鸿蒙设备，目标应用已安装，页面可用于测试。
- 构建完整 CLI 时还会下载上游依赖、构建 MCP viewer 并处理模拟器资源，首次构建需要联网。

在仓库根目录执行：

```powershell
if (Test-Path -LiteralPath ./config.local.ps1) { . ./config.local.ps1 }
# 此检查脚本只从 PATH 或 -HdcPath 查找 HDC。
if ($env:MAESTRO_HARMONYOS_HDC -and (Test-Path -LiteralPath $env:MAESTRO_HARMONYOS_HDC -PathType Leaf)) {
  ./scripts/check-environment.ps1 -HdcPath $env:MAESTRO_HARMONYOS_HDC
} else {
  ./scripts/check-environment.ps1
}
if ($LASTEXITCODE -ne 0) { throw '请先补齐环境。' }
# 首次获取源码；已有适配改动时不要重复运行。
./scripts/prepare-upstream.ps1
./scripts/apply-upstream-patches.ps1
./scripts/test-host.ps1
```

环境检查只定位工具和读取版本。HDC 不在 PATH 时，可给检查脚本传入 `-HdcPath`。仅准备 Windows 构建时，运行 `./scripts/check-environment.ps1 -Scope Build`，核对 `JAVA_HOME` 下的 JDK 17、Node.js 22.12+、npm、PowerShell 7 和 Git Bash，无需 HDC。个人工具路径放在被 Git 忽略的 `config.local.ps1` 中，只设置当前 PowerShell 进程的环境变量。

`prepare-upstream.ps1` 按 `upstream.lock.json` 获取固定提交到 `.upstream/maestro`。该目录不提交到本仓；已有改动时脚本会保留目录并报错。`apply-upstream-patches.ps1` 应用 `patches/maestro/0001-harmonyos-host.patch`，内容包括 HDC、布局解析、驱动、CLI 和测试。完整补丁已存在时不重复应用。

如果原目录已经应用 2.12.0 的补丁，建议另建工作树，保留之前的 CLI 和本地修改。以下命令从已切换到新基线的适配仓根目录执行，目标目录应尚不存在。

```powershell
git worktree add --detach ../maestro-harmonyos-214 HEAD
if ($LASTEXITCODE -ne 0) { throw '创建工作树失败。' }
Set-Location ../maestro-harmonyos-214
./scripts/prepare-upstream.ps1
./scripts/apply-upstream-patches.ps1
```

改动上游源码前先阅读其 `AGENTS.md`。测试范围及完整测试命令见[主机测试说明](../host-tests/README.md)。

## 构建 CLI

```powershell
$env:GRADLE_USER_HOME = Join-Path (Get-Location) '.gradle-user-home'
./.upstream/maestro/gradlew.bat -p ./.upstream/maestro :maestro-cli:installDist --no-daemon --console=plain
if ($LASTEXITCODE -ne 0) { throw 'CLI 构建失败。' }
$maestroCli = Join-Path (Get-Location) '.upstream/maestro/maestro-cli/build/install/maestro/bin/maestro.bat'
& $maestroCli --version
& $maestroCli check-syntax -- examples/component-collection/ci-smoke.yaml
```

当前源码构建的上游版本为 `2.14.0`。先核对版本和检查命令的退出码，再把 VS Code 和 CI 的 CLI 目录指向本次构建的 `install/maestro`。下载模拟器资源受限时可参考[用缓存构建](build-reproducibility.md#用缓存构建)。

## 运行脚本

构建后也可用仓库提供的入口，它会加载 `config.local.ps1`，为每次运行创建独立产物目录：

```powershell
./scripts/run-harmonyos.ps1 `
  -FlowPath ./examples/flows/input-smoke.yaml `
  -BundleId org.example.sample -AbilityName EntryAbility -Module entry `
  -Env @{ START_TEXT='输入演示'; INPUT_HINT='请输入姓名'; INPUT_TEXT='熊猫测试' }
```

`FlowPath` 可指向单个 YAML 或流程目录。多设备时加 `-DeviceId`；`-Artifacts` 指定输出根目录。脚本不会构建或安装应用，保留 CLI 的退出码，退出时恢复当前进程环境。`APP_ID` 由 `BundleId` 设置。默认关闭匿名统计。

脚本直接启动 Java，以保留命令行中的引号。已在 PowerShell 7 和 Windows PowerShell 5.1 中验证。部分 Windows/JDK 17 启动器无法传入当前系统编码以外的字符。遇到编码报错时，如果字符在 `-Env` 的值中，可把文字直接写进 UTF-8 YAML。如果字符在 Flow、CLI 或产物路径中，需改用启动器能表示的目录名和文件名，并更新相应参数。脚本在派发设备命令前完成这项检查。

## 选择设备与应用

```powershell
# HDC 已在 PATH 时使用此值；也可设为本机 hdc.exe 的完整路径。
$env:MAESTRO_HARMONYOS_HDC = 'hdc'
# 若要显式选择启动 Ability，可按目标应用的 module.json5 设置：
# $env:MAESTRO_HARMONYOS_ABILITY = 'EntryAbility'
# 仅在启动需要指定模块时设置：
# $env:MAESTRO_HARMONYOS_MODULE = 'entry'

& $maestroCli --platform harmonyos list-devices
& $maestroCli --platform harmonyos hierarchy
```

只有一台 HDC 设备时自动选择；多台设备时必须指定 `--device '<HDC target>'`，例如放在 `hierarchy` 或 `test` 前。同一设备已有 Maestro 会话时，新会话会报错。设备列表查询不操作页面；`hierarchy` 会读取布局和截图以确认设备可用。

CLI 从 YAML 的 `appId` 读取包名。省略启动 Ability 时，CLI 会在已安装应用的包信息中查找唯一入口模块的主 Ability；设置 `MAESTRO_HARMONYOS_MODULE` 可限定模块。包信息不足或入口不唯一时，请用 `MAESTRO_HARMONYOS_ABILITY` 或运行脚本的 `-AbilityName` 显式指定。默认 `launchApp` 会先停止应用，并保留应用数据和已有权限。使用 v0.1.5 时，请在运行前处理用例需要的首次授权。使用当前 `main` 自行构建 CLI 的开发者可按下方[权限条件](#已实现与限制)在 Flow 中显式授予或撤销单项权限。

运行前解锁手机。长时间测试可在自有测试应用的主窗口调用 `setWindowKeepScreenOn(true)`，退到后台时恢复为 `false`。常亮不代替解锁，也不会阻止手动按电源键锁屏。

## 运行输入示例

[input-smoke.yaml](../examples/flows/input-smoke.yaml) 的流程是：启动 → 检查标题 → 按输入提示定位 → 输入 → 检查输入内容 → 返回 → 再检查标题 → 截图。示例不点击登录或提交按钮。

选择一个有空输入框的测试页面，并替换以下示例值。返回操作应关闭键盘或回到仍显示 `START_TEXT` 的页面；如目标应用的返回行为不同，需要调整流程。

```powershell
& $maestroCli --platform harmonyos test `
  -e 'APP_ID=org.example.sample' `
  -e 'START_TEXT=输入演示' `
  -e 'INPUT_HINT=请输入姓名' `
  -e 'INPUT_TEXT=Maestro测试' `
  --test-output-dir ./artifacts/input-smoke `
  ./examples/flows/input-smoke.yaml
if ($LASTEXITCODE -ne 0) { throw '输入流程未通过，请查看运行报告。' }
```

`tapOn.text` 使用上游选择器，同时匹配控件文字和提示文字。鸿蒙布局中的 `hint` 会转换为 `hintText`，`id` 或 `key` 会转换为 `resource-id`；定位失败时先用 `hierarchy` 检查实际属性。

截图及报告写入 `--test-output-dir` 指定目录内的时间戳/Flow 子目录，通过其中的 `manifest.json` 查看文件位置，不写在 YAML 旁。manifest 的截图条目指向截图集合目录；具体 PNG 位于 `takeScreenshot/`。运行产物位于被 Git 忽略的 `artifacts/` 中，分享前检查截图和日志是否含个人信息。

### 定位 HDC 超时

运行日志中的 `MAESTRO_HDC_CALL` 后面是一条 JSON 阶段记录。同一次调用共享 `callId`，可按 `sequence` 排序；已登记的设备操作还带有 `operationId` 和 `hostCallId`，用于关联会话资源日志。日志记录命令类别、预算、阶段耗时、退出码、输出字节数及失败阶段，不记录命令参数、输出正文或设备标识。

```powershell
Get-ChildItem ./artifacts -Recurse -Filter '*.log' |
  Select-String 'MAESTRO_HDC_CALL'
```

先查看 `FINISH` 记录的 `category`、`failurePhase` 和 `failureKind`。`DUMP_LAYOUT` 表示读取控件树，`FILE_RECEIVE` 表示接收文件；`WAIT_EXIT` 表示等待主进程结束。源码版额外记录 `WAIT_CHILDREN`，表示主进程已退出，还在等待本次输入命令的子进程。`DRAIN_STDOUT` / `DRAIN_STDERR` 表示收取输出。同一调用的 `budgetMs` 是总调用预算，`processBudgetMs` 是进入进程执行时剩余的预算。每次调用最多输出 32 条阶段记录和一条终态，不记录轮询细节；这类记录保留在文件中，不因 `--verbose` 混入命令的 JSON 输出。

阶段日志用于判断时间消耗在哪里，不能作为设备操作完成或清理成功的凭据。即使主进程退出码为 0，输出管道仍可能超时；`TERMINATE` 返回也不证明设备端命令已经结束。设备释放仍按[CI 收尾核验](ci.md#两层设备状态)检查会话清理回执。

[smoke.yaml](../examples/flows/smoke.yaml) 保留了按控件 ID 点击的示例，需要 `APP_ID`、`START_TEXT`、`BUTTON_ID`、`RESULT_TEXT` 四个参数。选择测试页面上的本地操作按钮，确认点击后的页面含 `RESULT_TEXT`。

[scroll-input.yaml](../examples/flows/scroll-input.yaml) 在输入前增加向上滑动，再按提示重新定位输入框。目标页面应可以滚动，且滚动后仍能找到该输入框。

## VSCode 操作录制

插件位于 `packages/vscode`。先构建已应用鸿蒙补丁的 CLI，再在插件目录执行 `npm ci --ignore-scripts` 和 `npm run package`。生成的 VSIX 位于 `dist`，文件名包含插件版本。请在 VS Code 扩展视图选择“从 VSIX 安装”，并配置 JDK、HDC 和 Maestro CLI。

在可信任的本地工作区配置 `harmonyosRecorder.cliDirectory`、`javaPath`、`hdcPath`，从命令面板执行“**HarmonyOS: 打开流程录制**”。扩展不会运行 `config.local.ps1`，已经打开的 VSCode 也不会自动取得后来在终端加载的环境变量；此时在插件设置中填写工具路径。

连接设备并指定应用后，点击“启动应用”。在截图或控件树中选中目标，再执行点击、输入、滑动、返回、断言或截图。点击截图只选择控件，操作按钮才控制手机。只有成功执行的动作才写入 YAML；成功动作之后画面刷新失败时，步骤仍保留，手动刷新即可，不要重复操作。

截图按操作刷新，包含系统栏，坐标按实际像素换算。已识别且不覆盖应用的系统状态栏动态内容不参与页面稳定比较，也不提供录制点选；弹窗、键盘和未知窗口仍参与检查。页面或控件变化后必须刷新；屏幕旋转或尺寸改变后需要断开并重新连接。

“保存 YAML”导出标准 Flow。“回放流程”先关闭录制会话并释放设备锁，再用 CLI 运行面板中的步骤；结果保存在项目 `artifacts/recorder/` 下。插件只记录自身发出的动作，不监听手机手工触摸，也不会自动开启视频录屏。详细配置、回放边界和开发测试入口见[插件说明](../packages/vscode/README.md)，本机通信格式见[录制协议](recorder-protocol.md)。

## 视频录屏

[recording-smoke.yaml](../examples/flows/recording-smoke.yaml) 使用标准 `startRecording` 和 `stopRecording`。先按用途选择录屏后端。

### 主机录屏

将 `MAESTRO_HARMONYOS_RECORDING` 设为 `host-frames`，并将 `MAESTRO_HARMONYOS_FFMPEG` 设为可执行 FFmpeg 的绝对路径。VS Code 用户也可在本机用户设置填写 `harmonyosRecorder.hostRecordingFfmpeg`。

```powershell
$env:MAESTRO_HARMONYOS_RECORDING = 'host-frames'
$env:MAESTRO_HARMONYOS_FFMPEG = 'C:/tools/ffmpeg/bin/ffmpeg.exe'
# 可选，合并连续相同帧
# $env:MAESTRO_HARMONYOS_HOST_RECORDING_DEDUPLICATE_FRAMES = 'true'
```

采集使用设备截图。打开 VS Code 预览时，预览与录像复用同一条采集通道，并优先复用 Flow 已取得的画面。预览至少间隔两秒，后台最多每 500 ms 尝试采一帧，设备操作优先。录制保留帧的实际时间间隔，以 H.264 编码生成无声 MP4。主机端在停止时编码并校验 MP4 结构。[FFmpeg 拼接与时间戳说明](https://ffmpeg.org/ffmpeg-formats.html#concat)

主机录屏默认保留所有已接收的帧。设置 `MAESTRO_HARMONYOS_HOST_RECORDING_DEDUPLICATE_FRAMES=true` 可跳过连续且字节相同的 PNG，减少临时帧写入和送入编码器的帧数。静止画面的停留时长延续到下一张不同画面或录屏结束。设为 `false` 即关闭。此开关仅用于主机录屏，设备采集频率、预览和显式截图沿用各自的设置。运行日志分别记录合并帧数和队列丢帧数。

每段主机录像先取一张首帧。录屏期间执行的 `takeScreenshot` 也会把同一张图交给编码器。连续取树和点击时，若两秒内没有新帧，采样线程会排队等待设备通道，单次最多等 500 毫秒。这个间隔不保证帧率，设备截图也会占用执行时间。只开实时预览时仍优先执行测试动作。

主机录像默认采集最多 180 秒，文件上限为 512 MiB。可用 `MAESTRO_HARMONYOS_RECORDING_MAX_SECONDS` 调整采集时长。到达时长上限后停止采集，结束录屏时把已采帧编码成 MP4，并在日志记录截断。需要系统帧率或音轨时可以使用 Huawei 系统录屏。

### Huawei 系统录屏

```powershell
$env:MAESTRO_HARMONYOS_RECORDING = 'huawei-system'
# 然后用 run-harmonyos.ps1 或 CLI 执行 recording-smoke.yaml。
```

不设置或设为 `off` 时，录屏命令明确报不支持。此后端依赖系统录屏服务、`mediatool` 和媒体状态查询，不是所有 OpenHarmony 设备都有的接口。

录屏期间需独占设备录屏，不要手动开始、停止或切换系统录屏。系统只有启停切换命令，没有可指定的录制会话 ID；适配会拒绝已存在的录屏进程、检查本次 PID，并且不再次停止已生成完整文件的录制，但无法识别同一进程被手工接管的所有情况。

默认最长录制 3 分钟，导出上限 512 MiB。较长场景可显式设置 `$env:MAESTRO_HARMONYOS_RECORDING_MAX_SECONDS = '300'`；只接受 1～600 的整数秒数，未设置时仍为 180 秒。这个配置不会自行开启录屏，也不改变 30 秒停止收尾预算或 runner 的总超时。达到时长上限会停止并报告失败。输出保留系统录屏的分辨率、帧率和音频设置，可能含音轨。驱动校验 MP4 容器和视频轨信息，不在每次执行时完整解码视频。

超过单段上限的完整场景可参考 [HMOS 分段录屏入口](../examples/hmos-code-lab/flows/recorded-suite/README.md)：同一 Flow 按输入、按钮、弹窗顺序执行三组标准启停命令，每段使用唯一名称。该入口配置 `MAESTRO_HARMONYOS_RECORDING_MAX_SECONDS=600`、`-RunTimeoutSeconds 1800`；段间没有应用 UI 动作，但存在停止、导出与重新启动的时间间隔，不保证无缝视频。每段仍须独立核验，达到上限不会自动续录。

2026-11-04，使用 `728859cb` 独立构建的 CLI 完成该入口的一次完整运行，Flow 和清理通过，三段原片的阶段诊断与完整解码均通过。原片未合成、音轨未验证，该次成功不计入 20 轮统计；详见[交付验证记录](progress/2026-11-04-delivery.md)。

单台真机的正常流程已通过录像全帧解码。故意断言失败的短流程能自动停录并导出，但发现过视频尾部 H.264 解码错误，原因尚未确定；因此暂不保证每段录像都可完整解码。将视频作为验证材料前仍需逐段检查，详细复现结果见[进展记录](progress/2026-10-28.md)。

视频写入运行目录中的 `startRecording/`。本地写入及刷新成功后才删除手机上的本次唯一视频；导出失败会保留该视频供恢复。普通失败和取消会尝试收尾，强制结束 Java 进程或设备断连时仍可能需要手动停止系统录屏。

需要检查每帧是否可解码，使用 `scripts/verify-recording.ps1`。需要对照手机原件时，可启用默认关闭的保留媒体选项，并通过原会话的恢复入口核对后解除占用。具体命令、原件位置与恢复条件见[录屏检查与恢复](recording-diagnostics.md)。

## 批量执行与报告

同一设备可以顺序执行多个 Flow。使用已有参数配置后，向 CLI 传入多个 YAML 或流程目录，并选择 JUnit 报告：

```powershell
& $maestroCli --platform harmonyos test ./my-flows `
  --format JUNIT --output ./artifacts/report.xml `
  --test-output-dir ./artifacts/batch-run
```

`my-flows` 中应只放本次要运行的流程，并提供各流程需要的参数。任一流程失败时，CLI 返回非零退出码。要把独立入口分给多台设备，先用 `harmonyos-plan` 看分配结果，再给 `test` 传 `--shard-split` 或 `--shard-all`。详见[多设备回归](device-shards.md)。

需要按设备分别留证时，使用 `scripts/test-device-matrix.ps1`，显式传入 `DeviceIds` 和相同的 Flow、应用参数。它按设备及轮次串行调用现有运行脚本，保存各轮退出码、环境和构建指纹，生成 `matrix.json`、`matrix.md`；默认每台一轮，失败不自动重试。已有单设备 1/1 与前台按钮单 Flow 20/20 的记录，双设备矩阵尚未验证；不能把分别执行的手机、平板单页结果合并为矩阵通过。参数和统计规则见[逐台设备验证](device-matrix.md)。

## 已实现与限制

| 范围 | 当前行为 |
| --- | --- |
| Flow | 复用标准 YAML、环境参数、条件、子流程和断言，不新增鸿蒙专用语法 |
| 页面操作 | 启动/停止应用、文本/ID/坐标定位、点击、长按、输入、返回、滑动、逐字符删除 |
| 等待与截图 | 连续读取布局判断稳定；截图使用 UITest PNG，坐标按设备实际像素处理 |
| 设备会话 | 本机 HDC、单设备、显式平台选择及会话关闭；无设备、多设备未指定目标、设备动作失败都会报错 |
| 操作录制辅助 | VSCode 截图与控件树点选，执行动作后生成标准 YAML，保存并通过 CLI 回放；仅记录插件内操作 |
| 多设备并行 | 同一主机显式指定目标，支持分担用例和每台全量，独立会话、JUnit 和收尾记录 |
| 逐台验证 | 显式设备列表、计划轮次、独立产物及 JSON/Markdown 汇总；已有单设备实测 |
| 视频录屏 | 可选 Huawei 系统录屏后端；显式开启，按本次唯一文件导出和清理 |
| 深链接 | `openLink` 由系统解析 URI。API 22 模拟器已验证自定义 URI 及查询参数。 |
| 实验性 | `addMedia` 需要图库和 `mediatool`。`setOrientation` 需要提供旋转接口的 UITest RPC。`clearState` 和 `launchApp.clearState` 需要普通应用且包信息确认用户数据可清除。详见[命令支持范围](user-guide.md#当前支持范围)。 |
| `hideKeyboard` | 从 [v0.1.4](releases/0.1.4.md) 起随 CLI 发布。先识别键盘窗口，单次返回后核对键盘隐藏且应用保留焦点。[v0.1.5](releases/0.1.5.md) 在 API 22 模拟器回归通过。 |
| 签名 HAP | v0.1.5 需先用 DevEco Studio 或 HDC 安装应用。当前 `main` 构建的 CLI 可在 Flow 外运行 `harmonyos-prepare-app`，指定设备、预期包名和 HAP 的 SHA-256。覆盖同名包需显式传入 `--replace`。[命令及安装回执示例](user-guide.md#准备签名-hap) |
| 应用权限 | v0.1.5 保留应用已有权限。当前 `main` 的 `setPermissions`、`launchApp.permissions` 需要 API 26 及以上、设备提供 `atm`，且调试签名的应用已声明目标 `user_grant` 权限。每次指定一个权限名及 `allow` 或 `deny`。API 26 真机在 `launchApp` 时授予相机权限，进入样例首页后用 `setPermissions` 撤销，前后状态均已读回核对。 |
| 尚未支持 | Flow 内安装 HAP、位置及代理设置 |
| 尚未接入 | Studio、内置 MCP、自动启动设备和云端运行 |

`back` 是设备返回键，不能保证在所有应用中都等同于关闭键盘。UITest 的文本输入、布局可见范围和滑动行为可能因系统版本或控件而不同；滑动时长通过速度近似换算。主机模拟测试不能证明这些行为在手机上可用。

按[测试计划与验证记录](acceptance.md)分别记录插件录制回放、视频录屏和设备兼容结果。早期插件 0.1.0 已在 VSCode 1.140 和 API 26 手机完成 8 步录制、保存及一键回放；此前 `728859cb` 交付版又通过真实 VSCode 的断言、截图两步保存与回放检查，该八步场景在新发行包上的真机复测仍待补；其他设备的面板与触摸回放结果见[按版本和设备登记的录制证据](requirements-evidence.md#vscode-录制保存与回放)。HMOS 完整套件已完成固定版本 20/20 轮首次通过；本批录屏关闭，历史视频尾部解码问题仍待定位。

## RPC 取树

CLI 和 VS Code 默认在所选设备上检查 UITest 的 `@uitest_socket` 监听。存在监听时，Maestro 登记并建立一个本机 HDC 转发，经 `captureLayout` 读取节点。服务未运行、转发不可用或 RPC 读取失败时，继续使用 HDC 取树。自动模式由设备会话负责核对和移除本次建立的转发。可设置 `MAESTRO_HARMONYOS_LAYOUT_RPC_AUTO=false` 跳过自动探测。

自动转发分三段。查服务和查已有端口合用 2 秒，创建转发和核对新规则各有 2 秒。前面的查询超时就停止创建。创建只派发一次，未确认的规则留给[会话恢复](session-maintenance.md)核对。不要仅凭端口号删除转发。

取控件树时，默认模式给 RPC 的时间不超过本次剩余预算的一半，最多 2 秒，以便在需要时改用 HDC。显式要求 RPC 时，单设备最多等 4 秒，多设备并发分片最多等 8 秒。每次读取都受原始剩余时间限制。这个上限只用于布局读取，不延长业务断言的超时，也不重发点击。

本地 x86_64 模拟器有时只提供回环 TCP 服务。使用下方脚本启动已核验的代理时，它会检查原端口空闲、进程号和启动时间，CLI 再核对本轮进程与监听。会话日志显示 `automatic_emulator_forward`。仅限通过 `127.0.0.1:端口` 连接的本地模拟器。不会直接接入启动前就存在的 TCP 服务。多目标准备方法见[在专用模拟器使用 RPC](device-shards.md#在专用模拟器使用-rpc)。

### 检查和准备 RPC

先用新版 CLI 检查指定设备。此命令只查看设备锁和 UITest socket，输出 `UITEST_RPC_LISTENER_PRESENT`、`UITEST_RPC_LISTENER_MISSING` 或 `UITEST_RPC_LISTENER_UNKNOWN`。每个 Flow 的 `maestro.log` 会写入 `HarmonyOS layout backend=...` 和原因，连接或读树回退也会更新记录。

```powershell
node scripts/with-harmonyos-layout-rpc.mjs --cli-dir $cliDir --device $device
```

在专用测试设备上，如已按官方工具安装适配该系统和架构的测试代理，位于 `/data/local/tmp/agent.so`，可传入事先核验的 SHA-256 并执行一轮测试。脚本使用已安装的代理并核对进程身份，没有占用的 UITest 进程时才会启动。CLI 回收本轮转发后，准备脚本停止本轮启动的测试进程并核对 socket 和转发清单。设备已运行 UITest 服务时，可省略 `--agent-sha256`，脚本会复用该服务并交由 CLI 回收本轮转发。

```powershell
node scripts/with-harmonyos-layout-rpc.mjs --cli-dir $cliDir --device $device --agent-sha256 $agentSha256 --require-layout-rpc -- `
  pwsh -NoProfile -File scripts/run-harmonyos.ps1 -CliDir $cliDir -DeviceId $device `
  -BundleId ohos.samples.componentcollection -AbilityName MainAbility -Module entry `
  -FlowPath examples/component-collection/flows/04-scroll.yaml -RunTimeoutSeconds 300
```

比较 HDC 与 RPC 时使用同一台设备和同一份 Flow，分别收集后端日志、HDC 取树次数和步骤耗时。RPC 组加 `--require-layout-rpc`，出现转发不可用或 RPC 取树失败时本轮会失败。直接调用 CLI 时可用 `MAESTRO_HARMONYOS_LAYOUT_RPC_REQUIRED=true` 启用同一检查。常规模式仍支持自动回退到 HDC。

日志中的 `budgetMs` 是本次读取的上限。比如调用方还剩 3 秒，自动模式最多等 1.5 秒，强制模式最多等 3 秒。检查 `MAESTRO_LAYOUT` 可以区分 RPC、HDC 随命令返回布局（`hdc-inline`）和 HDC 文件传输（`hdc-file`）。即使设备建立过转发，也要按本次实际取树方式计数。

HDC 默认可以随命令返回不超过 1 MiB 的布局。大文件或缺少 `base64`、`wc`、`sha256sum` 时继续拉取同一次导出的文件。长度、摘要或收尾标记不符，当前读取会失败，避免把截断数据当作页面。要和原文件传输方式对比，在启动 CLI 前设置 `$env:MAESTRO_HARMONYOS_LAYOUT_INLINE = 'false'`，测完执行 `Remove-Item Env:MAESTRO_HARMONYOS_LAYOUT_INLINE`。这项设置不改变 RPC 优先级。

需要量化准备和收尾开销时，参考[两台设备的分批执行与计时](device-shards.md)。`--parallel-preparation` 只适用于两台独立设备。两台都准备好后只执行一次命令，任何一台的准备失败都阻止派发。v0.2.4 便携包仍按原来的方式依次准备。

只读预检被强制终止后可以重跑。若作业在命令派发或准备代理后中断，脚本会保留主机标记。确认原包装脚本及其启动的命令均已退出后，可运行下方命令归档标记。恢复会重新检查设备会话和 UITest 状态，设备状态不明确时会保留标记。

```powershell
node scripts/with-harmonyos-layout-rpc.mjs --cli-dir $cliDir --device $device --recover-preparation
```

### 显式指定转发

使用包含 RPC 取树及回退逻辑的源码构建。先在专用测试设备上准备支持 `captureLayout` 的 UITest 服务。HarmonyOS 7 平板已验证固定版本 DevEco CLI 配套的 UITest `7.0.0.1`。`setOrientation` 另外要求 RPC 后端提供 `Driver.getDisplayRotation` 和 `Driver.setDisplayRotation`，并让支持旋转的应用页面保持前台。API 26 手机已用 DevEco Testing Hypium 6.1.0.210 配套的代理验证横屏及恢复。服务由测试环境提供并保持在线。[DevEco Testing Hypium](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/hypium-python-guidelines/) · [UITest 旋转接口](https://developer.huawei.com/consumer/en/doc/harmonyos-references/js-apis-uitest/)

确认设备序列号，并选择一个空闲本机端口。下例中的 `$device`、`$port`、`$hdc` 和 `$cli` 分别是设备序列号、端口号、HDC 路径和 Maestro CLI 路径。

```powershell
$local = "tcp:$port"
$endpoint = 'localabstract:uitest_socket'
$rules = @(& $hdc fport ls)
if ($LASTEXITCODE -ne 0 -or $rules -match "(?:^|\s)$local(?:\s|$)") {
    throw "无法确认端口空闲：$local"
}
$created = (& $hdc -t $device fport $local $endpoint | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $created -cne 'Forwardport result:OK') {
    throw "HDC 转发未确认：$created"
}
$previousPort = $env:MAESTRO_HARMONYOS_LAYOUT_RPC_PORT
$previousDevice = $env:MAESTRO_HARMONYOS_LAYOUT_RPC_DEVICE
try {
    $env:MAESTRO_HARMONYOS_LAYOUT_RPC_PORT = [string]$port
    $env:MAESTRO_HARMONYOS_LAYOUT_RPC_DEVICE = $device
    & $cli --platform harmonyos --device $device test .\flow.yaml
    $testExitCode = $LASTEXITCODE
} finally {
    $env:MAESTRO_HARMONYOS_LAYOUT_RPC_PORT = $previousPort
    $env:MAESTRO_HARMONYOS_LAYOUT_RPC_DEVICE = $previousDevice
    $rules = @(& $hdc fport ls)
    if ($LASTEXITCODE -eq 0 -and @($rules | ForEach-Object { $_.Trim() -replace '\s+', ' ' }) -contains "$device $local $endpoint [Forward]") {
        & $hdc -t $device fport rm $local $endpoint
    }
    & $hdc fport ls
}
```

仅清理本次创建的转发。共用服务由其原管理方维护。CLI 日志中的 `UITest RPC layout enabled` 表示会话启用了 RPC，`using HDC layout` 表示取树回退。排查时一并核对实际执行结果与会话释放凭据。更换系统版本后，用实际应用检查选择器与完整 Flow。[设计及实测范围](development-design.md#rpc-取树)

## 资料

- [Maestro 上游](https://github.com/mobile-dev-inc/Maestro)
- [UITest 使用指导](https://github.com/openharmony/docs/blob/master/zh-cn/application-dev/application-test/uitest-guidelines.md)

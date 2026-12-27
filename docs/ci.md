# 通用 CI 流程

同一台 runner 接了多个设备，想缩短回归等待时，可以用 [CLI 分片](device-shards.md)。每次指定新输出目录，保留 `plan.json`、`summary.json`、`junit.xml` 和各设备的原始回执。把执行退出码和 `node scripts/shard-report.mjs --input 路径/summary.json --output 新报告.html --verify-evidence --require-success` 的退出码都纳入作业结果。解析 JUnit 时只导入根目录一份，递归导入会重复统计。需要按改动过滤时先执行 `harmonyos-plan --changed-since`，将无匹配入口记为跳过。

需要安装指定 HAP、验证录屏或按同一环境重复跑稳定性测试时，继续使用下方的单设备流程。

`scripts/ci/run-device-suite.ps1` 是平台无关的单设备入口。它先固定本次源码、构建文件和应用参数，再调用 Maestro CLI，核对执行结果、设备释放和原生 JUnit 场景清单；启用视频策略后，还会完整解码本次索引中的原视频。

本机假执行器验证之外，已在一台真机上运行成功、预期断言失败及超时强制停止，检查后续阻止和 v2 恢复核销，见[补充验证记录](progress/2026-10-30-followup.md)。单设备入口使用预装工具、已构建的 CLI 和已准备的应用。

模拟器作业按以下顺序执行。CI 平台负责触发、提供 runner 和保存产物。选用同一个 Windows 执行账号，提前准备官方 API 22 镜像、独立模拟器实例、HDC、签名 HAP、JDK、Node.js 和固定版本的构建依赖。干净源码构建从新检出开始，可以复用已校验的依赖缓存。

1. 从新目录检出固定版本源码，校验上游提交与补丁，构建 CLI，并记录实际产物哈希。构建过程见[构建复现](build-reproducibility.md)。
2. 启动专用 API 22 模拟器，等待系统启动完成并通过 HDC 确认目标。安装哈希已校验的 HAP。使用包含 `harmonyos-prepare-app` 的 CLI 时，按[签名 HAP 准备示例](user-guide.md#准备签名-hap)运行并归档安装回执。
3. 用本次构建的 CLI 调用 `run-device-suite.ps1` 运行固定的 Flow。
4. 用 `collect-artifacts.mjs` 收集本次 JUnit、截图和作业结果。核对 `state=released` 与 `resolution.releaseConfirmed=true`，再关闭专用模拟器，确认实例、HDC 端口和目标均已退出。作业取消或超时时，按[平台联调检查](#移植到其他-ci-平台)核对持久设备状态。

作业结束后可以导出[离线证据](user-guide.md#离线查看运行证据)。HTML 和 ZIP 供人查看，JSON 可交给流水线展示。

### 运行摘要

把 `$attempt` 指向有 `agent-manifest.json` 的那一次尝试。在主仓根目录或便携包的 `source` 目录执行。流水线中请单独保存设备作业原有退出码，避免后续导出成功覆盖测试失败。

```powershell
$attempt = './artifacts/agent/runs/RUN_ID/ATTEMPT_ID'
node scripts/export-run-evidence.mjs --attempt $attempt --output ./run-summary.json
if ($LASTEXITCODE -ne 0) { throw '无法核验本次运行的证据' }
$run = Get-Content -Raw ./run-summary.json | ConvertFrom-Json
$run | Select-Object status, firstFailedStepId, firstUnconfirmedStepId, slowestStepId
$run.cleanup
$run.totals
```

[字段定义](protocol/run-summary-v1.schema.json)适用于 `kind=maestro.harmonyos.run-summary`、`schemaVersion=1`。每个文件只描述一次尝试。导出成功表示所用证据已通过校验。测试是否通过、设备能否再次使用，还要核对原生退出码、JUnit、清理凭据和会话状态。

| 核对项 | 读法 |
| --- | --- |
| 最终结果和首次失败 | `status` 与 `failedStepId` 保留原执行结果。`firstFailedStepId` 指向首个失败过的步骤，例如一次重试前的断言。`cleanup.state` 单独记录。 |
| 操作是否需要核对 | `firstUnconfirmedStepId` 指向首个回执未知、回执缺失或通道记录不能归属的步骤。操作请求数见 `totals.requested`。`confirmed` 表示命令回执成功，业务结果仍看断言。 |
| 读取控件树 | `fallbackOk` 和 `fallbackFailed` 是 HDC 读取次数中的一部分。RPC 失败后改走 HDC 是同一次查询。`retryTaps` 只记录点击后未检测到变化而触发的显式重试。 |
| 步骤与计时 | `steps[].sequence` 沿用从 0 开始的轨迹序号。HTML 和 VS Code 都从 1 开始显示步骤，例如 `sequence: 4` 对应第 5 步。`line` 是从 1 开始的 YAML 行号。`command` 只输出已核对的命令名。`retry` 由外到内记录各层尝试序号。`elapsedMs` 对应一对步骤事件。缺失数据以 `null` 表示。 |
| 覆盖范围 | `totals.transport` 为能读取通道记录的步骤数。没有可用记录时，对应次数为 `null`。`totals.incomplete` 非零时，次数只覆盖能核对的记录，可能少于实际发生次数。 |

用摘要里的 `stepId` 可在同一尝试的 HTML 末尾加 `#<stepId>` 直接打开对应步骤。JSON 不包含设备号、YAML 参数、原始日志、截图或本机绝对路径。

### 在 Mac 上复核主机产物

在 GitHub Actions 中手动运行 **macOS host tools**。两个作业分别从默认卷的 `/tmp` 和区分大小写的 APFS 卷检出同一提交，使用 Node.js 22.12 和 PowerShell 7。检查涵盖准备记录、Agent 证据、CI 收尾、HTML/ZIP 导出与读回，以及 VS Code 的子 Flow 和源码行匹配。测试会先在目标卷创建 `a` 和 `A`，确认实际的大小写行为。

本地已装 Node.js、PowerShell 7 和 Git 时，也可以在要检查的文件系统上检出源码，执行 `bash scripts/tests/test-macos-host-tools.sh "$PWD"`。这组检查使用已有记录或本地夹具。连接鸿蒙设备、启动模拟器和运行完整 Flow 仍按前面的 Windows 作业验证。需要 JVM 产生的清理凭据时，CI 归档测试会读取 `MAESTRO_TEST_JAVA`、`MAESTRO_TEST_CLI` 和 `MAESTRO_TEST_BASH`；未配置的项目在 TAP 日志中标为跳过。[工作流](../.github/workflows/macos-host-tools.yml)

12 月 9 日的 macOS 15.8.2 实测中，两种卷各通过 324 项主机检查。另用 JDK 17 和固定的 CLI 成品验证了 17 项 Flow 交接。生成 Java 清理凭据时，既有 CLI 会拒绝穿过系统链接的锁目录。在新建夹具前改用同一目录的物理路径，11 项清理凭据测试通过。顺序重启维护另有 2 项要求 Windows 主机工具路径，仍在 Windows 验证。[主机与交接结果](https://github.com/GeorgeGcs/maestro-harmonyos/actions/runs/48220425197) · [默认路径](https://github.com/GeorgeGcs/maestro-harmonyos/actions/runs/48220906125) · [物理路径](https://github.com/GeorgeGcs/maestro-harmonyos/actions/runs/48221249403)

### 移植到其他 CI 平台

复用 Windows runner 的脚本调用和证据校验。每次运行使用新的输出目录，同一个模拟器实例串行使用，设备状态目录留在工作区之外。平台将产物目录归档并解析 JUnit；成功条件同时包含 Flow 通过、证据齐全、会话确认释放和模拟器关闭。若平台强制取消导致脚本来不及收尾，先查持久状态、实例和 HDC 端口，确认本轮资源已释放后再调度下一轮。

### 核心回归与源码 fork

Windows 构建会运行精简主机测试、完整鸿蒙驱动与传输测试，以及编排层的步骤事件、录屏输出和证据生成测试。构建也会执行标准 YAML 集成测试和 CLI 协议、设备会话测试。JUnit 按模块归档，`core-test-results.json` 另行记录驱动和编排的执行数及平台排除项。清理测试使用 Git Bash，核心必测类缺失或异常跳过时停止构建。

主机套件和 Windows 作业都运行上游 `CheckSyntaxCommandTest` 和鸿蒙 `HarmonyOsCheckSyntaxTest`。另用构建出的 CLI 验证 JSON 中子 Flow 的文件归属、错误行号、片段模式和执行前阻断。上游 2.14.0 更改了成功提示，脚本应使用退出码，详见[检查 Flow 语法](user-guide.md#检查-flow-语法)。

Windows 构建的 `flow-examples` 步骤从 Git 索引列出 `examples/` 下受版本控制的 YAML，使用刚构建的 CLI 一次检查。生成的 `flow-syntax.xml` 位于 `windows-evidence` 根目录。每个入口是一条 JUnit 用例，公共子文件的问题会标在所有引用它的入口上。没有发现用例、检查失败或报告无效会停止构建。其他平台可直接调用[同一脚本](flow-check.md#批量检查与报告)。

源码 fork 固定在根目录 [source-fork.lock.json](../source-fork.lock.json)。CI 获取该提交后，用独立 Git 索引将补丁应用于固定上游，比较完整源码树。两者不同就停止构建。在含有这两个提交的源码仓库上可以手工核对。

```powershell
node scripts/verify-source-fork.mjs --repository ./path/to/source-fork --output ./artifacts/source-fork.json
```

[2.14.0 升级验证记录](progress/2026-12-26-maestro-214.md)列出了本次核对的源码树、跨文件诊断、原生截图和双 WebView 点击结果。

本地源码仓需包含锁定的上游和 fork 提交。校验器保留调用方的工作文件和暂存区。升级 fork 时应先完成源码树核验，再共同更新补丁和锁定提交。

2026 年 11 月 19 日，上述完整入口已在 [Windows CI](https://github.com/GeorgeGcs/maestro-harmonyos/actions/runs/44493655610)通过。实现、测试范围和模拟器结果见[本轮记录](progress/2026-11-19-reliability-usability.md)。

### 复核 HAP 准备检查返回后的构建步骤

使用当前源码构建的 CLI，先在 Windows 上的 PowerShell 7 中配置 JDK 17 的 `JAVA_HOME`，再从仓库根目录运行以下命令。三个用例分别提供错误的 HAP 摘要、不同的包名和缺失的 HDC，逐一核对失败回执。最后一条命令在调用脚本返回后执行，用来确认外层构建还能继续。

```powershell
$cli = '.upstream/maestro/maestro-cli/build/install/maestro'
$env:MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED = 'true'
& ./scripts/tests/test-hap-preparation.ps1 -CliDir $cli
if ($LASTEXITCODE -ne 0) { throw "HAP 检查退出码为 $LASTEXITCODE" }
Write-Output '已返回外层构建'
```

预期依次看到 `3 CLI failure receipts verified.` 和 `已返回外层构建`。完整构建还会运行 `build-snapshot`、打包扩展和 CLI。构建会打印实际产物目录，默认目录 `artifacts/ci-host` 已占用时会另建目录。CI 可以给每次作业传入独立的 `-OutputDirectory`。核对该目录下 `host-job.json` 的 `status` 为 `passed`，再按 `SHA256SUMS` 校验 CLI ZIP 和 VSIX。

## 在 GitHub Actions 上运行

[Windows 主机构建](../.github/workflows/windows-build.yml)已在 GitHub 托管 runner 上通过。作业执行 JVM 和插件测试，从固定 Maestro 上游构建 CLI 和 VSIX，并上传日志、JUnit 和校验值。该次作业的 CLI 与 VSIX 下载后已在本机平板通过冒烟，验证了失败 YAML 行、截图与控制台日志的跳转，以及设备释放。[构建记录](https://github.com/GeorgeGcs/maestro-harmonyos/actions/runs/43389838412)

在作业摘要的 **Artifacts** 区按需下载附件。

| 附件 | 内容 |
| --- | --- |
| `windows-evidence` | 构建提交、源码摘要、日志、JUnit 和成功构建的 `SHA256SUMS`。构建失败时也归档已有的诊断文件。 |
| `windows-cli` | Windows CLI ZIP。 |
| `windows-vsix` | VS Code 插件安装文件。 |

解开 GitHub 提供的外层压缩包，再用同一次作业的 `SHA256SUMS` 核对 CLI ZIP 或 VSIX。较早的作业将三项内容合并归档为 `windows-build`。

[真机冒烟工作流](../.github/workflows/windows-device-smoke.yml)由维护者在私有 CI 仓库的 main 分支手动派发。专用 Windows runner 通过 USB 连接设备，使用下文的工具、套件及设备变量。启用仓库变量 `MAESTRO_WINDOWS_DEVICE_CI_ENABLED` 后，工作流复用相同的设备入口并上传作业摘要。首次接入按下文验证成功、预期失败和取消三种状态。当前远端真机运行待验证。

## 在 AtomGit Action 上运行

在仓库的 Action 中查找“Windows 构建与主机回归”和“Windows 专用设备冒烟”。本地可以用 `git grep -l '^name: Windows ' -- '*/workflows/*.yml'` 列出配置文件，按首行的中文名称区分两份 AtomGit 配置。运行前确认仓库已开通 Action，并在 Runner 列表中检查对应的 Windows 标签。两份配置仍需用实际远端作业验证。

**主机构建**在 Windows runner 上以 JDK 17 和 Node 22 执行。触发入口包括手动派发、`main` 和 `feat/ci-*` 的推送，以及目标为 `main` 的 PR。入口从新检出回放固定补丁，跑鸿蒙 JVM 测试，构建并启动 CLI，执行插件测试并打包 VSIX。AtomGit 将本次构建目录归档为 `windows-build`。若托管资源池没有 Windows，可为主机构建分配单独的 Windows runner。

**设备冒烟**由维护者在私有 CI 仓库的 `main` 分支手动派发。使用能够连接 HDC 的专用 Windows runner，标签包含 `self-hosted`、`Windows` 和 `maestro-harmonyos-device`。确认已准备专用设备和套件后，将仓库变量 `MAESTRO_WINDOWS_DEVICE_CI_ENABLED` 设为 `true`。Runner 进程应使用同一 Windows 账户，并为每次构建提供干净的 checkout。安装 JDK 17、Node 22.12+、PowerShell 7 和 HDC，在 runner 账户环境中设置以下变量。

| 变量 | 内容 |
| --- | --- |
| `JAVA_HOME` | JDK 17 根目录 |
| `MAESTRO_HARMONYOS_HDC` | HDC 可执行文件绝对路径 |
| `MAESTRO_CI_DEVICE_ID` | 专用设备序列号 |
| `MAESTRO_CI_SUITE_TEMPLATE` | 已准备的 v2 套件模板，参照下文配置。路径相对模板解析，作业会为本次构建填写 `buildManifest` |
| `MAESTRO_CI_DEVICE_STATE` | checkout 外的持久设备状态目录 |
| `MAESTRO_CI_RAW_ROOT` | checkout 外的原始产物目录，与设备状态目录分开 |

设备作业先构建当前提交，再调用 `run-device-suite.ps1`。平台上传的 `device-job.json` 提供提交、退出码、执行结果、设备释放、质量状态和可用的 JUnit 计数。原生报告、截图、日志和控制记录留在 runner；按摘要里的 `localRunKey` 在 `MAESTRO_CI_RAW_ROOT` 查找。需要完整归档时，在 runner 上对具体 `ci-UUID` 调用本文的收集入口，按测试数据的访问范围共享。

首次联调分别派发成功 Flow、预期失败的断言 Flow，以及一次已开始执行后的平台取消。逐次核对作业链接和可下载摘要。硬取消可能使平台跳过摘要上传；此时检查 runner 外部状态目录，使用下一次作业及恢复核验确认设备是否可以接管。已有本机记录可用于对照预期行为。

## Gitee 和 Jenkins 验证记录

Jenkins 轮询 Gitee 的 `main`，在本机 Windows 节点执行同一流程。第 6 次作业从干净检出构建 CLI，并验证设备运行时使用了这次构建的四个核心 JAR。API 22 模拟器启动用时 30.5 秒，冒烟 Flow 用时 17.1 秒；归档了 JUnit 和截图，JUnit 1 项通过、0 项失败，会话、模拟器和 HDC 端口均已释放。

12 月 3 日，独立 Jenkins 2.580.2 作业 `tablet-readonly-release #1` 在 API 26 平板上运行 v0.1.5 发行 CLI。单条前台断言与截图用例通过，原生 JUnit 1/1，耗时 5.485 秒。作业核对释放凭据并上传 JUnit、Flow、PNG 和清理记录后，平台在等待阶段取消作业。Jenkins 最终状态为 `ABORTED`，归档接口读回上述四件及平台收尾记录，共五件，逐项摘要一致。控制器随后正常退出。运行中取消与预约保留另用模拟预约作业覆盖。

## 准备

- 按[使用说明](user-guide.md)构建 CLI，配置 JDK 17、HDC，以及已安装并授权的测试应用。
- 安装 Node.js 22.12 或更新的受支持版本，用于只读校验报告。
- 使用 PowerShell 7；Windows PowerShell 5.1 也提供行为测试，但目录层级应保持较短。
- 同一设备的自动化进程使用同一 Windows 账户，以及同一个设备状态目录。该目录必须在 checkout 和可清理产物目录之外。
- 保留 CLI 默认的持久会话目录 `~/.maestro/harmonyos-sessions`。`-RecoveryRoot` 是核验时信任的现有目录，不会改变 Java 的会话目录。

应用应在运行前解锁、授权并准备到可重复测试的状态。运行脚本不会自动判断所有前置条件，也不会自动重放结果未知的点击或输入。

## 声明一个应用的测试套件

新运行使用 v2 清单。参考[现有 smoke Flow 的清单模板](../examples/ci/suite.example.json)，按应用实际配置修改。所有文件路径都相对清单所在目录解析，也可以使用绝对路径。清单移到其他目录时，路径也要调整。

例如，自己的测试目录为 `D:\tests\flows`，包含 `login.yaml` 和 `common/prepare.yaml`：

```json
{
  "schemaVersion": 2,
  "suiteId": "example-regression",
  "flowPath": "flows",
  "sourceRoot": "flows",
  "expectedFlows": [
    { "path": "flows/login.yaml", "name": "login" }
  ],
  "bundleId": "org.example.app",
  "abilityName": "EntryAbility",
  "moduleName": "entry",
  "environmentNames": ["TEST_ACCOUNT"],
  "buildManifest": {
    "path": "build-observed.json",
    "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
  }
}
```

将该清单保存为 `D:\tests\suite.json`。示例中的全零哈希是占位符，下一步用实际构建记录的哈希替换。

| 字段 | 规则 |
| --- | --- |
| `flowPath` | 单个 YAML 或顶层 Flow 所在目录 |
| `sourceRoot` | 包含主 Flow、公共子 Flow 和静态 JS 依赖的源码根目录；产物目录应放在其外 |
| `expectedFlows` | 每个顶层 Flow 的 `path` 和 `name`，均不可重复；目录模式必须列全直属 YAML 文件 |
| `buildManifest` | 构建记录的路径和实际 SHA-256；必须对应本次入口所在 checkout 及实际安装的 JAR |
| `bundleId`、`abilityName` | 本次调用固定的应用与 Ability |
| `moduleName` | 可省略；省略时沿用 `MAESTRO_HARMONYOS_MODULE`，未设置则为空 |
| `environmentNames` | 可省略；列出的变量必须已在当前进程设置，`APP_ID` 由 `bundleId` 提供 |
| `applicationFile` | 可选的本地 HAP `{ "path": "app.hap", "sha256": "实际 SHA-256" }` |
| `videoPolicy` | 可选的视频质量要求；省略时不启动解码器，配置方式见下文 |

`expectedFlows.name` 必须与 YAML 的 `name` 一致；未写 `name` 时使用不带扩展名的文件名。顶层 Flow（包括单文件入口）必须符合实际 Maestro 选择规则：使用小写 `.yaml` 或 `.yml` 扩展名，文件主名不能是 `config`，内容也不能被识别为工作区配置。公共 `runFlow` 可放在 `common/` 等子目录中，不列为顶层场景；`common/config.yaml` 可以作为 `runFlow` 依赖解析。

启动前会用实际安装的 Maestro `YamlCommandReader` 和文件访问范围解析 Flow，检查静态 YAML/JS 依赖。根目录之外的依赖、不符合 `.yaml`/`.yml`/`.js` 扩展名的依赖、无法静态解析的参数化文件路径及名称不符，都会在派发前失败。此检查只解析，不执行 JavaScript 或 HDC；它不是运行时 JS 沙箱，不能证明脚本中的任意文件访问或网络请求也已固定。

使用带有[离线检查器](flow-check.md)的 v0.2.0 或更新版 CLI 时，CI 还会登记 `assertScreenshot` 基准和 `addMedia` 静态媒体，核对路径及 SHA-256。单份资源上限为 4 MiB，合计 32 MiB。图片与媒体应放在 `sourceRoot` 内，使用静态相对路径。若基准将在运行时由 `takeScreenshot` 生成，冻结后不能再添加同名的源图片，否则会改变 Maestro 查找基准的顺序。动态资源路径无法按这份清单固定，需先改成确定路径。旧版 CLI 沿用原有检查范围。

CI 会保存 `ci-inputs.json`，记录源码集合及哈希、场景路径和名称、应用参数与环境变量值的哈希、构建来源和实际四个核心 JAR，以及可选 HAP。它还固定 Java、Node、PowerShell、辅助脚本和安装目录中的 JAR 集合，并核对实际 runner 使用的 Java。冻结后输入发生变化会使检查失败。没有本地 HAP 仍可运行；提供 HAP 也只固定该文件，不证明手机上安装的应用与它对应，`installedApplicationCorrespondence` 保持 `unverified`。

清单只列环境变量名称，但原生运行输入、日志和截图可能包含实际值，归档时应限制访问。

需要视频作为通过条件时，在同一清单中增加：

```json
"videoPolicy": {
  "requiredFlows": ["flows/login.yaml"],
  "ffmpeg": { "path": "C:/tools/ffmpeg/bin/ffmpeg.exe", "sha256": "替换为实际 SHA-256" },
  "timeoutSeconds": 60,
  "maxVideos": 4,
  "budgetSeconds": 330
}
```

`requiredFlows` 必须是 `expectedFlows` 中明确的顶层源码路径子集，不能填公共子 Flow。每个指定 Flow 至少要有一份可归属的视频。步骤录像按原生 retry trace 的 `stepId` 关联。整条 Flow 的录像允许 `stepId: null`，仅接受与该 Flow 已核验的 `retry-trace.jsonl` 同目录的 `screen-recording.mp4`。同一录像也被失败步骤引用时，归属和摘要必须一致，只解码一次。

启用策略后，本次执行其余已索引视频也要解码。总数超过 `maxVideos`、缺少必需视频或归属不明确都会使质量检查失败。省略整个 `videoPolicy` 保留现有无视频行为。

FFmpeg 由使用者提供，入口不下载。派发前固定其字节及视频检查脚本，收尾再次检查。`timeoutSeconds` 为每片解码上限（1–3600 秒），`maxVideos` 为 1–100 且不得少于必需 Flow 数；总预算不得超过 86400 秒，也不能小于 `maxVideos × (timeoutSeconds + 20) + 10`。额外时间用于版本探测、启动和有界退出；不保证阻塞的文件系统操作可立即被中止。

解码复用 `verify-recording.ps1`，每片使用独立新目录和报告指针，核对原视频前后哈希、解码器哈希、退出码、帧数、结束标记及错误输出。报告和日志留在本次 CI 目录的 `video-verification/`，由既有归档入口一并收集。坏片、超时或报告缺失使 `quality.status=failed` 和 CI 非零；原生执行状态与已经确认的 released 保持不变。此检查只验证原片完整解码，不证明画面内容、音轨、流畅度或历史尾部问题已修复。

视频报告的 `process.descendantExitConfirmed` 只在取得并核对直接解码进程终态时为 true；外层超时或报告缺失时为 null。强制终止父进程可能使子解码进程的退出无法确认，不能从 Node 或 PowerShell 已退出推断整棵进程树结束。此时质量失败，已经确认的设备释放仍保留；它与 Java/HDC 的设备隔离判断分别记录。完整取消链仍需在实际 CI 平台配置后验证，不按进程名扫描或结束其他 FFmpeg。

## 记录本次构建

先完成 CLI 构建，再从实际使用的仓库根目录执行：

```powershell
node scripts/ci/snapshot-build.mjs D:\tests\build-observed.json
```

命令要求输出文件尚不存在，返回它的 `path` 和 `sha256`。将这两个值填入清单的 `buildManifest`。可选的第二个参数是实际项目根目录：

```powershell
node scripts/ci/snapshot-build.mjs D:\tests\build-observed-next.json D:\work\maestro-harmonyos
```

这是一份已安装文件的观察记录：它读取 Git 身份、上游提交、补丁和四个实际 JAR，不执行构建。`cleanBuildProven=false`、`sourceToBinaryCorrespondence=unverified`；不能用它证明干净构建、源码与二进制对应或签名来源。源码状态、补丁或 JAR 改变后，应生成新的记录。

对不含 `.git` 的隔离源码目录，使用生成该目录时保留的构建 manifest，并填入实际路径和哈希；不要借用父目录的 Git 身份。入口会核对 manifest 声明的源码目录、构建完成状态及实际 JAR。请将自己的清单和观察记录放在 checkout 外或已忽略的目录，避免写入观察记录时改变被观察的 Git 状态。

## 运行和旧清单迁移

在新的 PowerShell 进程中执行，例如：

```powershell
pwsh -NoProfile -File scripts/ci/run-device-suite.ps1 `
  -SuiteManifest D:\tests\suite.json `
  -DeviceId 'YOUR_DEVICE_ID' `
  -ArtifactsRoot D:\tests\artifacts `
  -DeviceStateDirectory D:\maestro-device-state `
  -RunTimeoutSeconds 600
```

旧 v1 套件清单不会再启动新的 Run。迁移时保留原来的应用和环境变量配置，改为 `schemaVersion: 2`，补齐 `sourceRoot`、完整的 `expectedFlows` 以及 `buildManifest`。例如原来的 `flowPath: "flows"`，现在还需列出 `flows/login.yaml` 的真实名称；`common/prepare.yaml` 作为依赖保留在源码根内。

这个版本变化针对套件输入。已有 v1 设备占用记录和下面的 `-ReconcileOnly` 仍可读取，不需要重写旧结果或清空状态目录。

占用记录保存启动该作业的 PowerShell 进程身份。建议始终使用 `pwsh -File` 启动独立进程；在长期存活的交互 PowerShell 中直接 `&` 调用后，该主机进程仍存活，会阻止旧作业的自动核销。

## 从设备清单选择

照常使用 `-DeviceId` 即可指定设备。需要按设备条件选取时，在运行主机本地维护设备清单，并将清单路径通过 `-DeviceInventory` 传入。清单顺序决定优先级，可以用 `-DeviceKind`、`-DeviceSystem`、`-MinDeviceApi` 和 `-MaxDeviceApi` 筛选。

```json
{
  "schemaVersion": 1,
  "devices": [
    {"id": "REPLACE_WITH_LOCAL_TARGET", "kind": "phone", "system": "harmonyos", "api": 26}
  ]
}
```

`kind` 可用 `phone`、`tablet`、`emulator`，`system` 可用 `harmonyos`、`openharmony`。选取时核对 HDC 连接、设备系统和 API、Maestro 会话锁及 CI 持久状态。设备上相关属性无法识别时，仍可显式指定已核对的设备。`-DeviceWaitSeconds` 最多为 120 秒。设为 0 时查询一轮，遇到预约竞争可再查询一次其他候选。正数预算下，发现、属性核对及改选使用剩余时间，取得独占预约后才派发。

CI 和鸿测 Worker 在同一主机账号下运行时，指向同一个已创建的 `DeviceStateDirectory`。鸿测在本机配置中设置 `device_state_directory`，显式选设备也会读取这个目录。使用自动选取时，另配置 `device_pool` 并在任务能力查询传入 `target_id=pool`。设备选择后按该设备的指纹审批；CLI 在获得会话锁后再次核对有效占用。恢复仍按下文的两层状态处理。

使用 `scripts/ci/run-device-job.ps1` 时，可以通过 `MAESTRO_CI_DEVICE_INVENTORY` 和对应的 `MAESTRO_CI_DEVICE_KIND`、`MAESTRO_CI_DEVICE_SYSTEM`、`MAESTRO_CI_MIN_DEVICE_API`、`MAESTRO_CI_MAX_DEVICE_API`、`MAESTRO_CI_DEVICE_WAIT_SECONDS` 设定同样的条件。

## 停止单设备任务

本分支的 `run-device-suite.ps1` 在启动时打印 `CI launch ID`。通过 `run-device-job.ps1` 调用时，这一行写入本机该作业的 `device-suite.log`。从另一个终端请求停止时，请使用这次作业的 ID 和实际选中的设备。保留执行器，等待它写完结果。

```powershell
node scripts/ci/request-device-stop.mjs --state-directory $stateDirectory --device $deviceId --launch-id $launchId
```

命令核对预约、执行进程记录和当前尝试。CLI 已开始执行时才接受请求。脚本只向当前尝试写入停止标记，返回 `requested`。重复请求会带 `alreadyRequested`。任务已结束、ID 不一致、清理待核查、不可识别的旧版 CLI 或多设备分片都不能通过此入口停止。

执行器在命令边界检查请求。正在执行的命令可能还需要时间。停止生效后，作业返回非零，`device-job.json` 中 `execution` 为 `cancelled`。取消与自然结束同时发生时，按最终结果记录。只有 `deviceRelease=released` 才可以从 CI 重新预约。读取到 `result.json` 或 `.released` 文件不能单独证明作业结束。没有终态的作业按下节的处理方法继续核查。

## 时间上限和硬终止

通用入口要求 `-RunTimeoutSeconds`。可选参数：

| 参数 | 默认 | 含义 |
| --- | --- | --- |
| `DeviceWaitSeconds` | 0 | 自动选取设备时的等待预算，最多 120 秒；未取得预约前也会占用作业预算 |
| `TerminationWaitSeconds` | 5 | 终止本次 Java 后确认退出的等待上限 |
| `OutputDrainSeconds` | 5 | Java 退出后等待输出管道结束的上限 |
| `VerificationTimeoutSeconds` | 30 | 每次元数据校验的上限；启用视频时，质量步骤另加冻结的 videoPolicy 总预算 |
| `JobTimeoutSeconds` | 0 | 可选的平台作业预算；0 表示尚未提供平台预算 |

配置平台预算时，入口要求：

```text
JobTimeoutSeconds > DeviceWaitSeconds
                  + RunTimeoutSeconds
                  + TerminationWaitSeconds
                  + OutputDrainSeconds
                  + 4 × VerificationTimeoutSeconds
                  + videoPolicy.budgetSeconds（未启用为 0）
                  + 60
```

`DeviceWaitSeconds` 为 0、校验、终止和输出等待取默认值时，600 秒执行预算要求作业预算大于 790 秒；使用上面 330 秒的视频策略时须大于 1120 秒。启用设备等待（例如 120 秒）后按同一公式叠加，两项门槛分别为 910 秒和 1240 秒。视频预算不足会在派发前拒绝。额外 60 秒用于启动和归档余量；真实平台还需按构建与上传耗时增加预算。该参数不会改变平台自身的硬超时。

`run-device-job.ps1` 也用这个预算限制其启动的套件进程。到期仍未返回时，结束该进程树并报告设备释放未确认，保留持久占用记录供后续核对。套件 stdout 和 stderr 分别写入 runner 私有运行目录；设备池返回无效响应时，该目录也保存本次设备池的 stdout。

想主动结束单设备作业，请提前按[停止单设备任务](#停止单设备任务)操作，留出当前命令结束和设备收尾的时间。普通 CLI 进程没有这个作业的停止标记。runner 达到执行超时后，只终止自己启动且 PID、启动时间、可执行文件均匹配的 Java 进程，不按进程名结束其他 Java/HDC，不发送额外的设备录屏停止命令。

终止 Java 不证明手机端命令结束。失去可信终态或清理结果时保留 `unknown`，不写成 `cancelled`。bridge 的 `agent.cancel` 支持单步动作的协作取消；它不能控制另一个普通 YAML CLI 进程。

平台直接结束作业可能跳过 PowerShell `finally`、Java shutdown hook 和报告上传。启动前保存的 CI 占用记录仍然有效，下一次调用会拒绝接管。启动成功但进程身份尚未来得及保存的间隙同样按未知处理，不根据超时或 PID 缺失自动解除。

## 两层设备状态

外层是本入口在 `DeviceStateDirectory` 保存的 `maestro.harmonyos.ci-device` v1 记录和作业锁；内层是现有 CLI 会话门禁及资源日志。两层目录都需要持久保存。

正常完成时，本入口核对：

1. runner 的实际退出、完整输出、运行标识及结果路径；
2. agent v1 终态、清理状态和输入/证据哈希；同时沿 `agent-manifest.files` 核对证据索引、原生 manifest、JUnit 等报告的实际字节，缺少必需引用也拒绝通过；
3. 当前内层会话的 clean 记录和归属、路径、哈希一致的清理凭据。

断言失败但清理已确认，可以释放设备并返回非零。证据明确声明 missing/capture_failed 时，作业返回非零；若终态和清理凭据均可信，仍可释放设备。无法核对释放所需的报告、哈希或清理状态时，保留占用；不得清空目录或更换账户绕过。

释放核验通过后，才进行固定输入和 JUnit 的独立质量检查。质量检查失败会使 CI 返回非零，但不会撤销已经确认的 `released`，也不会改写原生执行状态或退出码。平台硬停发生在释放尚未确认时，则继续保留 `needs_inspection`；此规则不依赖 `finally` 能否执行。

需要恢复时，按[协议说明](agent-protocol.md#51-v2-受控恢复)使用 v2 `agent.recover`，保存它返回的 `recoveryReport` 完整协议文档。恢复不会重放原动作。取得可信报告后，可在独立进程中核销外层占用：

```powershell
pwsh -NoProfile -File scripts/ci/run-device-suite.ps1 `
  -DeviceId 'YOUR_DEVICE_ID' `
  -DeviceStateDirectory D:\maestro-device-state `
  -ReconcileOnly `
  -RecoveryReportPath D:\tests\recovery-response.json
```

此命令只读核对报告及内层记录，不主动调用 HDC，不修改内层门禁。它要求旧 PowerShell/Java 进程已结束，恢复响应属于当前设备会话，审计文件位于同一个可信恢复根目录且哈希正确；成功只解除外层占用，不修改原执行结果，也不立即启动下一次测试。

如果普通恢复无法确认旧有限命令的结束，可以按[设备维护流程](session-maintenance.md)完成有证据的依次重启。`RecoveryReportPath` 也接受该流程 `complete` 返回的完整 `harmonyos.reboot-recovery` JSON。此分支单独核对版本 2 占用记录、版本 3 回执及维护链，不把维护回执降级成普通 v2 恢复。核销结果记录 `recoveryKind=ordered_restart_maintenance`，原执行仍保留失败或未知。只完成 `prepare`、`resume` 或只有一份声称成功的 JSON 均不够。普通完成路径也不会用维护释放来证明原测试已经通过。

维护核销仍保留原进程身份检查：身份丢失时不会仅凭重启回执跳过。请保留完整维护响应文件；核销结果会记录该路径及哈希，供后续归档使用，不将核销成功当成证据已经收齐。

唯一未确认操作为已登记布局文件清理时，也可按[不重启恢复说明](cleanup-fence-recovery.md)使用 `harmonyos-cleanup-recovery`。保存完整 JSON 后，仍使用上面的 `-ReconcileOnly -RecoveryReportPath`。核验器检查版本 3 占用记录、版本 4 隔离回执和完整事务链，核销结果为 `recoveryKind=cleanup_fence`。原失败、未知结果和未完成命令不变；目录被登记保留，不能手动删除。此回执不能用于证明原测试执行成功。

若进程身份缺失、原进程仍存活、恢复记录损坏或恢复返回 unknown，核销失败，原占用保留。没有“强制清除”开关。录屏的第二版清理凭据还会核对不可变资源快照及保留原件，确认结束、归属和清理；缺少这些证据时仍可能持续返回 unknown，不能只确认一个提示就继续测试。

验证计划通过同一个预约模块使用 `kind: validation` 的占用记录。该记录绑定整个 matrix 调用的 `unitInvocationId` 和 `controlIndexPath`；每个已派发 attempt 都有单独 runner 控制记录。核销时检查索引身份及所有已派发进程，不能仅凭最后一轮的退出解除整次占用。只有 planned 且没有控制文件的项可以作为未派发处理；launching 项缺少进程身份仍会阻止核销。

## 结果与归档

CI 入口返回 0 要同时满足：CLI 和 runner 正常退出 0、执行结果为 passed、证据可读且哈希相符、没有 missing/capture_failed 项、清理已确认，以及 `quality.status=passed`。其他情况返回非零。

三个结果分别记录：

| 结果 | 含义 |
| --- | --- |
| `execution` | 原生测试是否通过，保留原始失败 |
| `state: released` | 本次设备资源的释放已确认，可以结束该占用 |
| `quality.status` | 固定输入、构建引用、原生 JUnit 场景记录及已启用的视频要求是否满足 |

`execution: unknown` 仍保留非零退出，验证计划继续停止该设备的后续轮次和单元；若进程正常结束、输出收集完整、该次结果的 `cleanup=complete` 且错误为空，再经严格的 clean gate、清理回执与证据摘要核验，可以单独确认 `state: released`。资源释放不把未知执行改为通过；清理未知、进程终态未确认或凭据不完整时仍保留占用。

例如预期场景全部出现，JUnit 如实记录断言失败，质量检查可以 passed，但 execution 仍是 failed，CI 返回非零。反过来，原生 passed 也不能覆盖缺失场景或构建文件变化。

JUnit 检查按源文件路径和名称核对每个顶层场景，拒绝空报告、缺项、重复、额外场景和计数矛盾。相对的 `testcase.file` 按本次 runner 的项目根目录解析，原生 `SUCCESS`/`ERROR` 必须与 `<failure>` 和总失败数一致。读取器禁用 DTD 和外部实体，限制文件大小、深度和条目数，并复核原件哈希。

产物位置可从 `DeviceStateDirectory/<设备哈希>.json` 获取：

- `artifactDirectory`：本次 `runner.log`、校验输入、`ci-result.json` 和质量报告 `ci-quality.json`；
- `inputs.path` / `inputs.sha256`：本次冻结的 `ci-inputs.json` 及其哈希；
- `controlRecordPath`：独立 runner 控制记录，包含 stdout/stderr 路径、原始 `processExitCode` 和 `wrapperExitCode`；
- `agentRoot/runs/<runId>/<attemptId>/`：本次原生 JUnit、执行结果、manifest 和证据；
- `resolution.reportPath`：核对过的内层清理或恢复凭据。

不要仅打包外层产物目录，也不要扫描“最新目录”猜运行。用独立收集入口传入本次 CI 入口输出的 `ci-<launchId>` 目录，输出目录必须不存在：

```powershell
node scripts/ci/collect-artifacts.mjs `
  --ci-directory D:\ci\outputs\ci-<launchId> `
  --output-directory D:\ci\archives\<unique-name>
```

平台应在独立的 always-run 步骤调用它，再上传生成的目录；不依赖执行步骤的 `finally`。原执行退出码、收集退出码和上传结果分别保存，任何一步失败都不能被后一步的 0 覆盖。

若执行进程被强制结束，尚无 `ci-result.json`，需额外明确指定持久状态文件和预期 launch ID：

```powershell
node scripts/ci/collect-artifacts.mjs `
  --ci-directory D:\ci\outputs\ci-<launchId> `
  --state-record D:\ci\device-state\<device-hash>.json `
  --expected-launch-id <launchId> `
  --output-directory D:\ci\archives\<unique-name>
```

状态必须仍属于该次 launch，且目录、runId、attemptId、设备和控制记录相符；不能拿下一次运行的状态替代。已有 `ci-result.json` 时不接受另一份状态记录覆盖它。只有 `ci-preflight.json` 的预检阻塞也可按第一条命令收集，不会因此登记设备运行。

原 `ci-result.json` 已存在、之后通过 `-ReconcileOnly` 核销占用时，可单独补充恢复后的状态文件：

```powershell
node scripts/ci/collect-artifacts.mjs `
  --ci-directory D:\ci\outputs\ci-<launchId> `
  --recovery-state-record D:\ci\device-state\<device-hash>.json `
  --expected-launch-id <launchId> `
  --output-directory D:\ci\archives\<unique-name>
```

该参数不能与 `--state-record` 同用，且必须有原 CI 结果。除 `state`、`updatedAt`、`resolution` 外，补充记录的全部字段必须与原记录一致，原执行结果、退出码、输入和运行身份均不能改变。两份记录分别保存在归档中；核销只证明当时核实了资源释放，不会把原执行改成 passed。状态文件已被下一作业覆盖时，应使用此前保存的、属于该次 launch 的恢复状态副本。

维护版本 3 的归档由回执及已核对哈希的完整响应开始，只跟随该 owner/maintenance 目录内的明确引用。收集检查点、阶段链、重启观察、原日志及回执快照、调用前后日志和清理批次，不读取当前 gate、当前日志或历史工具文件，不扫描其他维护目录。缺失响应路径、引用文件或哈希不符时保留已取得材料并返回 incomplete；一个损坏文件不阻止其他可读取材料收集。元数据文件上限为 4 MiB，整组文件仍受下述归档预算限制。`maintenance_receipt_and_chain` 表示引用的维护材料收齐，不是重新执行恢复或独立批准设备接管。

清理隔离版本 4 按已绑定的检查点、回执和完整响应逐文件收集事务链，材料齐全时标记为 `cleanup_fence_receipt_and_chain`。一份文件缺失、哈希不符或格式错误时，保留已取得的原始字节和其他可读取材料，标记 `cleanup_fence_incomplete`；不沿损坏文件继续读取新引用。后续普通会话继承的凭据分别收集到 `recovery/retained/<owner>/`，全部齐全才标记 `retainedFenceEvidence=receipt_and_chain`，否则为 `incomplete`。一个 owner 损坏不会中断其他 owner 和当前普通回执的收集。

收集使用同一组文件数、大小、总量和耗时预算，不先用另一套预算预读完整恢复链；不扫描未引用文件、其他会话或历史工具。换成新 owner 后仍能归档旧证据。归档不触碰设备目录，也不重新批准交接：严格的释放核验仍要求完整且一致的证据，部分归档不能用于核销设备占用。

收集范围是选定 CI 目录、精确的 `agentRoot/runs/<runId>/<attemptId>/` 子树（含源码快照和未封存的 partial 文件）、对应控制记录，以及 `resolution` 明确绑定的回执、录屏资源快照（v1 或 v2）和已登记原件。索引、manifest、源码内容地址和回执引用的哈希另行核对。不会扫描其他 attempt、按当前 gate 猜 owner，或复制整个会话目录。若原生错误指出 `DEVICE_RECOVERY_REQUIRED` 的 owner，却没有绑定回执，报告会列出未收集的恢复材料并返回非零；这不表示该 owner 没有保留原件。

`archive-manifest.json` 记录每个源路径、包内路径、复制前后源哈希、目标哈希，以及原执行、cleanup、quality 数据。`status=complete` 只表示本次声明范围已收齐，可与执行结果 `failed`、`unknown` 或清理状态 `unknown` 同时出现，不是清理或移交证明。归档会核对 Runner 控制记录、调用记录、原生结果和 CI 完成记录。若执行状态为 `unknown` 且进程退出码为 0，或进程与包装器退出码不一致，归档会保留原件，在 `issues` 中说明原因并标记 `incomplete`。执行状态为 `unknown` 且退出码非零时，仍可正常归档。缺文件、引用冲突、文件变化、输出未收完、超出限制或读写失败时尽量保留已得材料，标记 incomplete 并返回非零；不改原状态、gate 或结果。原生 JUnit 原样复制。工具、classpath、HAP 只保留已有指纹记录，不复制其字节；此目录是执行证据包，不是构建重放包。

排查 `incomplete` 时，先看 `archive-manifest.json` 的 `issues`，再对照原件清单。

- 出现 `recording_snapshot_inconsistent` 时，核对最新原件的名称、字节数和 SHA-256 是否与 `archives` 末项一致，检查启动被拒与录制成功的状态是否冲突。归档器会保留已确认归属且可读取的原件。非本次会话的快照不会用于提取文件。
- 出现 `video_coverage_incomplete` 时，对照冻结的 `videoPolicy.requiredFlows`、证据索引和视频报告。成功报告必须覆盖指定的顶层 Flow，列出所有已索引录像，并提供校验进程的输出引用。归档器还会核对报告指针、解码报告和日志的哈希，不重新解码。失败报告可以连同已有日志一起归档。
- 步骤源码缺失时，检查 `sources/<SHA-256>.yaml`，录制回放则检查结果和清单共同登记的 `flow.yaml`。源码缺失会影响报告与归档，已独立确认的设备释放状态保持不变。

默认最多 4096 个文件、4096 个目录，单文件 1 GiB、合计 4 GiB。收集预算为 120 秒，在阶段和读写块之间检查，不能打断操作系统中阻塞的文件调用。平台仍需为独立收集步骤设置外层超时，并另留上传时间；强杀或磁盘不可写可能只留下部分文件而没有最终清单。链接、路径穿越、跨 attempt 引用、输出与输入嵌套及覆盖旧输出均拒绝。原始日志、截图、视频和本地路径需保留访问控制，上传失败应作为独立作业失败处理。

派发前检查失败时，本次目录中的 `ci-preflight.json` 记录 `blocked`、`dispatched=false` 和原因；不会创建本次设备测试的占用记录。静态解析日志也保存在本次目录中，可用于定位错误路径或名称。

原生 JUnit 保持原样。此入口核对声明的顶层场景，不据此判断每个 UI 步骤或条件分支已覆盖，也不执行重复次数统计或跨设备并发。全帧视频解码按上述显式策略启用；进一步的统计或录屏诊断分别见[验证计划](validation-plan.md)和[录屏检查工具](recording-diagnostics.md)。

## 本机验证

```powershell
pwsh -NoProfile -File scripts/tests/test-run-harmonyos.ps1
pwsh -NoProfile -File scripts/tests/test-ci-device-suite.ps1
node --test scripts/tests/test-ci-suite.mjs
node --test scripts/tests/test-ci-collect-artifacts.mjs
node --test scripts/tests/test-ci-videos.mjs
pwsh -NoProfile -File scripts/tests/test-ci-junit.ps1
```

Windows PowerShell 5.1 可为 CI 测试传入 `-TestArtifactsRoot D:\tests\ci-fixtures` 等较短的专用目录，避开旧版文件 API 的路径长度限制。

只检查视频策略、预算和释放状态不被质量失败覆盖时，可对 `test-ci-device-suite.ps1` 使用 `-VideoOnly`。

runner 测试使用本地 JDK 编译的假 CLI。CI 测试使用本地执行器替身和文件校验器；套件及 XML 测试用于检查固定输入、场景匹配和格式拒绝行为。测试报告以每次命令的实际输出为准。

这些检查不连接手机、不调用 HDC，也不证明某个 CI 服务已经配置可用。

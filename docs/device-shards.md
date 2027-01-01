# 多设备回归

五条独立的用例，手头有两台设备。想早点拿到结果，用 `--shard-split 2`，每条只在一台上跑。想查机型差异，用 `--shard-all 2`，两台各跑一遍。只想在一台设备上反复跑 20 轮，继续用[逐台验证脚本](device-matrix.md)。

| 目的 | 执行入口 | 本例计划执行数 |
| --- | --- | ---: |
| 第一次跑，留一份可供对照的结果 | `test --shard-output 新目录` | 5 |
| 两台分担用例 | `test --shard-split 2` | 5 |
| 每台跑完整套件 | `test --shard-all 2` | 10 |
| 只想看要跑哪些文件 | `harmonyos-plan` | 0，不接触设备 |
| 本机反复运行，保留 JVM（源码版） | [`harmonyos-replay --count 3`](local-replay.md) | 15 |

## 先看计划

下面用 PowerShell 7 和 [ComponentCollection](../examples/component-collection/README.md) 演示。在 Windows 便携包根目录执行，工作目录切到 `source`。从源码构建时留在仓库根目录，把 `$cli` 指到自己的 `installDist`。

```powershell
$cli = (Resolve-Path .\cli).Path
Set-Location .\source
$maestro = Join-Path $cli 'bin/maestro.bat'
$suite = 'examples/component-collection/flows'
$affinity = 'examples/component-collection/device-positions.json'
$plan = & $maestro --platform harmonyos harmonyos-plan --shard-split 2 $suite
if ($LASTEXITCODE) { throw '无法生成分片计划' }
($plan | ConvertFrom-Json).shards | ForEach-Object {
    [pscustomobject]@{ Position = $_.index; Flows = ($_.entries.file -join ', ') }
}
```

默认按 Maestro 选出的入口顺序轮流分配。`runFlow` 引用的子流程跟着调用者执行，不能单独拆开。预览只读本地输入，无需启动模拟器。`test` 每次重新计算计划，不执行外部 JSON 指定的命令。

如果有设备限制，可以把某些入口固定到设备列表中的位置。[示例文件](../examples/component-collection/device-positions.json) 将 03、04 和 05 分给第一台。验证时第二台还没完成输入法初始化，03 和 05 会唤起键盘，04 也会先走输入页。固定这三条后，另一台只跑按钮和弹窗。两台都准备好时可去掉这个参数。

```powershell
& $maestro --platform harmonyos harmonyos-plan --shard-split 2 --shard-affinity $affinity $suite
```

位置从 1 开始，路径用计划里的 `file`，用 `/` 分隔。重复键、计划外路径、非整数、越界位置、分配后有闲置设备都会报错。位置跟随本次 `--device` 的顺序。交换设备时，请一起核对分配文件。含 `executionOrder` 的有序区段不能拆到多台设备上，保留单设备运行，或用 `--shard-all` 在每台上按原顺序执行。

## 真正执行

两台都安装同一份测试应用，解锁、完成应用和输入法的首次引导。测试账号和后端数据要能互不干扰。下列变量用 `hdc list targets` 的实际值替换。单设备基线需要第一台能独立完成所有场景。

```powershell
$first = 'HDC_TARGET_A'
$second = 'HDC_TARGET_B'
$pair = "$first,$second"
$results = Join-Path ([IO.Path]::GetTempPath()) ('maestro-batch-' + [guid]::NewGuid().ToString('N'))
$one = Join-Path $results 'one'
$two = Join-Path $results 'two'

& $maestro --platform harmonyos --device $first test --shard-output $one $suite
if ($LASTEXITCODE) { throw "请先核对单设备结果 $one" }

& $maestro --platform harmonyos --device $pair test --shard-split 2 `
    --shard-output $two --shard-history "$one/summary.json" --shard-affinity $affinity $suite
$batchExit = $LASTEXITCODE
Get-Content "$two/summary.json" -Raw | ConvertFrom-Json | Select-Object status,elapsedMs
```

- 一次可指定 1～16 台已连接的本机 HDC 目标。多台时显式给出互不重复的标识，数量要和参数一致。不要把同一台物理设备的 USB 与网络连接当成两台。
- 每台单独取得会话和设备锁。全部就绪后再核对输入，才开始执行。某台未就绪，其余设备也不开始用例。执行中某台断言失败，其他设备继续执行和收尾。出错的入口不会自动转到另一台重跑。
- `--shard-history` 可选，只接受成功且已释放的批次。匹配入口路径、入口内容和已识别的静态依赖。相同入口有多次观测时取中位数。分配前先放固定入口，再将预计耗时长的入口优先分给当前负载最轻的设备。设备内部保持原用例顺序。
- 没命中的入口用本轮已命中样本的中位数估算，`timed=false`。一条也没有命中时按数量分配，预计耗时留空。动态资源、应用自身变化或运行时读取的数据可能改变实际耗时。估算只影响分配。
- `--shard-all` 无需分配，不接受历史或固定位置。多设备使用各自的自动转发，不能共用手填的 RPC 或 ArkWeb 端口。交互式回放、单次 Agent 任务标识、持续执行和扁平调试目录不能叠加到这个入口。
- `--shard-output` 用新目录。未指定时看终端里的 `HarmonyOS batch` 路径。另需 CI 固定路径的 JUnit 时加 `--format JUNIT --output 新文件`，文件放在批次目录之外。既有结果不覆盖。

如果开始前复核发现文件已改动，先看 `INPUT_RECHECK_FAILED`。如果已经在执行，收尾时再次发现入口或已知静态依赖的内容发生变化，原有断言和释放记录会保留，批次标记为 `incomplete`，并在汇总与 JUnit 中提示 `INPUTS_CHANGED_DURING_RUN`。这两次核对不能发现两次采样之间改动又恢复的内容。正式跑分时使用只读的固定检出。

## 读报告

```powershell
node scripts/shard-report.mjs --input "$two/summary.json" --baseline "$one/summary.json" `
    --verify-evidence --output "$results/review.html"
if ($LASTEXITCODE) { throw '未能核对批次证据' }
if ($batchExit) { throw "执行未通过，退出码 $batchExit" }
```

| 文件 | 用途 |
| --- | --- |
| `plan.json` | 按设备序号列出相对路径、输入摘要、是否固定、预计耗时和历史命中情况 |
| `summary.json` | 每台设备的准备、起跑、运行、结束时间，逐条结果、释放状态和本地回执位置 |
| `junit.xml` | CI 可直接导入。用设备序号和入口路径区分重名用例；结果不完整时另有失败记录 |
| `shard-N/agent/runs/…` | 每台设备的原始输入、步骤、JUnit、截图、日志及清理回执。含运行环境和应用信息，应限制访问 |
| `review.html` 或 `review.json` | 从汇总生成的独立报告。文件相对路径和失败类型会保留，分享前检查是否包含业务名称 |

HTML 可离线打开，按路径、失败状态和耗时查看。展开设备时间线可查看异常操作、耗时靠前的命令、对应的 YAML 文件和行号。相同内容对应多个源文件时保留歧义。步骤可能嵌套，不能把步骤耗时直接相加。设备序号对应本轮命令行顺序，不代表硬件身份。

对比拆分批次时按入口路径找上一轮，允许入口更换设备位置。每台全量时还要匹配设备序号及设备数量。模式不同不算增减。入口或静态依赖变更、依赖未确定、缺项或未通过时不报整批提速。核对原始记录后，重复的运行、参数不同或全量复测设备次序改变时也不算耗时差。外部安装、命令行冷启动和 RPC 准备脚本的耗时要用外层计时单独记录。

`--verify-evidence` 要求保留原目录结构。它核对计划副本、会话身份、设备互斥、入口及步骤证据、JUnit 摘要和各自的终态。也可以只传 `--input` 和 `--output` 看汇总，报告会标明没有核对原始记录。没有完整回执时，仍可这样查看未运行部分。不要把标记为未核验的报告作为通过依据。

执行阶段的结果为 `passed` 时返回 0，已有明确失败且设备都正常释放时返回 1，结果不完整时返回 2。参数、语法和设备发现也可能提前以非零退出，不能只用退出码区分断言与基础设施故障。生成报告默认只反映报告生成是否成功，加 `--require-success` 后也要求当前批次通过。CI 应同时检查原执行退出码、完整报告和回执。

## 按 Git 基线缩小范围

在带有提交历史的工作区根目录执行。便携包里的源码快照没有 `.git`。`HEAD` 包含暂存区、工作区和未被忽略的未跟踪文件带来的净变化。换成已拉取的 `origin/main` 时，还包含本分支从公共祖先开始的提交。工具不拉取远端历史。

```powershell
$selection = & $maestro --platform harmonyos harmonyos-plan --changed-since HEAD $suite
if ($LASTEXITCODE) { throw '无法确认改动范围，请检查 Git 基线或改跑全套' }
$selection | ConvertFrom-Json | Select-Object selection,total,selected,reasons
```

`exact` 表示选中了能追溯到改动的入口。`full` 表示需要全量，比如删除文件、未知资源改动或执行顺序依赖。`none` 仅表示本次没有匹配的入口，离线计划返回 0；直接执行 `test --changed-since HEAD` 会在访问设备前返回 2，避免 CI 把零执行记成通过。改动文件超出 200 个、合并冲突或本地缺历史会明确报错。静态分析不能判断某次应用代码修改影响了哪些页面，发生此类改动时应保留全量回归。

在 `test` 上同样传 `--changed-since HEAD` 和套件目录即可执行。按改动筛选只接受当前工作区里的一个目录。若只剩一个入口，就选择一台设备。`--shard-split 2` 至少需要两个独立入口。需要在编辑器里逐步检查时，见 [VS Code 复测流程](flow-impact.md)。

## 从多轮记录计算中位数

每一轮都要给 `--shard-output` 一个新目录。下面假设已在 `$results` 下保留了单设备的 `one-1` 到 `one-3` 和双设备的 `two-1` 到 `two-3`。用相同应用、数据和设备配置，交替运行两组，减少机器负载变化的影响。

```powershell
$rounds = foreach ($i in 1..3) {
    '--input'
    "$results/two-$i/summary.json"
    '--baseline'
    "$results/one-$i/summary.json"
}
node scripts/shard-series.mjs @rounds --expected-rounds 3 `
    --require-success --output "$results/comparison.md"
if ($LASTEXITCODE) { throw '检查本组失败项或原始归档' }
```

只统计一组时省略全部 `--baseline`。每组接收 1～100 份批次汇总。指定 `--expected-rounds` 可以防止漏传整轮。脚本只读原始归档，不会重试或替换失败轮次。

若提示 `Baseline batch 13: Unconfirmed attempt on shard 1 (RELEASE_UNCONFIRMED)`，请在第 13 个 `--baseline` 的 `summary.json` 中查看第 1 个分片的记录、JUnit 和会话凭据。`Current` 对应 `--input`。脚本按参数顺序从 1 编号。出现未确认释放时会退出 2，不生成已核验的统计。设备[恢复可用](session-maintenance.md)后保留原批次结果，单独登记恢复凭据。不能将旧结果改成通过或用补跑覆盖。

- 每组内的用例、依赖、顺序、分配、设备和运行变量都要一致。同一次尝试的副本、缺少附件或未确认释放会中止统计。受支持的报告来自本版 CLI 的 `--shard-output` 目录。
- 通过率的分母包括断言失败的批次。看最终结果时同时列出有重试或补点的轮数，不能把重试后的通过率当成首轮通过率。批次耗时只统计通过轮，每个批次从准备开始计到全部设备任务结束。重叠的执行时间只算一次。通过不足 20 轮时不列 P95。
- 两组至少各三轮且轮数相同，输入和运行变量一致，才算中位数差。分担模式允许改变设备数量，报告会提示设备列表变化。仅切换自动选择或强制 RPC 可作对照。发现动态依赖、缺失步骤时间、失败、重试或取树回退等情况时只列原始数据。
- `.md` 报告适合贴到构建摘要。`.json` 还含逐入口的时长和失败轮次。请另记应用构建、设备型号、系统和数据准备，这些无法只凭报告判断。比较口径和实例见[双模拟器对照](progress/2026-12-27-device-shards.md)。

### 把批次绑定到运行环境

下面使用 v0.2.5 配套脚本。从原始回执可以判断用例、命令和设备位置，无法推断测试前装的 HAP 或应用里的初始数据。需要跨版本比较时，预先保存两份环境说明。将设备按 `--device` 的顺序填入 `devices`，两台设备就要有两个对象。运行器摘要覆盖实际用到的 CLI、准备脚本和启动选项。HAP 摘要取自安装的包。数据版本号标识账号、数据集及复位方式，避免写入账号本身。

例如，单设备的 `old.json` 可以如下填写。示意摘要须换成自己的 64 位小写十六进制 SHA-256。新版本的 `new.json` 只改 `runnerSha256`。

```json
{
  "runnerSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "hapSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "dataVersion": "checkout-empty-v1",
  "devices": [
    {
      "kind": "emulator", "system": "HarmonyOS", "version": "6.0.0.130", "api": 22,
      "backend": "rpc", "widthPx": 1256, "heightPx": 2760, "densityDpi": 560,
      "locale": "zh", "theme": "light"
    }
  ]
}
```

每个 `--profile` 管辖其后、下一个 `--profile` 之前的批次。这里比对各 20 轮，`$results/old-1` 等目录中要保留完整归档。

```powershell
$old = foreach ($n in 1..20) { '--input'; "$results/old-$n/summary.json" }
$new = foreach ($n in 1..20) { '--input'; "$results/new-$n/summary.json" }
$base = foreach ($n in 1..20) { '--baseline'; "$results/old-$n/summary.json" }
node scripts/shard-context.mjs --profile old.json @old --profile new.json @new `
  --output "$results/context.json"
if ($LASTEXITCODE) { throw '检查环境说明与批次' }
node scripts/shard-series.mjs @base @new --context "$results/context.json" `
  --vary runnerSha256 --expected-rounds 20 --require-success --require-comparable --output "$results/history.json"
if ($LASTEXITCODE) { throw '检查原始归档和执行结果' }
```

脚本按 `summary.json` 的原始字节绑定批次，拒绝漏项、重复项和替换过的汇总。原始文件、JUnit 和会话释放仍要逐轮核验。环境信息由操作者声明，只有取树后端还能与步骤记录交叉核对。未传 `--context` 时沿用回执对照，报告标记 `receipts-only`。

- `--vary` 只接受一个变化项，如 `runnerSha256`、`hapSha256`、`backend` 或 `assignment`。同组环境混用、设备位置变化、额外的环境差异和未观察到声明的变化，都会阻止计算提速。`--require-success` 检查本组是否通过。`--require-comparable` 要求有对照组和环境记录，无法计算差异时仍写入报告并返回 1。查 `comparison.reasons` 看阻止比较的原因。每轮的 `summarySha256` 可用来核对原始汇总。
- `firstPass.passed` 是有完整轨迹、未观察到重试的通过批数。`passedWithRetry` 单列重试后通过。`unknown` 单列无法确认重试的通过批数。逐入口查看 `flows`，其中 `retried: null` 表示证据不足。
- `launch.afterStop` 只收集紧接成功 `stopApp` 的启动。其余归入 `launch.other`，不能据此断定操作系统完成了冷启动或热启动。`dispatch` 从派发 `aa start` 计到命令返回。`firstFocus` 与 `stableFocus` 都从命令返回时开始，前者计到第一次观察到目标窗口，后者计到连续确认。两项耗时重叠。`firstVisible` 从启动命令开始，计到紧接着的 `assertVisible` 通过，缺少该断言就留空。它反映指定控件的检查时间，不能当作首帧时间。
- `focusChecks` 统计有焦点记录的启动次数、稳定次数、有效采样、查询超时、读取错误和重新激活。普通启动最多等待 12 秒，受命令超时限制。中点只决定是否允许再次激活，不会截短这次窗口查询。无参数启动过了中点，且刚刚完成的查询明确返回未获焦点时，最多再激活一次。超时、窗口读取失败或早先的未命中均不能单独触发再次激活。仍需连续两次确认目标窗口。该计数不代表 Flow 重跑。旧版未记录焦点时这一项是 `null`。

## 在专用模拟器使用 RPC

未准备代理时可以直接用默认 HDC。使用了架构匹配、来源和摘要均已核验的测试代理后，按[准备步骤](setup.md#检查和准备-rpc)操作。两个目标使用相同代理时传一个 `--agent-sha256`，不同版本时按设备顺序用逗号分隔。下例使用 Java 入口，避免把 Windows 批处理文件交给无 shell 的子进程。

```powershell
$rpc = Join-Path $results 'rpc'
node scripts/with-harmonyos-layout-rpc.mjs --cli-dir $cli --device $pair `
    --agent-sha256 $agentSha256 --require-layout-rpc -- `
    "$env:JAVA_HOME/bin/java.exe" '-Dfile.encoding=UTF-8' --class-path "$cli/lib/*" `
    maestro.cli.AppKt --platform harmonyos --device $pair test --shard-split 2 `
    --shard-output $rpc --shard-affinity $affinity $suite
if ($LASTEXITCODE) { throw '检查代理准备、执行结果和收尾日志' }
```

在本机 `127.0.0.1:端口` 的 x86_64 模拟器上，准备脚本会检查本轮启动的进程及其回环监听，日志中 `backend=rpc reason=automatic_emulator_forward` 表示建立了受管转发。原本就被占用的 TCP 端口不会复用。普通手机和平板仍按原有 Unix 套接字方式工作。

### 并行准备和复跑

默认按设备顺序准备。两台独立设备可显式传 `--parallel-preparation`，并行执行各自的 HDC 准备与回收。对设备会话记录的观察按顺序进行。两台都准备好才启动一次测试命令。任何一台准备失败，都要等已启动的准备任务收尾。

```powershell
node scripts/with-harmonyos-layout-rpc.mjs --cli-dir $cli --device $pair `
  --agent-sha256 $agentSha256 --require-layout-rpc --parallel-preparation `
  --repeat 2 --runs-dir "$results/repeat" -- `
  "$env:JAVA_HOME/bin/java.exe" '-Dfile.encoding=UTF-8' --class-path "$cli/lib/*" `
  maestro.cli.AppKt --platform harmonyos --device $pair test --shard-split 2 `
  --shard-output '{runDir}/out' --shard-affinity $affinity $suite
if ($LASTEXITCODE) { throw '请检查首个中断批次及其收尾记录' }
```

`--repeat` 接受 2 到 100 轮，必须同时传新目录和含 `{runDir}` 的参数。上例生成 `repeat/run-001/out` 和 `repeat/run-002/out`。复跑只复用观察进程。每轮单独启动 CLI、检查占用、准备代理、申请会话并核验释放。遇到失败或取消后不再派发下一轮。需要交替比较两个版本时，每次单独调用，避免只有一侧复用进程。

多轮默认写入 `repeat/timings.json`。单轮可在 `--` 前加 `--timings "$results/timings.json"`，须用新文件。`round` 覆盖整轮，`command` 只包括被调用的命令。`offsetMs` 和 `durationMs` 标示各阶段在同一时钟上的位置和时长。设备之间有重叠，代理停止也包含释放检查，不要累加所有阶段。`completed` 只表示计时的函数已返回，另看 `exitCode` 和每个设备的清理回执。

进程被平台强行终止时检查设备会话和 RPC 准备记录。不要直接删除锁或根据端口号结束进程。恢复规则见[会话维护](session-maintenance.md)和[RPC 准备记录](setup.md#检查和准备-rpc)。

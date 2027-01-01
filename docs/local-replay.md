# 在同一台设备上反复跑一套 Flow

开发时经常要重复跑同一个用例。`test` 每次启动一份 CLI。源码版多了 `harmonyos-replay`，可以留住 JVM，按次执行，每批仍走普通的单设备批处理。已发行的 v0.2.5 继续用 [`test`](device-shards.md)。

[查看六条 Flow 的三批对照](progress/2027-01-01-local-replay/README.md)。

## 连跑三批

先按[构建说明](setup.md)生成 CLI，安装并打开 [ComponentCollection](../examples/component-collection/README.md)。以下命令在仓库根目录用 PowerShell 7 执行。把 `$device` 换成 `hdc list targets` 中的一台在线设备。

```powershell
$cli = (Resolve-Path .\.upstream\maestro\maestro-cli\build\install\maestro).Path
$device = '127.0.0.1:5555'
$run = Join-Path $env:TEMP ('maestro-replay-' + [guid]::NewGuid())
$env:MAESTRO_HARMONYOS_ABILITY = 'MainAbility'
$files = (Get-ChildItem ./examples/component-collection/flows/*.yaml -File | Sort-Object Name).FullName
& "$cli/bin/maestro.bat" --platform harmonyos --device $device harmonyos-replay `
  --output $run --count 3 -- @files
if ($LASTEXITCODE) { throw "请检查 $run 下的最后一批" }
node scripts/shard-series.mjs --replay $run --expected-rounds 3 `
  --require-success --output "$run/series.md"
```

`--count` 接受 1 到 100。每次用新目录。`batch-1`、`batch-2` 和 `batch-3` 各自有 `plan.json`、`summary.json`、`junit.xml` 和步骤证据，`logs` 是这次 CLI 的日志。若用例失败，固定批数模式就停在那一批。输入文件变更、无法确认结果或设备释放时也会停止。保留原目录，确认最后一批的状态后再决定是否重跑。

`shard-series.mjs` 也接受 `--baseline-replay 旧结果目录`，两组都要与 `--expected-rounds` 对上。脚本按批次号读原始收尾记录、JUnit 和步骤证据。比较版本时用[环境记录](device-shards.md#把批次绑定到运行环境)指定变动因素。报告的批次时间不含 JVM 启动、解析参数和外层 RPC 准备。衡量重复启动节省了多久，还要从主机端计时。

## 在同一进程里重跑

省略 `--count`，启动后等标准输出出现 `ready`。在终端输入 `run` 并回车，等本次返回后再改文件或发下一次 `run`。不要把 `--output` 放进要扫描的用例目录，避免下一批读到报告里的 YAML 副本。输入 `quit` 或关闭标准输入即可退出。每个进程最多接收 100 次执行请求。只处理完整行，空行、未知指令和缺少行尾的半条指令都不会启动测试。

- 标准输出是 UTF-8 JSON Lines，`protocol` 为 `maestro.harmonyos.replay`，`schemaVersion` 为 `1`。普通日志走标准错误。
- `ready` 只表示可以读指令。第一次 `run` 才检查文件、查询设备和打开会话。
- `result` 给出 `batch`、`planReused`、`planningMs`、`elapsedMs`、`status`、`released` 和相对路径 `summary`。只有本批确实完成收尾才会报告 `released: true`。`elapsedMs` 从收到指令开始计算，含规划、设备发现和写报告的时间。
- `rejected` 表示请求或输入校验没通过。交互时可以在 `INVALID_INPUT` 后修正文件再发 `run`。`aborted` 或 `released: false` 后不再接收指令。检查该批目录和[恢复记录](session-maintenance.md)，不要直接删除锁。
- 进程非零退出时，即使最后一批通过，也要看前面的失败或拒绝记录。没有收到结果时不能推断设备已释放。

运行时每一步的开始和结果都同步写入 `state.json`。每步不再重复写三份派生文件。读正在执行的步骤时以 `state.json` 为准，收尾后再读 `result.json`、`evidence-index.json` 和 `agent-manifest.json`。若执行器丢失，已有检查点保留未知状态，禁止按成功处理。

显式传入的文件和静态依赖按内容摘要复核，包括子 Flow、配置和检查器跟踪的外部文件。只要内容变了就重新检查。目录输入每批重新扫描，存在延期检查、未解出的依赖或筛选掉的入口时也会重新规划。实际执行时仍要读取命令，建立新的运行 ID、变量作用域、日志、设备会话和 JUnit。外部数据、网络响应以及应用状态由用例自行准备。

## 设备侧查询与等待

这两个选项默认关闭，可分别开启，普通 `test` 同样可用。用完后恢复原来的环境变量。使用 RPC 前先按[准备说明](setup.md#rpc-取树)核验设备上的测试代理。

| 环境变量 | 选择 | 适用场景 |
| --- | --- | --- |
| `MAESTRO_HARMONYOS_ID_QUERY` | `off`、`auto`、`always` | `auto` 根据本次连接最近两次完整读取和单独查询的耗时选择路径。`always` 用于核对符合条件的查询，保留回退。 |
| `MAESTRO_HARMONYOS_ADAPTIVE_WAIT` | `false`、`true` | 普通点击在满足窗口条件时，把读布局已花的时间计入下一次采样间隔。默认 100 ms 间隔下，仍留至少 40 ms。 |

单独查 ID 需要 UITest RPC。仅尝试正向可见断言中的单个 ID，长度为 1 到 128，只含英文字母、数字、下划线或短横线。剩余断言时间少于 500 ms，或未确认显示尺寸时，直接使用原来的布局查询。尝试点查时，最多用剩余时间的三分之一，同时受 1,500 ms 和命令超时限制。已有可复用的布局、下一步要靠完整布局查找、调试暂停、负向断言、正则或组合选择器、扩展无障碍布局和 ArkWeb 仍走原路径。设备查询必须得到唯一控件，ID 一致，且边界在主屏内。未命中、同名、超时或不支持时回到普通查找。日志中的 `idQuery=hit` 不会被计入整树读取或点击回执。

点击始终检查目标和命中区域。等待优化保留两次采样，观察到变化后恢复完整间隔。提示框、多应用窗口、菜单和显式等待参数采用原有节奏。日志中的 `adaptive=confirm` 和 `adaptive=settle` 分别记录点击前、点击后计划等待的时间。它们包含在相应阶段的耗时里。

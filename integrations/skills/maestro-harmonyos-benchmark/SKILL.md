---
name: maestro-harmonyos-benchmark
description: 比较 Maestro HarmonyOS 两个版本谁更快、是否更稳，规划同一套 Flow 在手机、平板或模拟器上的 A/B 批次，复算首次通过率、分阶段耗时、P95 和配对差值。仅查单次故障时用 maestro-harmonyos-triage。
---

# 让两版完成同样的工作再比较耗时

用户要看已有数据时，先复算现有记录。要组织实测时再占用指定设备。以下路径相对可信的适配仓根目录，`$skill` 指本 Skill 根目录。

## 固定范围

1. 明确 A 和 B 的发行标签或提交、CLI 和脚本摘要。用同一 HAP、相同签名和初始化状态、相同入口及子 Flow、相同设备顺序、分片位置、系统、语言、显示方向、取树后端、重试和录屏策略。记录主机负载。未核实的差异单列。
2. 先各跑一次完整冒烟，核对启动、断言、截图、JUnit、实际后端与释放。冒烟和正式批次分目录。一次批次为全套指定用例，`--shard-split 2` 分担工作，`--shard-all 2` 会让每台都执行整套。
3. 在 `docs/device-shards.md` 查当前版本的选项。CLI 上先离线检查分配，设备顺序须和位置文件一致。

```powershell
$suite = 'examples/component-collection/flows'
$affinity = 'examples/component-collection/device-positions.json'
& $maestro --platform harmonyos harmonyos-plan --shard-split 2 --shard-affinity $affinity $suite
if ($LASTEXITCODE -ne 0) { throw '分配计划无效' }
```

4. 预定轮数并按 AB、BA 交替。各 20 批为 20 对，共 40 次调用。每次保留独立的新目录、墙钟起止、退出码、原始计划、汇总及证据。预检即失败也占一个位置。超时先确认原会话已释放，再继续。禁止用补跑换掉失败。
5. 测 RPC 时记录真实 RPC 取树、回退及 HDC 次数。主干 `scripts/with-harmonyos-layout-rpc.mjs` 的 `--parallel-preparation` 是显式开关，`--timings` 放在 `--` 前。`--repeat` 会复用观察进程，做 AB 交替时每侧独立调用。并行阶段时长彼此重叠，不能相加。

## 有原始归档

使用 `docs/device-shards.md` 的环境记录格式，`old.json`、`new.json` 必须反映实际设备和程序。若只比较执行器，唯一允许变化的字段为 `runnerSha256`。以下示例针对两侧各有 20 份完整汇总。若有缺失或后续才恢复的批次，先登记原状态，禁止编造汇总或删行凑数。

```powershell
$old = foreach ($n in 1..20) { '--input'; "$results/old-$n/summary.json" }
$new = foreach ($n in 1..20) { '--input'; "$results/new-$n/summary.json" }
$base = foreach ($n in 1..20) { '--baseline'; "$results/old-$n/summary.json" }
node scripts/shard-context.mjs --profile old.json @old --profile new.json @new --output "$results/context.json"
if ($LASTEXITCODE -ne 0) { throw '批次与环境无法绑定' }
node scripts/shard-series.mjs @base @new --context "$results/context.json" `
  --vary runnerSha256 --expected-rounds 20 --require-success --require-comparable --output "$results/history.json"
if ($LASTEXITCODE -ne 0) { throw '检查非通过轮次、证据和 comparison.reasons' }
```

如需鸿测 HTML，在鸿测根目录运行 `python -m hongce.reporting.maestro_series --series $series --sha256 $sha --output ./history.html`。`$series` 指已核对的 history.json，`$sha` 取交接时独立记录的摘要。报告里的 CLI 时间不能代替启动器外层墙钟。

## 只有脱敏导出或要独立复算

用 `scripts/paired.py` 复算与仓库 `docs/progress/2026-12-29-batches/final.csv` 同格式的 CSV。参数依次为预定对数、每批执行数、设备数、每个通过批次应有的 PNG 数。适用于一条执行对应一个 JUnit 用例的固定套件。表按实际派发顺序排列，`verified` 必须来自先前的证据核对。

```powershell
python -B "$skill/scripts/paired.py" docs/progress/2026-12-29-batches/final.csv --pairs 20 --flows 5 --devices 2 --png 6
```

脚本返回 0 表示能做配对计算，1 表示没有共同成功对，2 表示输入不完整或矛盾。它只检查表格一致性，无法证明设备环境、原件及 `verified` 标记真实。

- 先报双方首次通过数和全部调用数，含预检失败、重试及人工干预的口径另列。用全部调用给出总时间，满 20 个观测再报最近秩 P95。
- 再报共同成功的对数、B 更快的对数、墙钟中位数和累计节省。中位数降幅用 `(A中位数-B中位数)/A中位数`，和逐对相减的中位数分开写。
- 对照 `batchMs` 与 `outsideBatchMs` 找差异，再看慢步骤和命令次数。早失败会缩短总时间。明确结论适用的设备和参数，保留慢批与反例。

# v0.2.5 驱动对照记录

2026 年 12 月 31 日，Windows，DevEco API 22 模拟器。单机测 HDC 直连下两次点击和一次截图，双机测常驻 RPC 下并行跑完五条 Flow。快慢只在同一组内比较。

| 指标 | A 优化前 | B 优化后 | 耗时缩短 | B 更快 |
| --- | ---: | ---: | ---: | ---: |
| 单机，启动应用至截图 | 15.469 秒 | 12.864 秒 | 16.84% | 6/6 |
| 单机，两次点击合计 | 8.675 秒 | 6.905 秒 | 20.41% | 6/6 |
| 单机，含 CLI 启动和收尾 | 23.163 秒 | 20.203 秒 | 12.78% | 6/6 |
| 双机，批次执行 | 55.588 秒 | 53.572 秒 | 3.63% | 5/6 |
| 双机，从准备到收尾 | 70.008 秒 | 67.845 秒 | 3.09% | 5/6 |

上表按各组 6 次的中位数计算，先计算比值再四舍五入。两种时间窗口有重叠，不能相加。双机第 6 对 A 用了 50.440 秒，B 用了 52.833 秒。样本量有限，不能用这组结果承诺其他应用或设备的速度。

## 复算

下载同一目录中的 [solo.csv](solo.csv)、[dual.csv](dual.csv)、[target.yaml](target.yaml) 和 [compare.mjs](compare.mjs)。使用 Node.js 22.12 或以上版本执行下面的命令，无需连接设备。

```sh
node compare.mjs
```

脚本核对配对顺序、驱动、首次执行、释放状态、用例或分片计划摘要，再计算每列的中位数和成对结果。`reduction` 等于 1 减去 B 的中位数与 A 的中位数之比。计数列也使用相同算法。原始截图和设备日志没有随表发布。

| 组别 | 适配仓提交 | Maestro 源码提交 |
| --- | --- | --- |
| A，优化前的主干 | [cdcd2088](https://github.com/GeorgeGcs/maestro-harmonyos/commit/cdcd2088368b1e2c4d29d17e27fc7dbaa6ce57ce) | [2b98963a](https://github.com/GeorgeGcs/Maestro-fork/commit/2b98963a7eaed17ca3d22445575f822763d42ea1) |
| B，本次发行采用的驱动 | [32a39dc](https://github.com/GeorgeGcs/maestro-harmonyos/commit/32a39dc7f00e8130be5d2ce9b4d7ddfc222ebf88) | [d1e7bcc0](https://github.com/GeorgeGcs/Maestro-fork/commit/d1e7bcc0b1f4a018868cb38cd3a0eca9f6881767) |

两边基于 Maestro CLI 2.14.0。A 已包含上一轮点击前取树优化。想看与 v0.2.4 的直接对照，请看 [12 月 29 日的逐批记录](../2026-12-29-batches/README.md)。不同批次的百分比不能累加。

## 同机切换页签

只开一台模拟器，使用 HDC，关闭录屏。安装同一份 ComponentCollection，包名 `ohos.samples.componentcollection`，入口 `MainAbility`，应用版本 1.0.0（1000000），分辨率 1256 × 2760。在组件页开始，进入全局方法页，检查「弹窗」可见且目标按钮尚未出现，回到组件页再截图。两个 `tapOn` 都关闭了变化重试。

```powershell
$runId = [guid]::NewGuid().ToString()
$attemptId = [guid]::NewGuid().ToString()
$env:MAESTRO_HARMONYOS_ABILITY = 'MainAbility'
$env:MAESTRO_HARMONYOS_RECORDING = 'off'
& "$cli/bin/maestro.bat" --platform harmonyos --device $device test `
  --test-output-dir $output --harmonyos-agent-output "$output/agent" `
  --harmonyos-run-id $runId --harmonyos-attempt-id $attemptId -- ./target.yaml
```

`$cli` 指向选定的 CLI。每次使用新的输出目录、运行 ID 和尝试 ID。计时时从 Java 直接启动 `maestro.cli.AppKt`，上面列出了等价的发行包入口。`flowSeconds` 根据步骤事件的单调时钟计算，`tapMs` 是一次 Flow 内两次完整点击步骤的总耗时，含定位和等待。`totalSeconds` 包括 JVM 启动和会话收尾。

两边每次都取 9 次控件树，发送 2 次点击，保存 1 张截图。A 每次导出布局后单独取回文件、清理文件。B 的 54 次取树都命中 `hdc-inline`，在同一次 HDC 调用中返回布局并清理。计入截图的文件取回和清理各从 10 次变为 1 次，HDC 调用总数从 44 次降至 26 次。超过 1 MiB 的布局仍使用文件传输。

## 两台设备并行跑五条 Flow

两台相同配置的模拟器都安装上述应用。按[配置说明](../../setup.md)准备匹配的 UITest 组件，要求 RPC 可用。两版均使用 `scripts/with-harmonyos-layout-rpc.mjs` 的 `--require-layout-rpc --parallel-preparation`。保持设备顺序一致，使用 [ComponentCollection 的五条用例](../../../examples/component-collection/flows) 和相同的 `--shard-affinity` 文件。

```json
{
  "examples/component-collection/flows/03-input.yaml": 1,
  "examples/component-collection/flows/04-scroll.yaml": 1,
  "examples/component-collection/flows/05-hide-keyboard.yaml": 1
}
```

在仓库根目录把上面的内容保存成 `keyboard.json`。参照[分片运行](../../device-shards.md)设置设备列表 `$pair`、组件摘要 `$agentSha256`、CLI 目录和本次输出目录。

```powershell
$env:MAESTRO_HARMONYOS_ABILITY = $null
$env:MAESTRO_HARMONYOS_RECORDING = 'off'
node scripts/with-harmonyos-layout-rpc.mjs --cli-dir $cli --device $pair `
  --agent-sha256 $agentSha256 --require-layout-rpc --parallel-preparation `
  --timings "$output/timing.json" -- `
  "$env:JAVA_HOME/bin/java.exe" '-Dfile.encoding=UTF-8' --class-path "$cli/lib/*" `
  maestro.cli.AppKt --platform harmonyos --device $pair test `
  --shard-split 2 --shard-affinity ./keyboard.json --shard-output "$output/out" `
  --debug-output "$output/logs" --format JUNIT --output "$output/combined.xml" `
  examples/component-collection/flows
```

`batchSeconds` 取批次摘要的 `elapsedMs` 除以 1000。`totalSeconds` 包括 RPC 准备、执行和清理。五条 Flow 的分列单位为毫秒，两台设备的执行时间重叠。每批核对 25 次点击、3 次文本输入、1 次滑动、5 个 JUnit 用例、6 张截图和两个分片的释放记录。两个版本的 HDC 调用中位数都是 91 次，取树中位数为 148.5 和 149 次，所有取树记录均为 RPC 成功。

## 失败和取样

调试双机收尾时，旧驱动通过 1 批。中间构建 `8177c85c` 的第 1 批在输入命令退出时未能确认子进程已结束，整批按失败处理，两台设备都已释放。补充了延迟退出和超过预算的回归测试。最终构建只在原有超时预算内等待已观察到的子进程，最长 1 秒。仍无法确认时中止，不重发点击。

修复后重新固定两份 CLI 和运行脚本。两组都按 AB、BA 交替执行 6 对，CSV 保留全部正式样本。单机 12 次 Flow，双机 12 批共 60 次 Flow，均首次通过。核对了 36 次会话释放和 84 份 PNG 的尺寸、校验和与压缩数据。中间构建的失败保留在上段，未与新构建合并统计。

## 从报告回到失败断言

两项交互检查另外执行，未计入上面的耗时。用同一台 API 22 模拟器，先让断言按预期失败，核对暂停的源码位置和停止后的设备状态。

| 入口 | 操作和结果 |
| --- | --- |
| VS Code 安装包 | 选中页签、接受断言建议、保存并回放。[故意遗漏页面切换](../../workbench.md#对照失败现场)，报告定位到第 4 步和第 8 行，能看到截图。取消一次确认后重新调试，停在第 8 行执行前。停止后可立即运行另一份带子 Flow 断点的用例 |
| 浏览器工作台 | 将下方两个文件放在同一目录，运行 `01-assertion.yaml`。报告选中 `verify-child.yaml` 第 6 行。在确认前给子文件加一行注释，调试被拦截，没有创建新会话。恢复原文件，确认调试，调用栈停在子文件第 6 行。停止后报告显示设备已释放 |

`01-assertion.yaml`

```yaml
appId: ohos.samples.componentcollection
name: debug-child-from-failure
---
- launchApp
- assertVisible:
    id: tabBar3
- runFlow: verify-child.yaml
- assertVisible:
    id: tabBar0
```

`verify-child.yaml`

```yaml
appId: ohos.samples.componentcollection
---
- assertVisible:
    id: tabBar3
- takeScreenshot: child-before
- extendedWaitUntil:
    visible: 不存在的页面标题
    timeout: 1300
```

两项检查都核对了原失败和调试运行的尝试 ID。原结果保留为 `failed`，调试中途停止为 `cancelled`，清理均为 `complete`。

# 修改子 Flow 后查看复测范围

在仓库中改动 `examples/component-collection/flows/common/home.yaml`，按钮、弹窗、输入、滚动和收起键盘 5 个用例会直接用到它。前 4 个用例各有一个录屏入口。只搜一遍文件名容易漏掉这 4 个间接调用。

使用 [v0.2.4 的 CLI 和 VSIX](releases/0.2.4.md#附件与安装)。影响分析只读文件，不执行 Flow、JavaScript 或设备命令，不要求安装 HDC。原有语法检查、整套回放和 CI 仍可独立使用。

## 在 VS Code 中定位调用方

1. 在资源管理器多选 `examples/component-collection/flows` 和 `examples/component-collection/recorded`，右键选 **HarmonyOS: 载入测试套件**。也可以在设置 `harmonyosRecorder.flowSuites` 中列出工作区相对路径。当前窗口手动载入的套件优先。
2. 右键 `flows/common/home.yaml`，选择 **HarmonyOS: 查看受影响的 Flow**。在 **Flow 引用与复测** 中展开入口、引用路径，点击源文件跳到调用所在行。标题显示所选目录的范围。
3. 工具栏可以刷新、对建议复测的 YAML 做批量语法检查，或导出新 JSON。未保存、已删除或分析时又修改的输入需要重新核对。导出不会覆盖既有文件。

同一入口有多条引用时只显示一项。含录屏的入口会标注。批量检查沿用 `check-syntax` 的能力，目录配置、断言基准和设备可用性仍分别用 `harmonyos-check` 和设备预检核对。

## 从 Git 改动开始

打开受信任的本地仓库。在资源管理器选中一个或多个套件目录，右键选 **HarmonyOS: 按 Git 改动分析复测范围**。选 `HEAD` 看尚未提交的变化，选本地已有的 `origin/main` 看分支与工作区合起来的变化。可以直接输入提交号。命令不拉取远端，项目未使用 Git 时仍可手选文件。

查看建议列表后，执行 **HarmonyOS: 运行建议复测的 Flow**。确认窗口会列出入口，说明是否要单独运行和是否包含录屏。没有相关入口时不会启动设备。测试侧栏的“运行全部测试”仍会运行已载入的全部入口。执行多个套件时按组处理，上一组未通过或清理未确认时停止后面的组。

在命令行可对同一改动做只读复核。以下示例在源码仓根目录使用已配置的 CLI。

```powershell
& $cli --platform harmonyos harmonyos-impact --root . `
    --suite examples/component-collection/flows `
    --suite examples/component-collection/recorded --changed-since HEAD
```

响应中的 `git.base` 是共同祖先，`git.head` 是当前提交。重命名同时保留旧路径和新路径。工作区改动合计最多 200 个文件，未解决冲突、基线不存在或缺共同历史时先处理 Git 状态。不要把这些错误当作没有改动。不能同时传 `--changed` 和 `--changed-since`。查看[分配到设备与报告对照](device-shards.md#按-git-基线缩小范围)。

## 在命令行中复核

从项目根目录运行，`$cli` 指向配套的 `bin/maestro.bat`。可用多次 `--suite` 和 `--changed`，路径相对于 `--root`。

```powershell
$cli = '.\.upstream\maestro\maestro-cli\build\install\maestro\bin\maestro.bat'
$json = & $cli --platform harmonyos harmonyos-impact `
  --root . `
  --suite examples/hmos-code-lab/flows/suite `
  --suite examples/hmos-code-lab/flows/recorded-suite `
  --changed examples/hmos-code-lab/flows/suite/common/find-below.yaml
$exitCode = $LASTEXITCODE
if ($exitCode -ne 0) { throw "请先核对影响分析结果 ($exitCode) $json" }
$report = $json | ConvertFrom-Json
$report.suites.entries | Where-Object affected | Select-Object file,recording,paths
```

普通、录屏两个 `01-components.yaml` 各有两条路径，分别经过 `common/button.yaml` 和 `common/dialog.yaml`。结果按套件和相对路径区分入口。省略 `--changed` 时列出全部入口。工作区配置自动发现，也可对单个目录显式传 `--config`。用 `--include-tags`、`--exclude-tags` 指定与执行时相同的筛选条件。

## 在 VS Code 的测试侧栏执行

载入套件后，打开 VS Code 的 **测试** 视图。项目按目录显示入口，右侧标出建议复测、按序执行、含录屏等信息。**运行全部测试** 包括载入的所有入口。想只跑几个入口，请选中这些入口再执行。出现以下情况时插件会要求重新选择或刷新。

- 存在套件配置、指定执行顺序或引用范围不确定时，仅支持运行整个套件。不会未经确认多跑其他入口。
- 其余套件可以在确认测试数据和前置条件独立后选取部分入口。同一个套件的多份文件按规划顺序交给一次 CLI 调用。多个套件按组串行，后续组沿用首组选择的设备。首组失败、取消、结果或释放未知后，后续组不执行。
- 修改相关文件会使清单失效。保存后点刷新。执行前会用当前 CLI 重新规划，对照原始范围。
- 点击测试侧栏的停止按钮或原面板的 **停止任务** 都会走同一条取消和收尾路径。状态未确认的入口不会显示通过。

## 复测上次失败

1. 选中原套件目录，执行 **HarmonyOS: 载入测试套件**。在录制面板点 **历史失败与复测**，或执行 **HarmonyOS: 查看历史失败并复测**。
2. 从当前工作区 `artifacts/recorder/replay-*` 最近 100 个任务中选择运行。选择失败入口，可打开执行时的 YAML 快照、截图和日志。已经修过的源码不会覆盖当时的错误行。
3. **核对当前版本并复测此入口** 只对已核实的断言失败开放。插件会检查运行和尝试编号、文件摘要、步骤轨迹、设备回执、进程退出码、清理状态和本次释放标记。取消、未开始、执行未知、缺少凭据和已重试通过的入口不能按普通失败复测。
4. 确认原设备已连接，应用和测试数据可从头执行。核对输入变化后，使用当前工作区的文件和参数重新执行完整入口。历史命令、环境变量和执行路径不作为新命令来源。若受套件配置或执行顺序约束，请回到原套件核对后完整运行。
5. 每次尝试保留自己的产物目录。`editor-exit.json` 记录 CLI 进程退出码，复测目录中的 `retest-of.json` 关联原尝试。首次结果保留，复测结果不改变首次通过率。老版本缺少退出码或交互释放凭据时，历史记录仅供核查。

## 在 CI 中读取结果

JSON 协议为 `maestro.harmonyos.impact`，`schemaVersion` 为 1。`changed`、`includeTags`、`excludeTags` 记录分析条件。每个套件分别返回 `suite`、`config`、`inputs`、`entries`、`status` 和 `reasons`。入口有 `file`、`ordered`、`recording`、`direct`、`affected`、`paths` 和 `truncated`。每条路径按调用方向列出 `from`、`line`、`to`、`kind`、`conditional`。位置缺失时行号为 null。

| 套件状态 | 进程退出码 | 处理方式 |
| --- | ---: | --- |
| `exact` | 0 | 在已声明的静态输入中查找 `affected`。没有命中只表示在本次范围内未找到引用 |
| `full` | 3 | 动态路径、配置变化、输入已移走或无法推断资源用途。整个套件列入建议，不能只取 `affected` |
| `blocked` | 1 | 必需输入缺失、循环引用或校验错误。先修复再检查 |
| `error` 或没有有效回执 | 2 | 调用参数、读取或分析失败。停止按清单筛选 |

混合结果按 `error`、`blocked`、`full`、`exact` 的优先级返回进程退出码。遇到空回执、异常退出或不兼容协议，不得当成空集。`inputs` 含加载时必须解析的文件，标签过滤掉的入口仍可贡献输入错误。条件分支保守计入，早先 `takeScreenshot` 生成的临时图片不算仓库基准。

每次最多 32 个套件、200 个改动路径，合计最多 4,096 个入口、8,192 条展示边，输出小于 4 MiB。单个入口最多展示 32 条引用路径，更多路径用 `truncated` 标记。读取或解析达到总上限时缩小套件范围后重新分析。不能静态推断 JavaScript 内部读文件、应用业务代码、未声明的共享状态或旧版本已移除的引用。涉及这些变化、全量验收或实际发版时，请保留完整套件。

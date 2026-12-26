# 修改子 Flow 后查看复测范围

在仓库中改动 `examples/component-collection/flows/common/home.yaml`，按钮、弹窗、输入、滚动和收起键盘 5 个用例会直接用到它。前 4 个用例各有一个录屏入口。只搜一遍文件名容易漏掉这 4 个间接调用。

使用本分支构建的 CLI 和 VSIX。影响分析只读文件，不执行 Flow、JavaScript 或设备命令，不要求安装 HDC。原有语法检查、整套回放和 CI 仍可独立使用。

## 在 VS Code 中定位调用方

1. 在资源管理器多选 `examples/component-collection/flows` 和 `examples/component-collection/recorded`，右键选 **HarmonyOS: 载入测试套件**。也可以在设置 `harmonyosRecorder.flowSuites` 中列出工作区相对路径。当前窗口手动载入的套件优先。
2. 右键 `flows/common/home.yaml`，选择 **HarmonyOS: 查看受影响的 Flow**。在 **Flow 引用与复测** 中展开入口、引用路径，点击源文件跳到调用所在行。标题显示所选目录的范围。
3. 工具栏可以刷新、对建议复测的 YAML 做批量语法检查，或导出新 JSON。未保存、已删除或分析时又修改的输入需要重新核对。导出不会覆盖既有文件。

同一入口有多条引用时只显示一项。含录屏的入口会标注。批量检查沿用 `check-syntax` 的能力，目录配置、断言基准和设备可用性仍分别用 `harmonyos-check` 和设备预检核对。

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

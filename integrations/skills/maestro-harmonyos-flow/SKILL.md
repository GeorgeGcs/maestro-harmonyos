---
name: maestro-harmonyos-flow
description: 为 HarmonyOS 应用编写、录制或回放 Maestro YAML，首次连接真机或模拟器，按设备控件树排查 ArkUI、Flutter、RNOH、uni-app x 和 ArkWeb 的选择器。已有失败归档要定位步骤时改用 maestro-harmonyos-triage。
---

# 从当前页面写出可验证的 Flow

先弄清用户要保持前台状态，还是从冷启动验证。用一个可撤销动作和一个能证明结果的断言起步。优先使用项目中已有样例及变量，测试数据用占位值。

## 选工具和设备

- 找到适配版 CLI。Windows 便携包下是 `cli/bin/maestro.bat`，源码目录是 `source`。独立 CLI 下是 `bin/maestro.bat`。源码仓库的 CLI 可能在 `.upstream/maestro/maestro-cli/build/install/maestro`。确认实际路径，避免误用 PATH 中的同名上游程序。
- `--version` 显示上游版本。记录发行标签或源码提交，另查实际支持的 `--platform harmonyos` 及帮助。先在本地检查语法，设备未连接时仍可进行。
- 连接后用 `hdc list targets` 对照序列号。若有多台设备，使用已经指定的目标。无从判断时先做离线检查。缺少应用、授权、解锁或前台状态不明时先报告阻塞，勿默认重装、清数据或接受协议。
- 在包含 `scripts` 的可信根目录执行 `node scripts/doctor.mjs --cli-dir $cliDir --device $device --app $bundle --json`。退出 0、1、2 分别表示范围内就绪、阻塞、未知。只传 `--cli-dir` 可做主机检查。多个启动入口时核对模块和 Ability。

## 选择控件

先取 `& $cli --platform harmonyos --device $device hierarchy`，或在 VS Code 执行「HarmonyOS: 打开流程录制」查看截图、树和匹配数。仅在目标页面有唯一可交互命中时点击。

| 页面 | 先试 | 注意 |
| --- | --- | --- |
| ArkUI、RNOH | 稳定 ID，再试文字或父子关系 | ID 和文字按正则匹配。字面值 `counter.add` 可写成 YAML 单引号内的 `'^counter\.add$'`，验证唯一性。 |
| Flutter、uni-app x | 真正出现在系统树里的语义文字、输入提示或 ID | 业务源码的 key、节点 id 未必透出。切换语言或状态后重新检查。 |
| ArkWeb、uni-app H5 | 可见原生节点，或已授权调试的页面用 `css:` | 按 `examples/arkweb-probe/README.md` 确认进程、页面、WebView、转发和遮挡。不能把 CSS 用在原生渲染界面上。 |
| Canvas、自绘界面 | 受控布局下使用相对坐标 | 记录窗口尺寸及缩放，配合变化断言或局部截图。用 `examples/visual-regression` 的流程单独审核基准。 |

## 跑一个最小样例

以下在 Windows 便携包根目录执行，用已安装的简体中文 ComponentCollection。`launchApp` 会停止并重新启动应用。要保留当前页面时，改选 `source/examples/component-collection/foreground` 中与页面匹配的用例，先核对起始断言。

```powershell
$cli = (Resolve-Path .\cli\bin\maestro.bat).Path
$flow = (Resolve-Path .\source\examples\component-collection\ci-smoke.yaml).Path
& $cli check-syntax $flow
if ($LASTEXITCODE -ne 0) { throw '请修正 Flow 语法' }
```

确认 `$device` 已指定并准备好后，继续执行。

```powershell
if (-not $device) { throw '请指定目标设备' }
$out = New-Item -ItemType Directory -Path ("run-" + [guid]::NewGuid())
& $cli --platform harmonyos --device $device test --format JUNIT `
  --output "$out/junit.xml" --test-output-dir "$out" $flow
$rc = $LASTEXITCODE
Get-ChildItem -LiteralPath $out.FullName -Recurse -File | Where-Object Extension -in '.xml','.png'
if ($rc -ne 0) { throw "回放退出码 $rc，保留 $out" }
```

自己的应用从 `examples/flows/smoke.yaml` 替换包名、起点、目标和结果。保存所有子 Flow。可能提交数据的点击设置 `retryTapIfNoChange: false`。用新页面、计数变化或明确状态证明结果，避免只断言操作前已经存在的文字。

交付 YAML、实际用过的命令、运行范围、退出码、断言及报告路径。区分仅语法通过、实际设备通过和缺少证据。一次样例结果只覆盖该框架的已测页面。

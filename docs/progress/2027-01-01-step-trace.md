# 一行 YAML 执行两次，怎样回到第二次点击前

用 [Command Lab](../../examples/command-lab/README.md) 的两张订单卡片验证。每张都有一个“查看”按钮。子 Flow 先选 B，再点“换序”。主文件连续调用两次子 Flow，最后断言“当前订单 B”并截图。[两个 YAML 文件](../workbench.md#回看操作前后画面)

测试在同一台 Windows 主机上完成。JDK 17，HarmonyOS 6.0.0.130、API 22 手机模拟器，1256 × 2760，简体中文。流程通过 HDC 操作，未开启录屏。以下时间只用于估计取证成本。

## 如何打开

在本地 Web 或 VS Code 工作台勾选「完整 Trace」，再运行 `double.yaml`。也可在 PowerShell 7 下直接使用源码版 CLI。把 `$device` 替换成实际设备，把相邻的 `double.yaml` 和 `swap.yaml` 放到仓库根目录下的 `cases` 目录中。

```powershell
$device = '127.0.0.1:5555'
$env:MAESTRO_HARMONYOS_ABILITY = 'EntryAbility'
$cli = (Resolve-Path .\.upstream\maestro\maestro-cli\build\install\maestro).Path
$run = [guid]::NewGuid().ToString()
$attempt = [guid]::NewGuid().ToString()
$out = Join-Path $env:TEMP "maestro-trace-$run"
& "$cli/bin/maestro.bat" --platform harmonyos --device $device test `
  --harmonyos-agent-output "$out/agent" --harmonyos-step-trace `
  --harmonyos-run-id $run --harmonyos-attempt-id $attempt `
  --debug-output "$out/log" -- ./cases/double.yaml
$exitCode = $LASTEXITCODE
$record = "$out/agent/runs/$run/$attempt"
node scripts/export-run-evidence.mjs --attempt $record --output "$out/report.html"
if ($LASTEXITCODE) { throw "请核对 $record 的结果与证据清单" }
if ($exitCode) { throw "用例退出码为 $exitCode，详情见 $out/report.html" }
```

关闭开关时不额外采集成功步骤的布局。调试界面的实时预览、失败现场和 YAML 指定的 `takeScreenshot` 仍按各自的规则工作。直接运行 CLI 可以导出 HTML，工作台的历史列表只读取本项目 `artifacts/recorder` 下的工作台运行。

## 怎样核对

| 检查 | 观察 |
|---|---|
| 顺序 | 报告列出 10 步，包括循环和 2 次子 Flow 调用。7 个可见叶子步骤各有一对画面和控件树，另有 1 张 YAML 显式保存的截图。 |
| 重名控件 | 第 5 步和第 8 步都执行 `swap.yaml` 第 8 行。第一次换序时，`orderCardB / order.open` 的左边界从 660 变为 373，纵坐标仍为 1905。换到另一张图，选中框仍跟随 B。第二次换序后 B 回到右侧。 |
| 历史回看 | 选中步骤、切换画面、点图查节点、按 `swap.yaml` 搜索、翻到相邻步骤，再退出。运行目录数量与打开前相同。 |
| 重新调试 | 选择第 8 步后先取消一次，再确认。先前通过的记录有 4 个点击回执。重新调试停在第二次调用的第 8 行，停止后有 3 个点击回执，状态为 `cancelled`，会话已释放。 |
| 离线报告 | 断网打开 HTML，悬停在订单 B 的记录上，检查选中框位于对应截图内。浏览器没有请求外部资源。将视口改为 390 像素宽，页面无横向溢出。 |

在同一份命令行用例上，普通模式用时 27 秒，完整 Trace 用时 58 秒，各执行一次。两次都通过并释放设备。完整 Trace 会在操作前后读取布局并截屏，适合排查重现困难的问题。[三批性能对照](2027-01-01-local-replay/README.md)未启用这项诊断。

## 调试中遇到的启动问题

用打包后的 VSIX 在两个样例之间切换时，遇到过一次 `aa start` 返回成功、目标应用却没有取得焦点的情况。12 秒内有 36 次查询明确显示目标不在前台，另有一次查询超时。日志里 `reactivated=false`。当时的驱动把第 6 秒同时作为首次检查的截止时间和再次激活应用的决策点。查询一旦在这里超时，即使后面确认焦点仍属于其他应用，驱动也可能一直等到总超时。

主机测试复现了“查询超时，随后多次确认未取得焦点”却没有再次激活的问题。修改后，普通无参数启动在过半后收到新的明确否定结果、且仍有时间时，最多再激活一次。查询失败或超时本身不会触发激活。仍需连续两次确认目标取得焦点。首次启动未进入前台的原因，现有日志无法确定。

修复后用打包的 VSIX 重做录制、回放、故意失败、断点和停止操作。逐份核对 5 次运行，其中 2 次通过、1 次命中预设的失败断言、2 次按要求停止，设备都已释放。另在 VS Code 和本地 Web 分别核对了重名订单和历史回看。超时后再次激活的分支由主机注入故障验证。

## 读图的限制

- 画面和布局分别采集。若页面在间隔内发生变化，框的位置可能滞后。依据设备返回的控件 ID 和唯一容器配对，不根据两张图片的相似程度猜测身份。
- 只给步骤、源码、时间、阶段、文件摘要和尺寸都能对上的图片叠加位置。无法配对的节点不推断位置变化。完整的图和树在原始证据目录中，HTML 只保留图片、节点摘要和必要的对照信息。
- 本地 Trace 不提供业务数据回滚。重新调试会重新派发目标之前的操作。不要在生产账号上直接重放会下单、转账或发消息的用例。分享报告前检查截图、日志和 YAML 摘录。

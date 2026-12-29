# “支付成功”还在，图标少了一半

[示例页](Index.ets)用两个矩形画了一个白色对勾。点“模拟图标裁切”后，图标外层的可见宽度从 42 vp 缩到 18 vp。状态区域的尺寸、控件 ID 和“支付成功”四个字都没有变化。再点一次按钮即可还原。页面只展示示例订单，没有支付、登录或网络请求。

[compare.yaml](compare.yaml) 第 3 行检查文字，第 4 行开始比图。`cropOn` 把范围限制在 `receipt.status` 对应的 220 × 70 vp 区域。金额、系统时间和下方按钮不参与比对。这样可以用同一份 Flow 检查正常、裁切和恢复三种状态。

## 一次实测

HarmonyOS 6.0.0（API 22）模拟器，分辨率 1256 × 2760，密度 560 dpi。中文、浅色、默认字号。以下三张图片来自同一次失败记录，尺寸都是 770 × 245 像素。右图白色部分是有差异的像素。

| 已审阅的基准图 | 裁切后的实测图 | 差异图 |
| --- | --- | --- |
| ![完整对勾](approved/status.png) | ![右侧被裁掉的对勾](observed/actual.png) | ![白色区域集中在被裁掉的右侧](observed/diff.png) |

这次文字检查通过，图像匹配度为 **95.07%**。第 4 行的阈值为 99%，CLI 退出码为 1，JUnit 记录 1 项断言失败。恢复完整图标后，同一份 YAML 和基准图再次通过。VS Code 与鸿测按失败步骤读到的三份图片逐一核对过 SHA-256。

看失败结果时先分清两种情况。`threshold not met` 表示已经取得画面并完成比对。`ScreenCap failed: Failed to get display pixelMap` 表示设备端取图失败，这一次没有得到可比较的画面。即使后续诊断能补到截图，也不能据此认定原步骤通过。

## 准备页面

在 DevEco Studio 的空白 Stage 工程中，把 [Index.ets](Index.ets) 放到 `entry/src/main/ets/pages/Index.ets`，确认首页指向 `pages/Index`。设置包名为 `org.harmonypanda.maestro.receipt`，或把下面四个 YAML 的 `appId` 一起改成自己的包名。在测试设备安装这个应用。CLI 可从包信息读取唯一入口，若环境变量指定了其他应用的 Ability，先改为本工程实际的 Ability。

以下命令从仓库根目录用 PowerShell 运行，替换 CLI 路径和设备标识。全程保持相同的主题、语言、分辨率、密度和字体缩放。

```powershell
$cli = 'C:\tools\maestro\bin\maestro.bat'
$device = 'YOUR_DEVICE_ID'
$sample = 'examples/visual-regression/receipt'
$out = Join-Path (Get-Location) ('artifacts/receipt-' + [guid]::NewGuid().ToString('N'))
function Invoke-ReceiptFlow([string]$case, [string]$label, [int]$expected = 0) {
    & $cli --platform harmonyos --device $device test --test-output-dir "$out/$label" "$sample/$case.yaml"
    if ($LASTEXITCODE -ne $expected) { throw "$label 执行结果与预期不符" }
}
Invoke-ReceiptFlow capture initial
Get-ChildItem "$out/initial" -Recurse -Filter status.png
```

[capture.yaml](capture.yaml) 重新启动应用，等页面显示完整对勾后保存 `status.png`。人工确认本次截图正确，再选用相同显示环境下认可的 `approved/status.png`。在其他屏幕上验证时，把示例目录复制到工作区，令 `$sample` 指向副本，在副本里放入自己审核通过的同名图片。不要用一次失败的实测图自动替换基准。

## 连续执行三次比对

保持应用在前台。只有首次采图会重启应用。将整个目录作为套件运行会打乱前后依赖。

```powershell
Invoke-ReceiptFlow compare normal
Invoke-ReceiptFlow clip change
Invoke-ReceiptFlow compare clipped 1
Invoke-ReceiptFlow restore repair
Invoke-ReceiptFlow compare restored
```

| 检查时机 | 文字断言 | 图像断言 |
| --- | --- | --- |
| 启动后 | 通过 | 达到 99% 阈值 |
| [裁切图标](clip.yaml)后 | 通过 | 第 4 行失败，有基准图、实测图和差异图 |
| [恢复图标](restore.yaml)后 | 通过 | 再次达到 99% 阈值 |

负例只接受第 4 行因图像不匹配而失败。退出码同为 1 时，缺图、尺寸错误、应用不在前台或会话未正常释放都需要单独排查。按[视觉断言说明](../../../docs/flow-check.md#一次视觉回归)检查三张图片，差异应集中在状态图标上。阈值只适用于这个样例，业务项目应[先做校准](../../../docs/visual-calibration.md)。

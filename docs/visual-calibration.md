# 怎样为一处视觉断言选择阈值

切换 ComponentCollection 的页签后，“组件”仍在原位，蓝色变成灰色。两台设备上都找得到同一个控件，默认 95% 却只有模拟器能检出这次变化。

| 同一设备内对照 | 裁剪尺寸 | 变化像素 | 匹配率（显示值） | 阈值 95% | 阈值 99% |
| --- | ---: | ---: | ---: | --- | --- |
| API 22 模拟器 | 314 × 181 | 4,390 | 92.28% | 检出 | 检出 |
| API 26 平板 | 700 × 108 | 1,650 | 97.82% | 漏检 | 检出 |

表中每行有自己的基准图。平板的留白更多，变化像素占比更小。只看这次切换，阈值必须严格大于平板变更图的实际匹配率 97.8174603174603% 才会检出。能否使用 99%，还要看同一设备多次正常运行时的匹配率。[平板历史对照](progress/2026-12-23-flow-check-visual.md#平板阈值对照)

校准功能随 [v0.2.2](releases/0.2.2.md#附件与安装) 提供。命令行只需 CLI，在编辑器中使用时请同时安装配套的 VSIX。校准只读本地文件。分析时无需连接设备，也不会覆盖基准、修改用例或执行测试。

## 准备同一环境的样本

沿用[页签裁剪用例](../examples/visual-regression/README.md)。固定设备、显示缩放、语言、主题和应用版本，使用相同的 `cropOn`。在工作区内准备下列文件，名称可以自行修改。

- `approved.png` 保存已经确认的预期画面。
- `normal/first.png` 和 `normal/restored.png` 分别保存新一轮进入页面和切回原页签后的画面。建议多采几次，覆盖允许的波动。
- `changed/other-tab.png` 保存切到另一页签后的画面。应当检出的其他变化也可以一起加入。

同一张图换个名字只能验证零差异，不能证明正常状态稳定。同尺寸也可能来自不同设备，工具无法从图片判断来源，请分组校准。

## 在 VS Code 中试算

1. 打开录制面板，点 **校准视觉断言阈值**，或从命令面板运行 **HarmonyOS: 校准视觉断言阈值**。
2. 依次选择基准图、应该通过的正常样本和应该检出的变更样本。后两组分别可以多选。输入当前 `thresholdPercentage`，默认 95。
3. 查看各张图的匹配率、变化像素和判定结果。展开 **查看差异**，白色像素是被计为变化的区域。正常样本被挡下属于误报，变更样本通过属于漏检。
4. 在结果页调整阈值试算。只重新判断本次测得的数值，不重新读图。换图后需要再次校准。决定采用某个阈值时，手动改对应的 YAML，再用实际 Flow 复核。

## 在命令行复核

在存放上述样本的目录执行。`$cli` 指向配套的 `maestro.bat` 或 `maestro`。

```powershell
& $cli --platform harmonyos harmonyos-calibrate --root . `
  --baseline approved.png --normal normal/first.png --normal normal/restored.png `
  --changed changed/other-tab.png --threshold 95
```

每个 `--normal`、`--changed` 只接一个文件，可重复使用。加 `--diffs` 后，各样本的 `maskPng` 是 Base64 编码的黑白 PNG。默认不输出图片内容。两种方式都使用 `assertScreenshot` 的颜色容差、变化像素和比较规则。

例如正常样本最低匹配率为 95%，已知变化最高匹配率为 90%。当前阈值 95% 恰好能区分，改成 90% 则会漏检。返回结果中的相关字段如下。

```json
{
  "threshold": 95,
  "range": { "lowerExclusive": 90, "upperInclusive": 95 },
  "currentSeparates": true
}
```

匹配率大于或等于阈值时，断言通过。可用区间需要同时满足 **变更样本最高匹配率 < 阈值 ≤ 正常样本最低匹配率**。计算用原始数值，避免将相近但不同的百分比四舍五入成同一个数。两组相交或端点相等时 `range` 为 `null`。此时可以把 `cropOn` 缩到具体控件，固定动画时机，或者增加文字、选中态等业务断言。

**退出码 0 表示分析完成。** 自动化程序还应检查 `protocol = maestro.harmonyos.calibration`、`schemaVersion = 1` 和 `currentSeparates`。参数、路径、图片或尺寸错误返回 2，不产生部分成功的报告。遇到其他退出码或旧版 CLI 无法识别命令时，请停止使用这份结果。

## 只比较图标

新版源码构建的 CLI 可以在 `cropOn` 裁剪后再指定像素范围。这里用同一台 API 22 模拟器上采集的 3 张 314 × 181 PNG 复算。可从仓库根目录直接执行下面的命令。

```powershell
$dir = 'examples/visual-regression/regions'
& $cli --platform harmonyos harmonyos-calibrate --root $dir `
  --baseline approved.png --normal unchanged.png --changed changed.png `
  --regions --diffs --threshold 99
```

| [基准图](../examples/visual-regression/regions/approved.png) | [正常样本](../examples/visual-regression/regions/unchanged.png) | [切换页签](../examples/visual-regression/regions/changed.png) |
|---|---|---|
| ![选中的组件页签](../examples/visual-regression/regions/approved.png) | ![再次读取同一个页签](../examples/visual-regression/regions/unchanged.png) | ![失去选中状态的页签](../examples/visual-regression/regions/changed.png) |
| 比较 7,600 像素 | 0 个差异，匹配 100% | 3,482 个差异，匹配 54.18% |

[区域文件](../examples/visual-regression/regions/approved.png.regions.json)的坐标以裁剪图左上角为原点，单位为像素。`include` 选择宽 95、高 144 的矩形，`ignore` 去掉下方高 64 的文字区域。剩下 95 × 80 像素作为分母。被排除的像素不参与分子或分母，也不点亮差异图。换设备或改变裁剪范围后需要重新选区。

给自己的基准图生成同样的区域文件时，使用仓库内的 Node 脚本。以下命令假设当前目录有一张尚未配置区域的 `approved.png`。

```powershell
node scripts/visual-regions.mjs --image approved.png --include 110,20,95,144 --ignore 110,100,95,64
```

- 每个矩形按 `x,y,宽,高` 填写。省略 `--include` 时选取整张图，`--ignore` 最多 32 个，排除区域必须在选区内。选区不可为空。
- 脚本创建 `approved.png.regions.json`，保留基准图片的 SHA-256。它不会覆盖已有文件。变更基准后请重新审阅选区。提交用例时把 PNG 和区域文件一并提交。
- `--regions` 仅用于本次离线校准。执行 `harmonyos-check` 或 `test` 前，设置 `$env:MAESTRO_HARMONYOS_VISUAL_REGIONS = 'required'`。这会要求这次运行里每个 `assertScreenshot` 的基准图都有对应文件。VS Code 的校准入口会读取编辑器进程启动时继承的同名变量。CLI 校准同样会读取此变量，也可单独传 `--regions`。
- 保留原有的 `assertScreenshot` 和 `thresholdPercentage`。匹配时验证图像尺寸、摘要和范围。配置缺失、图片已替换、坐标越界或没有剩余像素都会报错。只在需要的进程启用，结束后设为 `off` 恢复整图比较。离线查看 `comparedPixels` 和 `regionsSha256` 可核对计算口径。

## 输入限制

- 图片必须是工作区 `--root` 内不同的静态 PNG 文件。两组各至少 1 张，共不超过 16 张，不含基准。尺寸不符会列出两组宽高，不缩放。
- 单图最多 32 MiB、每边最多 16,384 像素、总像素最多 16,777,216。每通道 16 位时上限为 8,388,608 像素。整次分析含基准在内最多 128 MiB、67,108,864 像素。
- 差异图合计最多 8 MiB（Base64 编码前）。超限可以减少样本或用 CLI 去掉 `--diffs`。分批分析时，应重新核对所有批次的上下界。

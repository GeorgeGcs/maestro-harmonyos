# 文档图片来源

## 录制、调试和失败报告

[操作录制](workbench-recorder.jpg)、[断点暂停](workbench-debug.jpg)、[深色界面](workbench-debug-dark.jpg)和[失败步骤](workbench-failure.jpg)截自 2026 年 12 月 30 日的本地 Web 工作台。窗口为 1280 × 720，左侧运行的是 HarmonyOS API 22 模拟器上的 [ComponentCollection](../../examples/component-collection/README.md)。录制图展示点击后系统建议检查的文字，调试图展示执行点击前的状态。失败图来自刻意省略点击的独立用例。图片按原始字节保留。[测试过程](../progress/2026-12-30-workbench.md)

[只读失败现场](workbench-review.jpg)于 2027 年 1 月 1 日截自同一应用的 API 22 模拟器。使用打包后解压的插件启动本地 Web 工作台，1280 × 720。运行[缺少页面跳转的四步用例](../workbench.md#对照失败现场)，选中第 4 步，在设备释放后打开回看。左上显示的是本机模拟器的回环地址。保留浏览器截图原始字节。

[同名订单换序](workbench-step-trace.png)于 2027 年 1 月 1 日截自本地 Web 工作台，窗口为 1536 × 960。用打包后的插件在 API 22 模拟器上运行 [Command Lab](../../examples/command-lab/README.md)。订单 B 换到左侧后，选中第 5 步的 `orderCardB / order.open`，左侧高亮的是这张订单里的“查看”。图中保留本机回环地址，未改动截图。[用例和回看结果](../progress/2027-01-01-step-trace.md)

## 两台模拟器并行回放

[首页动图](component-collection-parallel.gif)录于 2026 年 12 月 29 日。两台鸿蒙模拟器分担 ComponentCollection 的不同 Flow。左侧可见[滚动和输入](../../examples/component-collection/flows/04-scroll.yaml)，右侧可见[弹窗交互](../../examples/component-collection/flows/02-dialogs.yaml)。片段长约 26 秒，展示的是一批测试中的部分操作。

## 多设备回归的两份报告

[分担用例](shard-review.png)来自同一组五条 ComponentCollection 用例。单设备 74.126 秒，双设备 47.994 秒，对应[计时记录](../progress/2026-12-27-device-shards.csv)中的第 11 批和第 1 批。图中用时按秒保留两位小数。

[断言失败](shard-failure.png)来自独立的故障测试。两台设备各执行一个入口，第二台查找刻意设成不存在的目标 ID。页面选中了“新增失败”，展开第 7 行的等待操作。两张图片均为用 `scripts/shard-report.mjs --verify-evidence` 生成的本机 HTML 页面截图，取自 1366 像素宽的浏览器窗口。[验证方法](../progress/2026-12-27-device-shards.md)

## 运行报告中的步骤导航

`run-navigation.png` 截自 v0.2.0 的离线 HTML 报告。使用 [2026 年 12 月 23 日 API 26 平板断连测试](../progress/2026-12-23-rpc-disconnect.md)的原始证据重新导出，在 Edge 中截取步骤导航区域。耗时和次数沿用当时的记录。

## HMOS 代码工坊实测截图

`hmos-code-lab-input-tablet.png` 与 `hmos-code-lab-dialog-tablet.png` 来自 2026-11-03 平板测试的 `takeScreenshot` 步骤，分别记录输入 `maestro-hmos` 和系统弹窗展开时的页面。图片按原字节复制，没有裁剪或修改。

应用源码来自 [HMOS 代码工坊](https://atomgit.com/HarmonyOS_Samples/sample_in_harmonyos)固定提交 `7aa95cac4eca15e39fc6638cdf1de7db6fb70ad6`，使用本仓的前台常亮补丁。上游许可证保存在 [examples/hmos-code-lab/LICENSE](../../examples/hmos-code-lab/LICENSE)，运行条件及结果见[测试记录](../progress/2026-11-03-hmos.md)。

## ComponentCollection 页签的视觉比对

`flow-check/expected.png`、`flow-check/actual.png` 和 `flow-check/diff.png` 均来自 2026 年 12 月 23 日 API 22 模拟器上的同一次 `assertScreenshot` 失败。前两张由 `cropOn` 取出 `tabBar0` 的区域，第三张由比对程序生成。三张均按运行产物的原始字节保存，见[复现步骤和测量结果](../progress/2026-12-23-flow-check-visual.md)。

## ComponentCollection 上游配图

下列两张原始配图来自 ComponentCollection 上游项目，用于说明测试页面。实际运行结果见 [ComponentCollection 记录](../../examples/component-collection/README.md#单机开发预跑)。

| 本目录文件 | 上游文件 |
| --- | --- |
| `component-collection-button.png` | `screenshots/devices/button.png` |
| `component-collection-warning-popup.png` | `screenshots/devices/warning_popup.png` |

两张图均与本地参考源码中的原图逐字节一致。参考副本的提交号 `38a78a4aedfbf332ecc5da768b55d28d416474f0` 已与官方仓库核对。 [官方固定提交](https://atomgit.com/HarmonyOS_Samples/component-collection/commit/38a78a4aedfbf332ecc5da768b55d28d416474f0) · [示例说明](../../examples/component-collection/README.md)

原项目版权声明为 `Copyright (c) 2023 Huawei Device Co., Ltd. All rights reserved.`，采用 Apache License 2.0。本目录保留原文 [LICENSE](LICENSE)。

按钮图展示按钮类型、状态效果及自定义样式；弹窗图展示 AlertDialog 示例页上的入口和设置，图中未展开弹窗。实际测试流程见 [ComponentCollection 用例](../../examples/component-collection/README.md)。

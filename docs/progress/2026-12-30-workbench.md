# VS Code 和本地 Web 工作台的模拟器对照

2026 年 12 月 30 日在 Windows 上用同一台 HarmonyOS API 22 模拟器，分别从打包后的 VS Code 扩展和本机浏览器控制 ComponentCollection。应用包名 `ohos.samples.componentcollection`，入口 `MainAbility`。本轮验证录制、调试、失败定位和会话交接，不做速度或长期稳定性评估。

- 工具为 JDK 17.0.13、Node.js 24.14.0、VS Code 1.146.0。配套 CLI 的构建源码树与源码仓 `2b98963a7eae` 一致。扩展基于适配仓 `a2f7ad3bdee8` 加本分支工作台改动。没有发布新版本。
- VS Code 在隔离的 Extension Host 中加载从 VSIX 解压的扩展。测试脚本代选设备、包名和文件，驱动真实 Webview 按钮，录制桥接、CLI、调试器和设备都实际运行。
- 浏览器打开一次性地址，通过页面操作。主对照后修正了刷新画面时误显示“连接设备”的提示。最终打包版又从浏览器启动配套样例、连接并操作模拟器，复核了刷新提示和双向互斥。
- [操作步骤与实图](../workbench.md) · [入口 Flow](../../examples/component-collection/workbench/debug.yaml) · [子 Flow](../../examples/component-collection/workbench/child.yaml)

## 四种运行结果

| 用例 | VS Code | 浏览器 | 核对内容 |
| --- | --- | --- | --- |
| 录制三步并回放 | 通过，23.162 秒 | 通过，24.689 秒 | 点 `tabBar3`、检查「弹窗」、点 `tabBar0`，均回到首页 |
| 故意漏掉一次点击 | 按预期失败 | 按预期失败 | 第 4 步、第 8 行的 `extendedWaitUntil`，报告显示对应截图和等待原因 |
| 单步进入子 Flow | 通过 | 通过 | 命中 `child.yaml:5`，上层为 `debug.yaml:8`，跳出后停在主文件第 9 行 |
| 在入口暂停时停止 | 已停止 | 已停止 | VS Code 再次启动调试，浏览器从报告重跑。均停在第 6 行，尚未启动应用 |

计时只取对应 `result.json` 的 `endedAt - startedAt`，不包含录制和选设备时间。调试时会等待操作者，故未列耗时。两端分别生成的三步 YAML 和各自运行目录的 `flow.yaml` 均为 214 字节，SHA-256 均为 `dc6d149652c8fb4049e65b5faf00a4202ec05694f448e9bbbd59a5b2e2d0b5e6`。两份调试用例和预期失败文件在两端也分别逐字节一致。

8 次运行各有独立的结果记录。4 次 `passed`、2 次 `failed`、2 次 `cancelled`。两条失败来自刻意构造的缺失目标。8 份 `cleanup.state` 都是 `complete`，错误数组为空，逐一核对了相应尝试的空文件 `<attemptId>.released`。6 次执行到用例结果的运行各有一份 JUnit，内容分别与结果相符。两次在入口停止没有 JUnit，未计入通过数。

## 调试和失败证据

主文件第 7 行把 `output.count` 设为 1。暂停时可看到 `CITY` 和该标量，示例中的密码字段在代码区与变量区均被遮盖。点击调用栈可往返核对父子文件，设备停留在执行点击之前的页面。另用 VS Code 原生调试器验证了主动暂停、单步、断点、跳出、正常结束与再次启动后终止。

浏览器在失败步骤切换「执行前」与「失败时」，导出 HTML 并确认下载完成。导出文件含本机路径和测试内容，未纳入仓库。原始的 [失败报告截图](../images/workbench-failure.jpg) 记录了等待的文字、命令、源码和当时的设备画面。

## 设备互斥和异常退出

1. VS Code 运行期间，浏览器显示「忙碌」。切换页签、更换入口后仍不能连接、运行或调试。离线检查合法文件通过，也能定位故意写错的文件第 3 行。
2. VS Code 释放后，浏览器点「刷新设备」恢复可用，直接运行 `debug.yaml` 通过。此后连接浏览器录制，VS Code 再次尝试连接同一台模拟器，得到 `busy`，未进入应用选择，浏览器仍能执行点击。
3. 另一次在入口暂停时直接关闭测试标签页，CLI 按取消收尾。最终在浏览器录制连接期间关闭标签页，服务以 0 退出。再从 CLI 的设备发现接口查询，状态为 `available`。最后只关闭本轮启动的模拟器，确认设备离线且端口释放。以上附加检查不计入表中 8 次。

## 主机验证和实现位置

`packages/vscode` 下的 `npm test` 通过 194 项，解压后的 VSIX 离线检查通过 10 项。用配套 CLI 运行 `scripts/check-flow-syntax.mjs` 检查 `examples` 中的 66 份 YAML，失败、不可读和诊断条目均为 0。设备检查使用 [扩展测试入口](../../packages/vscode/README.md#开发与验证) 的 `--device-workbench`、`--device-debug` 和 `--device-busy`。

[工作台页面](../../packages/vscode/src/workbench-page.ts)和[状态转换](../../packages/vscode/src/workbench.ts)由两个入口共用。VS Code 用 Webview 消息和原生调试协议，本地 Web 用[单会话服务](../../packages/vscode/src/web-server.ts)和[浏览器会话](../../packages/vscode/src/web-session.ts)。录制走 `RecorderSession`，回放走 `InteractiveRun`，暂停和断点由 `FlowDebug` 控制。两个入口共用 CLI 的设备占用和释放凭据。

验证范围限于这台模拟器、示例应用和本机浏览器。浏览器入口不提供远程控制，也未验证其他浏览器或触摸硬件。

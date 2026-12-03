# 命令行、CI 与录制辅助的验证证据

更新日期：2026-11-05。这里把可执行入口、已完成的验证和保留产物对应起来。各次结果保留原日期、版本和范围，主机测试、真机运行与 CI 服务平台联调分别记录。

| 能力要求 | 当前响应 | 已有证据 |
| --- | --- | --- |
| 单命令批量执行 | CLI 接受 Flow 目录，运行器保留原退出码 | ComponentCollection 四条 Flow 在一次 CLI 调用、同一设备会话中 **4/4 通过**，退出码 0，清理完成，见[同会话批次](progress/2026-11-01.md#同会话录屏批次) |
| 标准报告输出 | 保留 Maestro 原生 JUnit、结果、步骤与证据索引；CI 另输出执行及质量记录 | 两条真机 Flow 的原生 JUnit 为 **2 tests / 0 failures**；CLI 与 CI 入口均退出 0，见[固定输入与场景核验](progress/2026-10-30-followup.md#通用-ci-的固定输入与场景核验) |
| 可接入 CI/CD | 提供无交互的 PowerShell 入口、退出码、固定输入核验、设备占用及独立归档入口；本机连接真机验证通过 | 成功、预期断言失败、超时停止及恢复已有记录；成功批次归档 **40 文件、0 问题**，见[CI 归档记录](progress/2026-10-30-followup.md#ci-执行证据归档)。Jenkins 已从 Gitee 触发并归档 API 22 模拟器作业，见[作业记录](ci.md#gitee-和-jenkins-验证记录) |
| VSCode 语法高亮及操作录制辅助 | 复用 VSCode YAML 高亮，提供片段；截图或控件树点选后执行动作、生成标准 YAML、保存并交给 CLI 回放 | 真实面板完成 **8 步**录制、逐字一致的 YAML 保存和回放，见[真机结果](progress/2026-10-29.md#真机结果)；另有交付版[两步保存回放](progress/2026-11-04-delivery.md#最终-vsix-的真实回放) |

## 批量执行与报告

ComponentCollection 的按钮、弹窗、输入和滚动 Flow 曾在同一 CLI 会话内运行，4/4 通过、未添加自动重试，进程退出 0、`cleanup=complete`。该批还核对了 111 个步骤和 25 份引用文件。它证明目录批量执行及收尾链路可用，属于一次批量验证，不与后续 20 轮统计混算。

[v0.1.5 发行包](releases/0.1.5.md)曾在 API 22 模拟器同一会话执行五条 ComponentCollection Flow，5/5 通过，用时 3 分 41 秒。

2026-12-03，从 SHA-256 为 `c863ed57d039edf21ee005f55abd0278928e5d5b0080e266174ddffe421a6bae` 的发行 CLI 解压后，向 API 26 的 MRDI-W00 平板传入同一 Flow 目录。原生 JUnit 为 **5 tests / 1 failure**，用时 377.697 秒。按钮、弹窗、滚动、收键盘通过。输入 Flow 在 `launchApp` 等待应用取焦时报告 `DEVICE_COMMAND_FAILED`，尚未执行文本输入。两次 APP_START 均返回 0；两段等待内共六次 SERVICE_QUERY 超时（一次读 stdout、五次等待退出）。失败后另取的布局显示 MainAbility 已有焦点，无法据此断定等待期间是否失焦、锁屏或被其他应用遮挡。CLI 返回 1，第一次结果保留；`cleanup.state=complete`、错误列表为空，设备记录为 `clean`。这次同时检验了目录继续执行、汇总失败以及设备释放。

同日，在原平板上用修复候选 CLI 复跑相同的 5 条 Flow。派发前核对了 7 个文件。按钮、弹窗、输入、滚动、收键盘全部通过，JUnit 为 **5/5**，用时 **385.260 秒**，其中输入 Flow 为 69.291 秒。原生结果为 `passed`，清理为 `complete`。本次 JUnit 的 SHA-256 为 `2f25a1acfc55dab91fb0dead4f285b6d0c9f0c118d64d958c4638d8a5c4af2d6`。候选源码 `6fe6199f` 与源码稳定分支 `e9ca35db` 的完整树相同。窗口查询持续超时、明确发现其他前台、目标焦点恢复等分支另外用可控夹具核验。[应用启动修复与复核](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/issues/53)

HMOS 完整套件另有固定版本 **20/20 轮首次通过**，每轮包含三个场景及回程导航，全部正常清理、无人工干预。该批关闭视频录屏；对应单轮的 JUnit 为 SUCCESS、0 failures，见[单轮与完整套件记录](progress/2026-11-05-hdc-cleanup.md)。

以下是 10 月 30 日两条 Flow 批次中原始记录的字段摘录。省略设备标识、路径和运行编号，未修改这些结果值：

| 原始产物 | 已核对的值 |
| --- | --- |
| `junit.xml` | `tests=2`、`failures=0`，两个 `testcase` 均为 `SUCCESS` |
| runner 控制记录 | `phase=exited`、`processExitCode=0`、`wrapperExitCode=0`，stdout/stderr 均收集完整 |
| `ci-result.json` | `execution=passed`、`state=released`、`wrapperExitCode=0` |
| `ci-quality.json` | `status=passed`、`execution=passed`、`cleanup.state=complete`、清理错误为空 |
| `archive-manifest.json` | `status=complete`，40 个文件，`issues=[]` |

此批使用当时已安装 CLI 的观察指纹，不能据此宣称完成了当前发行版的隔离构建。当前发布文件的构建、完整文件清单及自测单独见 [v0.1.1 交付说明](releases/0.1.1.md)。本仓的基础报告为 Maestro/JUnit 与结构化结果；上层鸿测提供的 HTML 报告按[鸿测 Agent](https://atomgit.com/HarmonyPandaWorkshop/hongce-agent)的验证记录分别说明。

## CI/CD 接入

可直接使用的公开入口：

- [套件清单模板](../examples/ci/suite.example.json)：声明应用、Flow 目录、顶层场景、参数名和构建记录。
- [执行入口](../scripts/ci/run-device-suite.ps1)：固定输入，执行 CLI，核对 JUnit、结果与设备释放，返回真实退出码。
- [归档入口](../scripts/ci/collect-artifacts.mjs)：按本次运行的明确引用收集报告、日志和证据，生成 `archive-manifest.json`。
- [接入说明](ci.md)：Windows runner 环境、共享设备状态目录、时间预算、异常核销及独立归档步骤。

真实设备上的成功、失败和超时路径均有记录。预期断言失败返回非零，已确认清理时可释放设备；强制停止后无法确认终态则保留 unknown、阻止接管，取得有效恢复凭据后才核销占用。另有开启视频策略的本机真机联动：原执行、视频质量检查、CI 入口及 44 文件归档均通过，见[带视频的 CI 记录](progress/2026-10-30-followup.md#带视频的通用-ci-真机联动)。

Jenkins 第 6 次作业由 Gitee 轮询触发，框架提交为 `8e34d4b7a24d7afec8a8cf7614ce055c052f9f46`。该作业从干净源码构建、启动并安装应用，在 API 22 模拟器跑一条冒烟 Flow，归档了 JUnit 和截图，最终确认会话释放、模拟器退出及端口关闭。12 月 3 日在独立 Jenkins 2.580.2 上触发测试作业，等 Windows 子进程写入模拟预约后经平台取消。作业终态为 ABORTED，归档接口能读回取消后的报告和原预约，执行子进程已结束。这次取消发生在模拟预约正在使用时。同日还用 v0.1.5 在 API 26 平板执行真实 Jenkins 作业，设备释放后平台取消，最终 `ABORTED`，五件归档文件均从作业接口读回并核对摘要。真机操作执行中遭强停和宿主断电仍未实测。接入时应为清理和独立归档预留时间。[平台验证及硬停行为](ci.md#gitee-和-jenkins-验证记录)

## VSCode 录制、保存与回放

| 记录 | 实际执行范围 | 结果 |
| --- | --- | --- |
| [10 月 29 日真实 Webview](progress/2026-10-29.md#真机结果) | 启动、断言、截图点选输入框、输入、内容断言、返回、滑动、截图，共 8 步 | 保存文件与面板生成 YAML 逐字一致；CLI 回放退出 0，设备锁释放，录制步骤保留 |
| [10 月 30 日实装扩展](progress/2026-10-30-followup.md#实际录制面板的保存与回放) | 实际鼠标键盘操作面板、从控件树选目标、保存对话框写出三步 YAML、点击回放 | 原 CLI 退出 0；录制与回放会话均正常清理 |
| [11 月 4 日交付版](progress/2026-11-04-delivery.md#最终-vsix-的真实回放) | `728859cb` CLI 与同版 VSIX：可见断言、截图两步，保存并回放 | 未使用重试，录制与回放会话均为 clean |
| [v0.1.1 发布包](releases/0.1.1.md) | 插件版本与安装说明更新；24 项单元测试，VSIX 14 文件内容核验 | 主机核验通过；此次打包没有重新执行真实面板操作，不扩大既有真机结论 |
| [v0.1.5 社区复测](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/issues/48) | DevEco API 24 电脑模拟器。通过面板生成启动、点击、可见断言三步，保存 YAML，再用 CLI 回放 | 报告记载 1/1 Flow 通过，17 秒。单按钮场景的发布版回放记录。 |
| v0.1.5 发布件，2026-12-03，API 26 平板 | 两次在真实面板点击「单行文本输入」，均进入工坊 TextInput 详情且只登记一次点击。第二次只刷新画面，未重复点击。 | 两次稳定快照均超过 20 秒。第二次刷新因恢复日志持久化未确认被拒，协作断开后清理回执为 complete、0 项待处理。该发行 CLI 在本页的八步录制未通过。 |
| v0.1.5 发布 VSIX + 修复版 CLI，2026-12-03，同一台平板 | HMOS 代码工坊同一 TextInput 页面：点两次、输入中文、断言、截图、返回、滑动、再次返回。8 步保存的 YAML 与面板预览逐字一致，CLI 回放通过。 | 录制和回放各有独立释放凭据，回放清理为 `complete`。源码稳定分支 `b52eaa43`；生成的 YAML 摘要为 `1e934a01db8732999be4f3d3d561833b416ae0eeba1225130b8c8c63b9819d53`。[诊断和复核](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/issues/52) |

手指触摸使用 UITest 操作记录。API 26 手机上的两次真实滑动、平板一次注入点击后到手机回放、API 22 模拟器三次注入点击及同机回放都有独立记录。[触摸动作和设备范围](../packages/vscode/README.md#在-vs-code-里录制真机触摸)

同一天在只有原生控件的 ComponentCollection 上，用发行版 v0.1.5 VSIX 和 CLI 再做一次八步录制。起点是样例列表且“Search 搜索框”可见。面板依次生成两次点击、输入、断言、截图、上滑、返回、点击应用内返回按钮，实际保存内容与面板预览逐字一致，CLI 回放通过，录制与回放分别释放设备。第一次尝试第 7 步返回后仍停留在搜索详情，改用页面已有的 `backBtn` 完成第 8 步。开发者可从相同页面回放[面板生成的原始 Flow](../examples/component-collection/vscode-recording/search.yaml)。

同日，在独立 API 22 模拟器上用相同的 v0.1.5 VSIX 和 CLI 复测。通过真实面板完成八步操作、保存和回放，生成的 YAML 与平板逐字节一致。原生 JUnit 1/1，回放 39.684 秒，录制与回放各自确认释放。模拟器的样例列表窄，准备时用可见的“文本与输入”标题找分类；首次录到第七步，退出详情时夹具没有确认页面，保留了这次失败。第二次确认 Search 输入控件及唯一的应用内返回按钮后完成。

混合用例中，触摸输入可以生成点击和滑动；要输入一段确定的文字或判断页面结果，在面板或 YAML 中显式增加 `inputText`、`assertVisible`，保存后回放整条 Flow。12 月 3 日的平板补测从空白 Search 详情开始：UITest 录下系统注入的点击和滑动，输入与断言取自同一台平板的真实面板录制。四条命令组成同一个标准 Flow，由 v0.1.5 发行 CLI 回放，JUnit 1/1、26 秒。第 3、6、7、9 行分别与实际执行步骤相符，14 份附件及录制、回放的释放凭据均已核验。滑动保留了这台平板实际录得的坐标。这里的混合来源回放覆盖一台真实平板；同版本的面板八步另外覆盖 API 22 模拟器。真人手指的混合录制仍有待验证。[四步原始 Flow](../examples/component-collection/vscode-recording/search-touch-mixed.yaml)

原始日志、YAML、JUnit、截图、运行控制记录及校验材料在本地保留；公开文档提供运行范围和证据索引。分享原件前应处理设备标识、机器路径和应用数据，不能将去除敏感信息后的展示材料称为原始文件。

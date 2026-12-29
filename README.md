# Maestro HarmonyOS

[跑一个 Flow](#跑一个-flow) · [演示入口](docs/demo.md) · [v0.2.4 发行说明](docs/releases/0.2.4.md) · [AtomGit 发行页](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/releases)

**v0.2.4** · [下载 CLI、VSIX 和便携包](https://github.com/GeorgeGcs/maestro-harmonyos/releases/tag/v0.2.4) · [升级与安装](docs/releases/0.2.4.md#附件与安装) · [跨框架实测](docs/progress/2026-12-28-framework-and-hap.md) · [运行报告示例](#从运行报告定位问题)

**用标准 Maestro YAML 编写鸿蒙应用的界面自动化测试。** 在电脑上连接设备，查找控件、点击、输入、滑动和检查结果，保存截图与运行报告。应用改版后可以重复执行同一个 Flow，检查原有操作是否仍然正常。

**两台鸿蒙模拟器并行跑一套回归用例。** 左侧[滚动到输入框](examples/component-collection/flows/04-scroll.yaml)，输入 `panda-scroll` 后收起键盘。右侧同时[检查警告弹窗](examples/component-collection/flows/02-dialogs.yaml)。[查看分片命令和运行报告](docs/device-shards.md#真正执行)

![ComponentCollection 双设备回放，左侧滚动和输入，右侧操作 AlertDialog 弹窗](docs/images/component-collection-parallel.gif)

**同一个按钮，为什么 Flutter 用文字、React Native 用 ID？** 在[计数器样例](examples/frameworks/README.md)中，Flutter 的按钮标识没有出现在系统控件树里，React Native 的两个按钮又恰好同名。v0.2.4 的[录制器](packages/vscode/README.md#录制与回放)会按当前快照核对匹配数，显示目标窗口。用 CSS 操作 ArkWeb 页面时，还能核对绑定的文档。[各框架支持范围](#测试-flutter-和其他三方框架)

**从 v0.2.3 升级，请同时更换 CLI 和 VS Code 插件。** 需要验证刚打出的应用包时，可以[核对 HAP 后直接运行 Flow](docs/user-guide.md#安装后直接运行)。录制和回放共用同一台电脑上的设备占用记录。CI 作业需要中止时，可[按作业 ID 请求停止并核对释放结果](docs/ci.md#停止单设备任务)。

工具运行在开发或测试电脑上，无需给应用引入 ArkTS/HAR 运行依赖。普通回放使用已安装的应用，安装 HAP 需要单独指定。本项目是独立社区适配项目，与 Maestro 上游及操作系统厂商无隶属关系。

**让 Agent 调用测试：[鸿测 Agent 开源仓库](https://atomgit.com/HarmonyPandaWorkshop/hongce-agent)。** 鸿测基于本项目提供 MCP、CLI 和 HTTP 接口，负责提交回归任务、查询执行状态和交付 HTML 报告。接入方式见下方 [Agent 接入](#agent-接入)。

**下载与校验。** 在 [GitHub](https://github.com/GeorgeGcs/maestro-harmonyos/releases/tag/v0.2.4) 或 [AtomGit](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/releases) 选择同一版本的附件。只跑 Flow 可下载独立 CLI，需要示例和主机脚本可下载 Windows 便携包。在 VS Code 中录制、回放时，请另装同版 VSIX。用 `SHA256SUMS` 核对附件，用 `release-manifest.json` 确认构建提交。[安装说明](docs/releases/0.2.4.md#附件与安装)

**改了一个子 Flow，哪些入口要重跑？** 例如修改 ComponentCollection 的 `common/home.yaml`，会影响 5 个普通入口和 4 个录屏入口。在 VS Code 右键选择 **查看受影响的 Flow** 可以沿引用路径跳到调用行，也可以用 `harmonyos-impact` 离线导出清单。[载入套件、从测试侧栏运行和复测失败入口](docs/flow-impact.md)

**v0.2.4 使用 [Maestro 2.14.0](https://github.com/mobile-dev-inc/Maestro/releases/tag/cli-2.14.0)。** `--version` 显示上游版本。批量检查一次启动 CLI，按入口输出 JUnit。原有单文件和套件检查继续核对依赖、静态媒体和截图基准。[从源码构建](docs/setup.md#构建-cli) · [检查命令与退出码](docs/user-guide.md#检查-flow-语法)

## 交付进度

- **交付时间：** 具备交付条件后提前提交，最晚 2026 年 12 月 23 日。
- **当前进度**为 **100%**（更新于 2026 年 12 月 29 日 20:56，北京时间）。课题交付已完成。下表按验证时使用的版本列出结果。

Maestro 鸿蒙适配、YAML 执行、重试与报告、VSCode 辅助工具和通用 CI 入口已实现。手机固定版本的 HMOS 完整组件套件在同一台真机上 **20/20 轮首次通过，通过率 100%**；未使用 YAML 重试，人工干预、固定输入和执行证据均已复核，所有轮次正常清理。后续修复及平板验证单独记录，不替换这份版本基线。

[完整场景套件](examples/hmos-code-lab/flows/suite/README.md)串联中文输入、按钮样式、弹窗及回程导航。此前 ComponentCollection 前台单 Flow 和 HMOS 按钮样式单 Flow 的 20/20 结果单独保留；手机和平板的输入、弹窗开发验证也不与本次完整套件混算。

| 项目 | 状态 | 验证依据 |
| --- | --- | --- |
| v0.2.4 录制与回放 | **Flutter 样例每次点击取树从 9 次降到 5 次** | 同一台 API 22 模拟器上，三次录制点击的耗时中位数从 14.806 秒降至 9.432 秒，减少 36.3%。仅统计点击。RNOH 按 ID 回放 1/1，独立 ArkWeb 宿主中的 uni-app H5 两条 CSS 用例均通过。[测量条件与完整结果](docs/progress/2026-12-28-framework-and-hap.md) |
| v0.2.4 安装与设备占用 | **双模拟器准备后执行 2/2，耗时 33.375 秒** | 第二台准备失败时，两个设备都未启动 Flow。单设备 CI 主动停止后确认释放。断连时保留缺少回执的操作，恢复前不能接管。[安装回执](docs/user-guide.md#安装后直接运行) · [断连与恢复](docs/session-maintenance.md) |
| v0.2.3 便携包实测 | **双设备连续 20 批全部通过** | 两台 API 22 模拟器分担 5 个入口，共 19 分 22 秒，含批间核验。单批命令中位数 **57.654 秒**，P95 为 **59.391 秒**。100 次用例执行，40 个会话全部释放。[逐批记录](docs/progress/2026-12-27-v023-package.md) |
| 两台分担比一台省多少时间 | **HDC 少等 37.64%，RPC 少等 18.22%** | 使用同一份便携包，五个入口每组各跑 3 次。HDC 从 239.305 秒降到 149.239 秒，RPC 从 72.022 秒降到 58.901 秒。另一组四个入口按历史耗时分配，较轮转少等 14.19%。[成品数据](docs/progress/2026-12-27-v023-package.csv) · [开发阶段对照](docs/progress/2026-12-27-device-shards.md) |
| v0.2.3 发行核验 | **CLI 和 VSIX 成品检查通过** | 便携包与独立 CLI 的 201 个文件一致。合入前 CI 和发行包的 1,827 个 Maestro 类、VSIX 内 148 个文件一致。离线规划覆盖 16 个位置和 4,096 个执行项。[核对方法](docs/progress/2026-12-27-v023-package.md#发行包和-ci-构建怎么核对) · [主干构建](https://github.com/GeorgeGcs/maestro-harmonyos/actions/runs/52031387534) |
| v0.2.3 选例与失败定位 | **只跑改动影响的 1/2 个入口** | VS Code 按 Git 变更选择入口，确认后在一台模拟器回放。在另一组双设备故障测试中，报告定位到第 7 行，两台释放后立即重跑通过。[报告与操作](docs/device-shards.md) |
| v0.2.2 复测范围 | **5 个套件、16 个入口** | 与原执行规划逐个核对，4 个文件分别影响 9、2、2、5 个入口。代码工坊的 `find-below.yaml` 保留 4 条引用路径，合并为 2 个入口。[检查方法](docs/flow-impact.md) |
| v0.2.2 测试侧栏 | **失败定位到第 4 行，单独复测通过** | API 22 模拟器上，首次运行、故意切错页签、修正后复测、主动停止和释放后重跑均符合预期。5 次均确认释放。离线校准与设备报告得到相同的差异图。[功能验证与限制](docs/progress/2026-12-27-flow-impact.md) |
| v0.2.1 批量语法检查 | **86.87 秒降至 2.42 秒** | 同机同版 CLI，对 49 份示例交替测 3 组。以逐份启动的中位数为基准，批量检查耗时减少 **97.2%**。包含 JVM 启动与 JSON 核对，不含设备执行和 JUnit 写盘。[原始计时](docs/progress/2026-12-26-flow-workspace.md#49-份示例的检查耗时) |
| v0.2.1 编辑与检查 | **共享错误可追溯** | 多个入口引用同一处错误时，VS Code 合并显示并保留来源，JUnit 按入口报告。发行 VSIX 在隔离宿主完成 12 项检查，含 F12 跳转、拼写修正和保存后复查。[操作示例](docs/flow-check.md#批量检查与报告) |
| v0.2.1 发行验证 | **主机 1,979 项通过** | 另有 4 项平台排除。便携包 586 个文件核验通过，201 个 CLI 文件与独立包逐个一致。API 22 模拟器执行 6 次，5 次通过，1 次按预期检出 4,390 个变化像素，6 次均已释放。[Windows CI](https://github.com/GeorgeGcs/maestro-harmonyos/actions/runs/51932713337) · [验证与摘要](docs/progress/2026-12-26-flow-workspace.md) |
| v0.2.0 发行包 | **CLI、VSIX、便携包均已核验** | 便携包 579 个文件通过清单核验。与独立包逐一比对 200 个 CLI 文件，摘要一致。插件单测 **122/122**，成品 VSIX 在独立 VS Code 宿主联测 **10/10**。[Windows CI](https://github.com/GeorgeGcs/maestro-harmonyos/actions/runs/51888642849) |
| v0.2.0 执行前检查 | **先检查，再点击** | 用 HDC 测试替身对比两版 CLI。后续步骤的滑动参数无效或基准图缺失时，v0.1.9 均先点击 1 次再报错，v0.2.0 均在点击前拦截，设备调用为零。有效用例两版各点击 1 次。[逐项对照](docs/progress/2026-12-26-run-diagnostics.md#执行前检查对照) |
| v0.2.0 模拟器与报告 | **6 次执行、27 步符合预期** | API 22 模拟器中 5 次通过，刻意切换页签的 1 次检出 4,390 个变化像素。恢复后通过，6 次会话均已释放。插件与便携包导出的 6 份 JSON 逐一比对相同。[复测记录](docs/progress/2026-12-26-run-diagnostics.md) |
| v0.1.9 发行包核验 | **CLI、VSIX、便携包通过** | 便携包 554 个文件通过清单校验，其中 200 个 CLI 文件与独立包逐一比对，摘要一致。插件单测 **97/97**，成品 VSIX 在独立 VS Code 环境中联测 **6/6**，覆盖跨目录子 Flow、未保存脚本、套件筛选、语法诊断、参数补全和离线导出模块加载。[Windows CI](https://github.com/GeorgeGcs/maestro-harmonyos/actions/runs/50722489610) |
| v0.1.9 主机脚本回归 | **两种录屏方式各通过一轮** | API 26 平板使用 v0.1.8 CLI 配合新版主机脚本运行 ComponentCollection。主机采帧用时 28 秒，系统录屏用时 36 秒，均完成启动、点击、断言、截图和设备释放。这两轮单独记录，不计入历史 20 轮统计。 |
| 导航修复及完整场景单轮 | **通过** | 按钮定向回归 3 分 36 秒、完整单轮 12 分 51 秒；未使用重试，CLI 与 runner 退出码均为 0，`cleanup=complete` |
| HDC 诊断及最终清理核验 | **单轮与 20 轮收尾通过** | 501 项 JVM 回归通过；真机 20 轮清理完成，设备最终释放；23,114 次 HDC 调用日志已核对，本批未复现此前约 5 秒的超时故障 |
| 完整场景分段录屏 | **此前版本通过一次完整运行** | `728859cb` CLI 执行 12 分 55 秒，输入、按钮、弹窗三段原片均完整解码通过，清理完成 |
| v0.1.8 平板开发回归 | **两条路径各通过一轮** | HMOS 代码工坊、API 26 平板。普通 HDC 路径用时 6 分 47 秒，含收尾共 7 分 13 秒。RPC 路径加主机录屏用时 3 分 25 秒，含收尾共 3 分 49 秒。两次各有 5 张截图，三段视频均完整解码。两轮配置不同，耗时单列。[录屏套件](examples/hmos-code-lab/flows/recorded-suite/01-components.yaml) |
| v0.1.8 VS Code 平板回归 | **录制、回放、停止后重跑通过** | 选择“单行文本输入”，记录断言、点击、截图和返回，共 6 步。回放通过。另用故意失败的断言核对跳转到 YAML 第 3 行、前后截图和日志。停止重跑后，再次从文件执行 6 步用例成功，4 次均确认设备释放。 |
| v0.1.7 发行包核验 | **CLI、VSIX、便携包通过** | 独立 CLI 的 200 个文件与便携包内的对应文件摘要一致，便携包 549 个文件通过清单校验。VSIX 在独立 VS Code 环境中安装并激活，插件单测 **86/86**、成品 CLI 的 Agent 交接测试 **17/17** 通过。手机、平板的 20 轮结果见各自的历史版本记录。[Windows CI](https://github.com/GeorgeGcs/maestro-harmonyos/actions/runs/48250967837) · [macOS 主机双卷验证](https://github.com/GeorgeGcs/maestro-harmonyos/actions/runs/48251033730) |
| v0.1.6 发行包核验 | **CLI、VSIX、便携包通过** | 独立 CLI 的 200 个文件与便携包内对应文件逐一比对 SHA-256。便携包 532 个文件通过清单校验，版本查询、Agent 协议查询和示例 Flow 静态检查通过。VSIX 已在独立 VS Code 环境安装并激活，插件单元测试 **43/43** 通过。API 26 手机只读预检识别了设备、样例应用和启动入口，解锁状态未确认。本次未重跑完整 UI 套件。见[发行说明](docs/releases/0.1.6.md#验证范围)及[发行附件中的构建清单](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/releases/tag/v0.1.6) |
| v0.1.5 模拟器与主机回归 | **通过** | API 22 模拟器 ComponentCollection **5/5，3 分 41 秒**。故意失败返回非零并导出截图与离线报告，设备释放后重新运行通过。JVM **673 项通过、2 项跳过**，VSIX 实际安装及扩展宿主检查通过。见[发行说明](docs/releases/0.1.5.md#验证) |
| 手机完整套件 20 轮稳定性 | **通过** | 11 月 5 日 01:20:50～05:38:24，20 轮耗时 **4 小时 17 分 34 秒**，单轮平均约 **12 分 52 秒**；固定版本 20/20 首次通过，100%，无重试、无人工干预，清理及证据复核通过 |
| HarmonyOS 7 平板补充验证 | **v0.1.2 完整套件 20/20 首次通过** | 11 月 5 日 20:30～23:59，约 **3 小时 29 分钟**；无重试、无人工干预，20 轮清理完成、设备正常释放。15,673 次已归档 HDC 调用无失败，见[平板记录](docs/progress/2026-11-06-tablet-v012.md)；旧失败批次保留 |
| v0.1.5 发行 CLI 平板回归 | **开发验证，20/20 首次通过** | 12 月 3 日，API 26 平板执行 HMOS 代码工坊分段录屏套件。全批约 **2 小时 39 分钟**。每轮按运行脚本起止时间平均 **7 分 56 秒**，原生 JUnit 记录的 Flow 执行平均 **7 分 33 秒**。无重试，20 轮清理完成。人工干预待核对，外层验证脚本退出码为 1。[逐轮记录](docs/progress/2026-12-03-tablet-recorded.md) |

旧版 20 轮的四次失败均发生在顶部标题栏覆盖的按钮入口，20 轮清理均完成，执行期间无人工操作、重装或重启。当前修复针对示例页面，不提供通用遮挡检测；原始结果分别保留，详见[导航修复记录](docs/progress/2026-11-04-hmos-navigation.md)及[历史稳定性记录](docs/progress/2026-11-03-hmos-stability.md)。

长场景录屏留证和真实 VSCode 回放已有[验证记录](docs/progress/2026-11-04-delivery.md)。手机完整套件 20 轮结果见[手机记录](docs/progress/2026-11-05-hdc-cleanup.md#完整套件-20-轮)；平板新版本的 20 轮、人工干预复核及耗时见[平板记录](docs/progress/2026-11-06-tablet-v012.md)，两批分别统计。包含查询超时和长会话恢复修复的 [v0.1.2](docs/releases/0.1.2.md)已发布，实际 CLI 冒烟与平板长测均通过。GitHub Windows 主机构建已接入。远端真机派发、更多设备和 OpenHarmony 真机属于后续补充验证。20 轮批次录屏关闭，不将它记为录屏重复验证。

**测试时间成本：** 手机与平板分别执行完整场景套件，实测如下。

| 设备与记录 | 完整套件 20 轮耗时 | 单轮平均耗时 | 首次通过 |
| --- | --- | --- | --- |
| [手机](docs/progress/2026-11-05-hdc-cleanup.md#完整套件-20-轮) | **4 小时 17 分 34 秒** | 约 **12 分 52 秒** | **20/20，100%** |
| [平板](docs/progress/2026-11-06-tablet-v012.md) | 约 **3 小时 29 分钟** | 约 **10 分 25 秒** | **20/20，100%** |

耗时包含逐轮启动、执行和清理。两批分别保留各自的固定版本与设备环境，其他环境耗时会变化；上述数据不作为不同设备的性能对比。批次由脚本独立执行，两批均无重试、无人工干预，全部正常清理并释放设备。

## 改动后如何安排回归

比如只改了一个弹窗的公共操作。对照本地 `HEAD`，先看哪些入口会执行到它。下面的命令在 Git 工作区根目录执行，`$maestro` 指向已解压的 `cli\bin\maestro.bat`。分析时不用连接设备。

```powershell
$suite = 'examples/component-collection/flows'
& $maestro --platform harmonyos harmonyos-plan --changed-since HEAD $suite
```

在 VS Code 里右键套件目录，选 **HarmonyOS: 按 Git 改动分析复测范围**，查看引用位置，再选 **HarmonyOS: 运行建议复测的 Flow**。如果有未保存的改动，先保存并刷新。纯源码压缩包没有 Git 历史，可以按文件查引用，或用下面的离线命令预览全套分配。

```powershell
& $maestro --platform harmonyos harmonyos-plan --shard-split 2 $suite
```

两台设备各有独立账号和数据时，`test --shard-split 2` 把入口分开执行。要对照不同机型上同一操作的结果，改用 `--shard-all 2`。CLI 会等两台都就绪再开始。批次结束后，打开离线报告即可看到每台用了多长时间、失败在哪一行、会话是否释放。

![同一组 ComponentCollection 用例从单设备改为双设备执行后的报告](docs/images/shard-review.png)

[多设备命令与参数](docs/device-shards.md) · [Git 复测与编辑器](docs/flow-impact.md) · [两台模拟器的计时与复现方法](docs/progress/2026-12-27-device-shards.md)

## 取树性能、失败定位和设备恢复

| 项目 | 已验证的结果 |
| --- | --- |
| RPC 取树 | 在同一台 HarmonyOS 7 平板上，用同一份 CLI 对 HMOS 代码工坊完整套件做了一组对照。默认 HDC **9 分 33 秒**，RPC **6 分 03 秒**，端到端耗时缩短 **36.6%**（约 **3 分 29 秒**）。两轮均通过，**98 条步骤结果逐条一致**，设备均已释放。见[验证范围与使用条件](docs/development-design.md#rpc-取树)。 |
| VS Code 运行与失败定位 | 运行中高亮 YAML 并显示子 Flow 状态。点击失败步骤可在同一区域查看失败行、截图和日志摘要，平板已验证停止、确认释放和重跑。见[插件说明](packages/vscode/README.md#看运行进度停止与重跑)及[真机验收记录](docs/progress/2026-11-14-vscode-live-run.md)。 |
| VS Code 触摸录制与语法检查 | 点击优先生成控件 ID 或文本。插件用录制前的控件树核对首个点击，重复匹配时尝试用唯一父容器生成 `childOf`。同一条文本选择器已从平板录制并在手机回放通过。源码版插件已在真实 VS Code 中验证常用命令和参数补全，以及保存后定位 Maestro 语法错误，无需连接设备。见[录制与检查说明](packages/vscode/README.md#在-vs-code-里录制真机触摸)。 |
| CI 与设备收尾 | 通用 Windows CI 已从干净源码构建 CLI、自动启动 API 22 模拟器、安装 HAP 并执行 Flow。已归档 JUnit 和截图，确认会话释放、模拟器关闭。见[流程与证据](docs/ci.md)。 |
| Agent 接入 | 鸿测通过 MCP、HTTP 或 CLI 提交已登记的回归用例，由独立 worker 执行并交付 HTML 报告。同一接口也接入了 Android、iOS 和 Web，各平台的验证范围见[鸿测仓库](https://atomgit.com/HarmonyPandaWorkshop/hongce-agent)。 |

### API 26 真机性能

2026 年 11 月 15 日在同一台 HUAWEI Mate 60 Pro（HarmonyOS 7.0.0.111 / API 26）上分阶段测试。各阶段在同一场景中使用相同的 HAP 和 YAML。表中为通过轮次的耗时中位数，原生数据排除预热。CLI 总耗时从进程启动算到退出，Flow 内耗时从启动应用算到显式截图完成。

| 原生冒烟阶段 | 通过轮次 | CLI 总耗时 | Flow 内耗时 | `tapOn` |
| --- | ---: | ---: | ---: | ---: |
| 初始 HDC 实现 | 10/10 | 34.60 秒 | 23.12 秒 | 13.87 秒 |
| 独立尺寸查询、短时复用组件树 | 4/4 | 26.42 秒 | 16.25 秒 | 9.54 秒 |
| RPC 取树 | 2/2 | 12.54 秒 | 5.49 秒 | 2.01 秒 |
| RPC 取树和尺寸查询 | 2/2 | **9.68 秒** | **3.94 秒** | **1.29 秒** |

| ArkWeb 滚动阶段 | 通过轮次 | CLI 总耗时 | 滚动步骤 |
| --- | ---: | ---: | ---: |
| 初始 HDC 实现 | 1/1 | 80.49 秒 | 45.39 秒 |
| 独立尺寸查询、减少重复取树 | 2/2 | 41.30 秒 | 20.32 秒 |
| RPC 取树、复用 ArkWeb 页面连接 | 2/2 | 20.07 秒 | 8.41 秒 |
| RPC 取树和尺寸查询、复用页面连接 | 2/2 | **14.59 秒** | **5.98 秒** |

各阶段的显式截图均成功保存。最终构建的四轮均使用 RPC 取树和查询尺寸，ArkWeb 测试结束后恢复了原 HAP 并移除了转发。以上为源码构建的短用例数据，完整套件的稳定性记录见前文。

测试设备已有受支持的 UITest 服务时，CLI 能自动建立并回收本次 RPC 转发。也可以显式指定转发，连接或读取失败时由 HDC 继续取树。[就绪检查、测试入口和实际取树日志](docs/setup.md#检查和准备-rpc)

### 11 月 28 日真机 ArkWeb 点击对照

同一台 API 26 手机、同一份签名 HAP，在第二个 WebView 上点击同一个计数按钮。开启 RPC 取树，两份源码构建交替各跑四次。优化后，一条 CSS `tapOn` 可以复用本步骤内对应用进程和 HDC 转发的核验，发出触摸前仍检查目标和遮挡。

| 中位数 | 优化前 | 优化后 |
| --- | ---: | ---: |
| CSS 点击步骤（含定位、派发和前后等待） | 5.468 秒 | **3.564 秒（缩短 34.82%）** |
| 点击步骤内实际核验转发 | 4 次 | 2 次 |
| 完整短 Flow（含两条断言和一次截图） | 11.594 秒 | **9.823 秒（缩短 15.28%）** |

四组配对中，优化版的点击都更快。八次执行各派发一次触摸，网页计数从 0 增至 8，截图和会话释放均已核对。以上计时来自 11 月 28 日的源码构建，这项优化已随 v0.1.6 发布。[逐组耗时和测试条件](examples/arkweb-probe/README.md#api-26-手机点击计时)

### 11 月 26 日真机 ArkWeb CSS 回归

在同一台 API 26 手机上运行 ComponentCollection 双 WebView 样例。Flow 在第二个 WebView 中按 CSS 读取计数、检查第一个 WebView 的输入框未被选中、点击按钮、核对计数变化并截图。

| 原生取树方式 | 首轮 | 重跑 | 首轮 HDC `dumpLayout` 次数 |
| --- | ---: | ---: | ---: |
| 优化前，HDC | 43.084 秒 | 41.551 秒 | 12 |
| 复用本次 CSS 定位的布局，关闭 RPC | 33.036 秒 | — | 8 |
| 复用本次 CSS 定位的布局，要求 RPC | 11.168 秒 | 10.685 秒 | 0 |

按 JUnit 记录的 Flow 耗时，关闭 RPC 时首轮缩短 **23.3%**，启用 RPC 后相对优化前缩短 **74.1%**。修复版 HDC 对照跑了 1 轮，两条正向 CSS 断言各取 1 次原生布局。两种后端都保存了截图并释放会话。计时不含准备样例、启动测试代理和回收转发。这组数据来自源码构建。[双 WebView 用例](examples/arkweb-probe/dom-css-secondary.yaml) · [复现条件](examples/arkweb-probe/README.md#两个-webview)

### 11 月 24 日源码回归

以下数据来自 `main` 的源码构建。已发布附件的版本及验证范围见页首发行说明。

| 场景 | 对照条件 | 结果 |
| --- | --- | --- |
| 普通控件点击 | 同一台 API 26 手机、同一 HAP 和 Flow，HDC 后端，修改前后各 3 轮 | 点击耗时中位数从 **12.14 秒降至 10.01 秒**，缩短 **17.6%**。点击前取树从 2～3 次减为 2 次，点击后的 2 次查询保留。 |
| 带 `childOf` 的连续正向断言 | 同一台 API 26 手机、同一 HAP 和 Flow，A/B 交替运行 3 组 | 每轮取树从 3 次减为 **1～2 次**，三条断言的耗时中位数从 **7.13 秒降至 4.29 秒**，缩短约 **40%**。 |
| 显式 WebView 目标下的 ArkWeb 滚动 | 同一台 API 22 模拟器与双 WebView HAP，前后各 1 轮，每轮 2 次滑动 | 设备进程与转发核验从 **8 次减为 4 次**。新版核验耗时中位数 **228 毫秒**，DOM 读取 **5 毫秒**。滑动耗时均约 **5.1 秒**。 |

普通点击在目标、窗口和边界核对通过后派发。连续正向断言可在 **250 毫秒**内复用命中的完整树，未命中、负向断言或含 CSS 的选择器仍实时查询。ArkWeb 可在同一连接内复用两秒内紧接的一次转发核验，每次仍读取新 DOM，并核对页面 URL 和 WebView 标记。

`retryTapIfNoChange` 保留截图比较。主机回归中，控件树不变而画面改变时只点击一次，画面和树都不变时点击两次。显式截图仍保存原尺寸。该轮源码对照中的定向主机回归 **343 项通过、3 项跳过**。 [对照方法与结果](docs/progress/2026-11-24-query-performance.md) · [驱动操作与设备条件](docs/development-design.md#7-驱动行为与等待)

`agent.preflight` 可以检查 UITest RPC 监听。实际取树后端和回退原因可在 `maestro.log` 中查看。


## 背景与用途

Hypium、hmdriver2 等工具提供了代码式的鸿蒙 UI 测试能力。维护页面回归用例时，团队还需要组织测试代码、等待条件、失败处理和公共流程。已有其他移动平台用例的团队，也需要处理测试体系之间的迁移与复用。

本项目在 Maestro 中补充 `HarmonyOSDriver` 和 CLI 会话，沿用原有 YAML 解析、Flow 编排与报告。常见操作可以直接写成可读的测试步骤，通过子 Flow、参数、条件分支和显式 `retry` 组织用例，再从命令行或 CI 调用。跨平台可以复用用例组织方式，控件标识、应用配置及平台命令仍需按目标应用调整。

## 测试 Flutter 和其他三方框架

[四组最小页面与标准 Flow](examples/frameworks/README.md)可以放进现有调试工程。先用文字点击一次，再切换文案、重建列表或改变按钮的可用状态。用[布局检查脚本](examples/frameworks/inspect.mjs)对比重启前后导出的字段。控件树不含目标时，先检查语义和窗口，不能从框架名称推断可以用 CSS。

在 API 22 模拟器的 ArkUI 对照页上，4 条原生 Flow 全部通过，耗时 32.71 秒。这组结果验证了用例和设备环境。各框架的实测范围见下表，样例源码和离线检查单独列在[验证说明](examples/frameworks/README.md#当前验证边界)。

Flutter、React Native、uni-app 等框架做成鸿蒙应用后，可以共用 `HarmonyOSDriver`。启动、坐标点击、滑动和截图走鸿蒙的设备接口，无需为每种框架单独写驱动。能否按文字或 ID 定位，要看当前页面在鸿蒙控件树里暴露了哪些字段。

| 页面 | 定位方式与验证情况 |
| --- | --- |
| Flutter 计数器 | API 22 模拟器上，`Semantics.identifier` 在 Flutter 内可读，系统树中同名 ID 命中 0 个节点。按唯一文字录制 3 次点击和 3 条断言，保存后经 HDC 和 RPC 分别回放通过。修正虚拟节点的稳定判断后，同一台模拟器上的 3 次点击每次取树从 9 次降到 5 次。[构建环境与耗时](examples/frameworks/README.md#flutter-的语义标识和系统控件-id) |
| Flutter 商用应用 | 既往手机验证使用 v0.1.5 和 My BMW 6.11.0，标准 YAML 单条 Flow **1/1 通过，约 66 秒**。在「发现」页按文字切换「车型」和「热点」，检查「会员权益」在切换和上滑后的可见性，保存两张截图，并确认设备会话正常释放。这几个目标控件只有文字，Flutter 容器另有 ID `oh_flutter_1`。 |
| React Native（RNOH） | API 22 模拟器上，文字、切换文案、同名列表重建 3 条用例通过。增加按钮的文字匹配 2 个节点，`counter.add` 仅匹配 1 个。插件录制后按 ID 回放，计数从 0 变为 2。[验证环境和构建调整](examples/frameworks/README.md#rnoh-的-id-和文字) |
| uni-app Vue 页面 | 用独立 ArkWeb 调试宿主加载编译后的 H5，在 API 22 模拟器上按 `css:` 点击、切换文案和断言，2 条 Flow 通过。DCloud 原生宿主尚未上机。[页面和运行步骤](examples/frameworks/web/README.md) |
| uni-app x | 已在主机检查鸿蒙 VDOM 编译产物中的 7 个 ID、文案和禁用逻辑。上机后须再核对 `testButton` 是否进入系统树。[验证方法](examples/frameworks/README.md#uni-app-与-uni-app-x-分开验证) |
| 其他 ArkWeb 混合页面 | 可直接选择系统树中可见的节点。使用 `css:` 时，需要测试包开启 ArkWeb 调试、完成设备转发并核验当前文档。多网页场景可在[录制面板核对目标](packages/vscode/README.md#核对混合页面)。[ArkWeb 样例与实测](examples/arkweb-probe/README.md) |
| Canvas、自绘图表和 Cocos 等游戏画布 | 目标没有出现在控件树时，可按相对坐标点击或滑动、保存截图，并用后续页面中可读取的控件判断操作结果。画布里的文字需要有对应的可读取节点，才能用 `assertVisible` 断言。 |

写 Flow 前，可先在 VS Code 查看控件树，或运行 `maestro --platform harmonyos hierarchy`。有唯一 ID 就用 `id:`，有稳定文字就用 `text:`。自有 Flutter 应用可给关键自绘控件补可访问性语义，再到真机确认系统树里的字段。 [控件树检查](docs/user-guide.md#跑通第一个-yaml-流程) · [Flutter 自绘语义](https://api.flutter.dev/flutter/rendering/CustomPainter/semanticsBuilder.html)

## 官方示例

新增 [HMOS 代码工坊](examples/hmos-code-lab/README.md)的固定版本获取入口。它来自华为 [HarmonyOS_Samples/sample_in_harmonyos](https://atomgit.com/HarmonyOS_Samples/sample_in_harmonyos)，手机和平板使用同一个 `phone` 模块；本仓补充前台常亮和 Maestro Flow。

```powershell
node examples/hmos-code-lab/prepare.mjs
```

脚本把完整工程准备到 `examples/hmos-code-lab/app`。用 DevEco 打开该目录，为自己的设备配置调试签名并运行，再按[单页用例说明](examples/hmos-code-lab/flows/README.md)执行。固定源码要求兼容 API 23、目标 API 24；源码下载约 360 MB，工程和本机签名配置均由 Git 忽略。无需下载其全部外部 Sample。

| 示例 | 用途与状态 |
| --- | --- |
| [HMOS 代码工坊](examples/hmos-code-lab/README.md) | 获取完整官方工程；输入和弹窗 Flow 已在手机与 API 26 平板各通过一次。短 Toast 的原用例曾在两台设备失败；改为点击后立即断言，[v0.1.5 平板两次对照通过](examples/hmos-code-lab/flows/README.md#单页用例的运行前准备)。按钮样式单 Flow 在手机固定版本 20/20 轮首次通过。11 月 5 日，输入、按钮、弹窗及回程导航组成的完整套件在手机上固定版本 20/20 轮首次通过，见[本轮记录](docs/progress/2026-11-05-hdc-cleanup.md#完整套件-20-轮)。旧失败批次分别保留，另见[平板记录](docs/progress/2026-11-03-hmos.md)与[历史稳定性记录](docs/progress/2026-11-03-hmos-stability.md)。 |
| [ComponentCollection](examples/component-collection/README.md) | 已有按钮、输入、弹窗、滚动用例及手机、平板的开发验证记录；手机前台单 Flow 连续 20/20 轮通过。运行前需自行准备应用。 |

### 页面预览

下面是 2026-11-03 在平板运行 HMOS 输入和弹窗 Flow 时保存的原始截图。测试条件与结果见[验证记录](docs/progress/2026-11-03-hmos.md)，图片来源见[图片说明](docs/images/README.md)。

| TextInput 输入验证 | AlertDialog 弹窗验证 |
| --- | --- |
| <img src="docs/images/hmos-code-lab-input-tablet.png" width="480" alt="HMOS 平板输入用例的原始截图，输入内容为 maestro-hmos"> | <img src="docs/images/hmos-code-lab-dialog-tablet.png" width="480" alt="HMOS 平板弹窗用例的原始截图，显示标题、正文和两个按钮"> |

## 跑一个 Flow

先按使用指南准备 JDK 17、Node.js 22.12+ 和 HDC，再选择同一版的 CLI、VSIX 或便携包并核对摘要。需要自行构建时，从固定上游应用本仓的鸿蒙补丁。插件需配置 Java、HDC 和鸿蒙适配 CLI。 [使用指南](docs/user-guide.md) · [v0.2.4 安装说明](docs/releases/0.2.4.md#附件与安装) · [构建说明](docs/build-reproducibility.md)

使用便携包时，先在解压根目录打开 PowerShell。没有连接设备也可以核对 CLI 和示例文件：

```powershell
.\cli\bin\maestro.bat --version
.\cli\bin\maestro.bat check-syntax .\source\examples\component-collection\ci-smoke.yaml
```

v0.2.4 的两行输出依次为 `2.14.0` 和 `Checked 1 file: 0 with errors, 0 errors.`。v0.2.0 则为 `2.12.0` 和 `OK`。CI 请按退出码判断结果。

用 v0.2.4 在同一个进程里检查两份用例，并保存报告。每次运行请指定新的报告文件名。

```powershell
node .\source\scripts\check-flow-syntax.mjs --cli-dir .\cli --junit .\reports\syntax.xml -- .\source\examples\component-collection\ci-smoke.yaml .\source\examples\visual-regression\stable-tab.yaml
```

接设备后，便携包用户在 `source` 目录运行下面的脚本，源码构建用户从仓库根目录运行并省略 `-CliDir ../cli`。

以 [ComponentCollection 前台按钮用例](examples/component-collection/foreground/01-buttons.yaml)为例：应用已构建、签名并安装后，手动进入 **Button 按钮**页，保持应用前台、设备解锁，且胶囊按钮尚未点击。Flow 通过控件 ID 点击，并检查点击后的 ID：

```yaml
appId: ohos.samples.componentcollection
---
- assertVisible:
    id: Capsule
- tapOn:
    id: Capsule
    retryTapIfNoChange: false
- assertVisible:
    id: Capsule onClickId
- takeScreenshot: foreground-button
```

将 `YOUR_DEVICE_ID` 替换为 `hdc list targets` 列出的设备标识：

```powershell
$env:MAESTRO_HARMONYOS_RECORDING = 'off'
./scripts/run-harmonyos.ps1 `
  -FlowPath ./examples/component-collection/foreground/01-buttons.yaml `
  -BundleId ohos.samples.componentcollection -AbilityName MainAbility -Module entry `
  -DeviceId YOUR_DEVICE_ID -RunTimeoutSeconds 360 -CliDir ../cli
```

此用例停留在当前页面，适合依靠应用前台常亮的设备。再次运行前需恢复按钮初始状态；[前台单页用例](examples/component-collection/foreground/README.md)各有不同起始页面，一次只运行一个文件。需要自动导航和批量执行时，使用[完整场景入口](examples/component-collection/README.md)，按其要求准备应用。

测试自己的应用可从参数化的 [smoke.yaml](examples/flows/smoke.yaml)、[input-smoke.yaml](examples/flows/input-smoke.yaml)和 [scroll-input.yaml](examples/flows/scroll-input.yaml)开始。runner 保存独立产物目录和真实退出码；结果与排错方法见[使用指南](docs/user-guide.md)。

### 执行前检查与视觉回归

假设第一步会点击“提交”，后面的子 Flow 却漏了基准图。可以先在电脑上检查整条用例，避免提交完成后才发现缺图。

```powershell
maestro --platform harmonyos harmonyos-check --format json -- login.yaml
```

检查单个文件或整个套件都不需要连接设备，也不会执行用户的 JavaScript。VS Code 可以从“问题”面板跳到出错的子 Flow。直接用新版鸿蒙 CLI 执行 `test` 也会先检查，确认有误时不会派发第一步点击。

| 检查结果 | 退出码 | 接下来怎么做 |
| --- | ---: | --- |
| `passed` | 0 | 可以继续执行，设备和应用状态仍需现场确认 |
| `deferred` | 0 | 查看提示，变量或运行时生成的截图要等执行时确认 |
| `blocked` | 1 | 根据文件和行号修正命令、固定参数或缺少的依赖 |
| `error` | 2 | 检查工具和环境日志 |

**文字和 ID 都没变，怎么测出页签状态不对？** 用 `assertScreenshot` 的 `cropOn` 只比对目标控件。在 ComponentCollection 中切换页签后，“组件”仍能按文字找到，图标和文字却从蓝色变成了灰色。下面是同一次断言留下的三张图。

| 选中时的基准图 | 断言时的画面 | 超出颜色容差的像素 |
| --- | --- | --- |
| ![蓝色页签](docs/images/flow-check/expected.png) | ![灰色页签](docs/images/flow-check/actual.png) | ![差异区域](docs/images/flow-check/diff.png) |

**留白会影响匹配率。** 同样切换页签，API 22 模拟器匹配率为 92.28%，API 26 平板为 97.82%。平板上的页签更宽，默认 95% 仍会通过。对这个稳定控件，将 `thresholdPercentage` 调到 99% 就能检出变化。切回原页签后，平板在 100% 阈值下通过。[查看平板对照结果](docs/progress/2026-12-23-flow-check-visual.md#平板阈值对照)

v0.2.2 增加了[视觉断言校准](docs/visual-calibration.md)。在 VS Code 里选一张基准图，再选正常和已知变更的样本，调整阈值就能看到哪些图会误报、哪些会漏检。两组匹配率重叠时会提示无法区分。CLI 也可以用 `harmonyos-calibrate` 离线复核。

报告会分别保留首次执行与重试时的画面。要接受新的设计效果，在 VS Code 里选择“将 PNG 另存为视觉基准”，确认后再更新图片。

### 从运行报告定位问题

下面这次平板测试里，`tapOn` 花了 4,811 ms。它点了几次？打开第 5 行的步骤，只有一次输入请求和一次成功回执。RPC 在读取点击后的界面时断开，驱动改用 HDC 取树，计数器从 2 变成 3。[原始测试记录](docs/progress/2026-12-23-rpc-disconnect.md)

![平板断连回归的步骤导航，展示 YAML 行号、取树回退和各步骤耗时](docs/images/run-navigation.png)

在 VS Code 运行文件后点 **导出证据包**，或从仓库根目录运行下面的命令。把 `$attempt` 换成包含 `agent-manifest.json` 的目录。使用便携包时，从 `source` 目录运行。

```powershell
$attempt = './artifacts/agent/runs/RUN_ID/ATTEMPT_ID'
node scripts/export-run-evidence.mjs --attempt $attempt --output ./run.html
node scripts/export-run-evidence.mjs --attempt $attempt --output ./run-summary.json
```

HTML 可直接跳到首次失败、比对图或最慢步骤。图中的第 5 步在 VS Code 中编号相同。流水线读取 [JSON 摘要](docs/ci.md#运行摘要) 时，可用 `stepId` 关联同一次操作。设备回执未知时先核对应用状态，避免重复提交。原始退出码、JUnit 和设备释放凭据仍分别保留。[导出说明](docs/user-guide.md#离线查看运行证据)

## 实现方式

```mermaid
flowchart LR
    YAML[标准 Maestro YAML] --> Orchestra[Maestro Orchestra]
    Orchestra --> Driver[HarmonyOSDriver]
    Driver --> HDC[HDC / UITest]
    HDC --> App[鸿蒙应用 / ArkUI]
    Orchestra --> Report[结果、截图与报告]
```

Maestro 负责解析、编排、等待和断言；适配层将 UITest 布局映射为 Maestro 节点，用文本、ID 等选择器定位控件，再调用设备操作。会话记录命令与临时资源的清理状态；无法确认释放时保留 `unknown` 并阻止接管，恢复不会改写原用例结果。

## Maestro 源码 fork

调试 v0.2.4 的选择器、设备会话和 HAP 准备流程，请检出[配套源码 `fb19b87b`](https://atomgit.com/GeorgeGcs/maestro-source-fork/commit/fb19b87b90d641f641d47a8c29914ac36861d3b8)。要复现旧版，可分别检出 [v0.2.3 的 `8086197f`](https://atomgit.com/GeorgeGcs/maestro-source-fork/commit/8086197f16bd43a33a5459cf2019c95a4eda44a5)、[v0.2.2 的 `25da6ee0`](https://atomgit.com/GeorgeGcs/maestro-source-fork/commit/25da6ee0bd46bae90cceaca44ec8e2c0bcd9d977) 或 [v0.2.1 的 `ca896275`](https://atomgit.com/GeorgeGcs/maestro-source-fork/commit/ca8962759a92994382ae289b663c001769fad681)。这四个版本均基于 Maestro 2.14.0。

- **适配主仓（本仓）**保存上游锁、鸿蒙补丁、VS Code 扩展、运行脚本和示例。核对改动或复现交付构建，可按[上游锁](upstream.lock.json)和[补丁说明](patches/maestro/README.md)准备源码。
- **Maestro 源码 fork** 包含完整的 Gradle 工程和已集成的鸿蒙适配。检出对应提交后可直接构建 `:maestro-cli:installDist`。[AtomGit 源码镜像](https://atomgit.com/GeorgeGcs/maestro-source-fork) · [GitHub 稳定分支](https://github.com/GeorgeGcs/Maestro-fork/tree/harmonyos/stable)

复现本仓对应的源码时，以 [source-fork.lock.json](source-fork.lock.json) 中的提交为准。CI 比较该提交的完整源码树与固定上游应用补丁后的结果。构建环境和缓存用法见[构建复现](docs/build-reproducibility.md#用缓存构建)。 [一致性核验](docs/ci.md#核心回归与源码-fork)

## Agent 接入

### 通过鸿测 Agent 提交回归任务

**开源地址：[https://atomgit.com/HarmonyPandaWorkshop/hongce-agent](https://atomgit.com/HarmonyPandaWorkshop/hongce-agent)**

需要让 Agent 执行已有 YAML 并交付报告时，可使用鸿测 Agent。它将本项目的 CLI 封装为独立 worker，提供任务提交、请求去重、状态查询、证据核验和 JSON/HTML 报告。Maestro HarmonyOS 负责实际设备操作与会话清理；上层 Agent 按宿主能力选择 MCP、CLI 或 HTTP，调用同一个 worker。

1. 按本仓[使用指南](docs/user-guide.md)准备 CLI、Java、HDC 和已安装的目标应用，先跑通所需 Flow。
2. 按[鸿测 README](https://atomgit.com/HarmonyPandaWorkshop/hongce-agent/blob/main/README.md)部署 worker，在本地 JSON 配置中绑定设备、实际 CLI 分发包及其指纹，并登记应用和 Flow。配置模板见 [device-config.example.json](https://atomgit.com/HarmonyPandaWorkshop/hongce-agent/blob/main/device-config.example.json)。鸿测通过 `HONGCE_MAESTRO_CONFIG` 读取此 JSON，本仓的 `config.local.ps1` 仅配置底层工具路径。
3. 将鸿测的通用回归 Skill 和所选协议入口接到 Agent，按已登记的用例提交任务，保存 `request_id` / `run_id`，查询终态并读取报告。完整配置与调用示例见[鸿测真机执行指南](https://atomgit.com/HarmonyPandaWorkshop/hongce-agent/blob/main/docs/worker-device-execution.md)。

配置完成后，可以对 Agent 说：“执行这个应用已登记的冒烟回归，结束后给我 HTML 报告，说明失败、阻塞和未执行项。”鸿测当前执行已登记的 YAML，真实用例不自动修改或重放；现有执行器关闭录屏，`cleanup=unknown` 不会算作通过。完整套件的首次通过率与录屏验证仍按本仓[验证计划](docs/validation-plan.md)执行。

### 直接接入底层协议

[Node.js 客户端](examples/agent-client/README.md)通过本地 JSONL 协议查询环境、执行动作、校验结果与证据，并确认设备释放。下面的调用检查当前页面文字并截图；先手动打开测试页面，替换设备、应用和断言内容：

```powershell
node examples/agent-client/run.mjs `
  --device 'YOUR_DEVICE_ID' `
  --app 'org.example.demo' --ability 'EntryAbility' `
  --assert-text '替换为页面上的确定文字' `
  --artifacts './artifacts/agent-example'
```

默认使用本仓构建的 CLI；其他分发位置通过 `--cli-dir` 指定包含 `lib` 的目录。示例默认不启动应用，预检存在未知项时会停止。完整 YAML 可在设备释放后通过 `--handoff-flow` 交给 CLI；没有设备时先运行 [`--check-only` 检查](examples/agent-client/README.md#释放后运行-yaml)。协议字段见[调用协议](docs/agent-protocol.md)，换电脑联调见[便携包说明](docs/agent-bundle.md)。

## 能力与边界

| 能力 | 当前范围 |
| --- | --- |
| YAML 与 ArkUI 操作 | 支持 `tapOn`、输入、滑动、可见性断言、截图及 Flow 编排；具体命令见[已实现与限制](docs/setup.md#已实现与限制)。自绘界面或不可识别节点需单独验证。 |
| 安装测试应用 | v0.2.4 可在 CLI 或 VS Code 中[准备指定 HAP 后回放](docs/user-guide.md#安装后直接运行)。保留 `harmonyos-prepare-app` [独立安装入口](docs/user-guide.md#准备签名-hap)。默认不覆盖同名应用，标准 Flow 不添加安装指令。 |
| 应用权限 | 自 v0.1.6 起，`setPermissions` 和 `launchApp.permissions` 支持在 API 26 及以上、提供 `atm` 的设备上，对调试签名应用已声明的单项 `user_grant` 权限执行 `allow` 或 `deny`。API 26 真机在 `launchApp` 时授予相机权限，进入样例首页后用 `setPermissions` 撤销，前后状态均已读回核对。[命令支持范围](docs/user-guide.md#当前支持范围) |
| 报告与 CI | 支持按 Git 变更筛选、单机多设备并行、独立归档、合并 JUnit、离线报告和多轮统计。首次与重试后的最终结果分别记录。 |
| VS Code 辅助编写 | 支持截图与控件树点选、真机触摸录制和 UITest 记录导入。点击优先使用经同次录制控件树核对的唯一 ID 或文本，证据不足时生成坐标供核对。生成的标准 Maestro YAML 可在插件内校验和回放，运行面板可查看当前行、各次重试和对应的失败证据。 |
| 视频与会话恢复 | 录屏默认关闭。启用主机录像时，VS Code 预览与录屏复用截图通道。主机录像默认保留连续相同帧。设置 `MAESTRO_HARMONYOS_HOST_RECORDING_DEDUPLICATE_FRAMES=true` 可合并连续相同画面并保留停留时长。Huawei 系统录屏仍支持[分段执行](examples/hmos-code-lab/flows/recorded-suite/README.md)，已有完整场景三段原片解码记录。会话异常后的设备释放仍按原会话和资源凭据核验。 |

一个会话对应一台本机 HDC 设备。CLI 支持[同机并行](docs/device-shards.md)，VS Code 回放和单次 Agent 任务仍面向一台设备。[逐台验证脚本](docs/device-matrix.md)保留串行执行方式。当前源码已在 API 22 模拟器验证自定义 URI 分发和 PNG 图库导入。`addMedia`、`setOrientation` 和 `clearState` 的设备条件见[命令支持范围](docs/user-guide.md#当前支持范围)。Flow 内安装 HAP、Studio、内置 MCP 服务、跨主机调度和云端运行尚未接入。面向 Agent 的 MCP 服务由上述鸿测项目提供。

各版发行说明记录对应的源码、文件摘要和设备范围。v0.1.5 发行包已在 API 22 模拟器复测，并在 API 26 平板完成分段录屏套件开发回归。历史手机和平板的正式 20 轮结果沿用各自冻结版本。 [v0.2.4](docs/releases/0.2.4.md) · [v0.2.3](docs/releases/0.2.3.md) · [v0.2.2](docs/releases/0.2.2.md) · [v0.2.1](docs/releases/0.2.1.md) · [v0.2.0](docs/releases/0.2.0.md) · [v0.1.9](docs/releases/0.1.9.md) · [v0.1.8](docs/releases/0.1.8.md) · [v0.1.7](docs/releases/0.1.7.md) · [v0.1.6](docs/releases/0.1.6.md) · [v0.1.5](docs/releases/0.1.5.md) · [v0.1.4](docs/releases/0.1.4.md) · [v0.1.3](docs/releases/0.1.3.md) · [v0.1.2](docs/releases/0.1.2.md) · [v0.1.1](docs/releases/0.1.1.md)

详细范围见[测试计划与记录](docs/acceptance.md)、[重复验证计划](docs/validation-plan.md)、[手机完整套件记录](docs/progress/2026-11-05-hdc-cleanup.md)和[平板完整套件记录](docs/progress/2026-11-06-tablet-v012.md)。

## 文档与贡献

- 开始使用：[使用指南](docs/user-guide.md) · [环境与运行参数](docs/setup.md) · [HMOS 代码工坊](examples/hmos-code-lab/README.md) · [ComponentCollection 场景](examples/component-collection/README.md)
- 编写与接入：[VSCode 插件](packages/vscode/README.md) · [鸿测 Agent 开源仓库](https://atomgit.com/HarmonyPandaWorkshop/hongce-agent) · [Agent 客户端](examples/agent-client/README.md) · [便携联调包](docs/agent-bundle.md)
- 开发与维护：[开发设计](docs/development-design.md) · [Maestro 源码 fork](#maestro-源码-fork) · [贡献说明](CONTRIBUTING.md) · [主机测试](host-tests/README.md) · [第三方来源](THIRD_PARTY.md)

<details>
<summary>运行、协议及历史验证参考</summary>

- 执行：[逐台验证](docs/device-matrix.md) · [CI 入口与设备占用](docs/ci.md) · [构建复现](docs/build-reproducibility.md)
- 协议：[Agent 协议](docs/agent-protocol.md) · [录制桥接协议](docs/recorder-protocol.md) · [磁盘文件格式与 Schema](docs/protocol/README.md)
- 恢复：[录屏检查与恢复](docs/recording-diagnostics.md) · [顺序重启维护](docs/session-maintenance.md) · [不重启的清理隔离恢复](docs/cleanup-fence-recovery.md)
- 记录：[10-28](docs/progress/2026-10-28.md) · [10-29](docs/progress/2026-10-29.md) · [10-30](docs/progress/2026-10-30.md) · [10-30 补验](docs/progress/2026-10-30-followup.md) · [阶段说明](docs/progress/2026-10-30-stage.md)

</details>

## 许可证

本仓新增内容采用 [Apache-2.0](LICENSE)。引入内容保留原许可证、版权声明及适用的 NOTICE；文档图片的来源见[图片说明](docs/images/README.md)。

## 要求响应与验证证据

下表对应交付要求，结果以各条记录中的版本、设备和场景为准。批量执行、CI 和 VSCode 的原始报告字段及证据索引另见[验证证据](docs/requirements-evidence.md)。

| 要求 | 当前响应 | 证据与范围 |
| --- | --- | --- |
| 标准 Maestro YAML、ArkUI 选择器与通用操作 | 已有真机验证：启动、点击、中文输入、滑动、断言、截图 | [完整场景套件](examples/hmos-code-lab/flows/suite/README.md)及[单轮与 20 轮记录](docs/progress/2026-11-05-hdc-cleanup.md)；[原语验证范围](docs/acceptance.md#场景清单)区分正负断言、50 次退格、长按、按键与换行。自绘控件须按页面另测 |
| Flow 复用、参数化、条件分支 | 复用 Maestro 编排；完整套件实际调用子 Flow、传参、条件及循环 | [套件入口](examples/hmos-code-lab/flows/suite/01-components.yaml)、[场景说明](examples/hmos-code-lab/flows/suite/README.md) |
| 执行失败重试与尝试证据 | 标准 YAML retry 已有真机恢复和耗尽记录；首次与最终结果分开统计 | [重试恢复](docs/progress/2026-10-30.md#重试证据)、[重试耗尽](docs/progress/2026-10-30-followup.md#标准-yaml-重试耗尽)；稳定性分子不包含重试后才成功的轮次 |
| 执行过程录屏留证 | 完整场景三段原片均完整解码通过，正常清理 | [分段录屏记录](docs/progress/2026-11-04-delivery.md#完整场景与三段原片)；当前为可选 Huawei 系统后端，默认关闭 |
| 单命令批量执行 | 发行 CLI 单命令执行五条 Flow；API 22 模拟器 5/5，API 26 平板 4/5 | [批量与 JUnit](docs/requirements-evidence.md#批量执行与报告)；平板一次启动未取得焦点，CLI 非零退出，设备已释放 |
| 标准报告输出、可接入 CI/CD | 原生 JUnit、结构化结果、非零失败退出码和归档入口均有真机证据。API 22 模拟器作业通过通用 CI 流程。 | [真机批量执行](docs/requirements-evidence.md#批量执行与报告)：JUnit 2 项通过、归档 40 个文件；[模拟器 CI](docs/ci.md#gitee-和-jenkins-验证记录)：JUnit 1 项通过、已归档截图并确认会话释放。 |
| VSCode 高亮与操作录制辅助，生成标准 YAML 并由 CLI 回放 | 真实 VSCode 八步录制、保存及回放通过；另有交付版两步回放记录 | [录制证据](docs/requirements-evidence.md#vscode-录制保存与回放) · [插件及触摸导入说明](packages/vscode/README.md) |
| 官方示例应用典型交互覆盖 | 采用固定版本 HMOS 代码工坊，套件覆盖输入、按钮、弹窗及导航 | [官方示例来源与获取](examples/hmos-code-lab/README.md)、[完整套件](examples/hmos-code-lab/flows/suite/README.md)；按所选场景核验，不声称覆盖应用全部功能 |
| 至少一台真实鸿蒙设备完整跑通，系统 OS 6.0.0 及以上 | 手机已有完整套件记录；HarmonyOS 7.0.0 平板同版 CLI 完整套件 20/20 通过，清理与释放通过 | [手机记录](docs/progress/2026-11-05-hdc-cleanup.md)、[平板 20 轮](docs/progress/2026-11-06-tablet-v012.md)；API 级别与产品系统版本分别登记 |
| 完整场景套件 20 轮，首次通过率 ≥95% | 手机与平板各自在固定环境 20/20 首次通过，100%；均无重试、无人工干预、全部清理完成；手机 20 轮 4 小时 17 分 34 秒，平板约 3 小时 29 分钟 | [手机 20 轮](docs/progress/2026-11-05-hdc-cleanup.md#完整套件-20-轮)、[平板补充验证](docs/progress/2026-11-06-tablet-v012.md)、[统计方法](docs/validation-plan.md)；版本、设备与结果分别统计，不混算 |
| 开源、完整使用文档与开发指南 | 源码、固定上游补丁、示例、CLI / VSIX / 便携包已公开 | [使用指南](docs/user-guide.md)、[开发设计](docs/development-design.md)、[贡献说明](CONTRIBUTING.md)、[v0.1.9 发行说明](docs/releases/0.1.9.md) |
| 兼容建议：HarmonyOS 与 OpenHarmony，并说明差异 | HDC、UITest、aa 公共接口已对照可用；独立 OpenHarmony 真机尚未验证，无设备 | [平台兼容范围](docs/platform-compatibility.md)：文本命令版本、布局、权限、应用安装与 Huawei 录屏后端分别说明；不以共用底座替代设备测试 |

# 在设备执行前检查 Flow

假设用例先点击“提交”，再比较结果页与 `approved.png`。如果基准图没放进工作区，点击以后才发现问题，重跑之前就得先查这笔提交到底有没有成功。这里把可以在电脑上确定的错误提前处理。

自 v0.2.0 起可用 `harmonyos-check` 检查静态依赖。v0.2.1 增加了多个入口的语法检查和 JUnit 导出。v0.1.9 仍使用原有 `check-syntax`。

[查看验证记录和三张对照图](progress/2026-12-23-flow-check-visual.md)。同一个“组件”页签在切换前后都能按文字找到，视觉断言还能识别选中状态的变化。

在当前源码中，还可以[查看子 Flow 的调用入口](flow-impact.md)，或用同一设备采集的图片[试算视觉断言的阈值](visual-calibration.md)。

## 同一个 Flow，三种检查

在仓库根目录执行下面几条命令。使用独立 CLI 时，将 `$cli` 改为该分发目录内的启动脚本。

```powershell
$cli = '.\.upstream\maestro\maestro-cli\build\install\maestro\bin\maestro.bat'
$flow = '.\examples\component-collection\ci-smoke.yaml'
& $cli check-syntax -- $flow
& $cli --platform harmonyos harmonyos-check -- $flow
& $cli --platform harmonyos harmonyos-check --format json -- .\examples\hmos-code-lab\flows\suite
```

套件可以像 `test` 一样传 `--config`、`--include-tags` 和 `--exclude-tags`，多个标签用逗号分隔。比如要核对某次 CI 选中的范围，检查和执行要用相同的工作区、配置和标签。Maestro 先读取候选文件再按标签筛选。被排除的用例仍要能解析，但其中的设备动作不会加入能力检查。

| 入口 | 能回答的问题 | 会访问设备吗 |
| --- | --- | --- |
| `check-syntax` | 文件是否符合当前 Maestro 的语法？2.14.0 源码构建支持[多文件检查和子 Flow 错误定位](user-guide.md#检查-flow-语法)。编辑中的命令片段可用 `--fragment` 或标准输入。 | 否 |
| `harmonyos-check` | 选中的用例能否解析？必需文件能否读取？有没有确定无法在鸿蒙上执行的步骤？ | 否 |
| `agent.preflight` | 指定设备是否在线，应用能否找到，所需的录屏或 RPC 条件是否具备？ | 是，只读探测 |

### 找到错误所在的一行

下面这份文件在第四行把 `text` 写成了 `txet`。把它放进子 Flow 后，通过入口文件检查，问题仍应指向子文件的第 4 行、第 5 列。

```yaml
appId: org.example.demo
---
- tapOn:
    txet: 登录
```

当前源码版在 `harmonyos-check` 进程中复用解析异常携带的原文，补齐可确认的行列。两个入口引用同一个错误文件时，同轮检查只报告一次相同来源的解析错误。同一文件里不同位置的错误会分别显示。诊断补充超出限制或没有可靠落点时，保留原来的阻塞结果。旧版 CLI 不能提供位置时，插件仍可调用 `check-syntax` 补查。

### 命令和参数速查

<!-- harmonyos-command-matrix:start -->
当前锁定的 Maestro Schema 声明了 **56 个命令名**，包含简写和流程编排命令。

| 执行方式 | 数量 | 命令 |
|---|---:|---|
| 驱动或断言直接支持 | 19 | `assertNotVisible`、`assertScreenshot`、`assertVisible`、`back`、`eraseText`、`extendedWaitUntil`、`hideKeyboard`、`inputText`、`killApp`、`launchApp`、`longPressOn`、`openLink`、`pressKey`、`scroll`、`scrollUntilVisible`、`stopApp`、`swipe`、`takeScreenshot`、`tapOn` |
| 由 Maestro 编排或转换 | 19 | `action`、`assertTrue`、`copyTextFrom`、`doubleTapOn`、`evalScript`、`inputRandomCityName`、`inputRandomColorName`、`inputRandomCountryName`、`inputRandomEmail`、`inputRandomNumber`、`inputRandomPersonName`、`inputRandomText`、`pasteText`、`repeat`、`retry`、`runFlow`、`runScript`、`setClipboard`、`waitForAnimationToEnd` |
| 需要设备、签名或工具条件 | 8 | `addMedia`、`assertDarkMode`、`assertLightMode`、`clearState`、`setOrientation`、`setPermissions`、`startRecording`、`stopRecording` |
| 依赖外部服务 | 3 | `assertNoDefectsWithAI`、`assertWithAI`、`extractTextWithAI` |
| 鸿蒙驱动暂不支持 | 7 | `clearKeychain`、`setAirplaneMode`、`setDarkMode`、`setLocation`、`toggleAirplaneMode`、`toggleDarkMode`、`travel` |

- `pressKey` 已映射 9 个按键，分别为 `Enter`、`Backspace`、`Back`、`Home`、`Volume Up`、`Volume Down`、`Escape`、`Power`、`Tab`。
- 编辑器桥接的 `action` 接口接受 `launchApp`、`tapOn`、`inputText`、`back`、`swipe`、`assertVisible`、`takeScreenshot`。手写 Flow 的范围更广。
<!-- harmonyos-command-matrix:end -->

“由 Maestro 编排或转换”表示命令会交给已有的引擎或转换为其他操作。`doubleTapOn` 在这里转换成点击指令，配套鸿蒙驱动会把未设置间隔的双击交给 UITest。`action: clearKeychain` 虽然是合法别名，实际动作仍受鸿蒙限制。上表描述执行路径，不能据此推断每个参数组合、系统版本或机型都已实测。

| 写法 | 检查和运行时需要注意的地方 |
|---|---|
| `pressKey: Lock` | 上游枚举包含此键，当前鸿蒙驱动没有对应映射。 |
| `openLink` | `browser: true` 只接受 HTTP 和 HTTPS 链接，`autoVerify: true` 不可用。要确认链接是否生效，断言目标页中的内容。 |
| `launchApp` | `clearState` 会清除应用数据。`permissions` 与独立的 `setPermissions` 使用同样的权限条件。 |
| `setPermissions` | 需要 API 26 及以上和调试签名。一次仅处理一项已声明的 `user_grant` 权限，值为 `allow` 或 `deny`。 |
| `assertLightMode`、`assertDarkMode` | 仅核对系统设置。需要 API 20+ 和[显式启用的调试包](../examples/theme-probe/README.md)，离线检查不判断设备安装情况。 |
| `assertScreenshot` | [区域模式](visual-calibration.md#只比较图标)为 `required` 时，检查基准 PNG 和相邻的 `.regions.json`。两者都是回放依赖。 |
| `doubleTapOn` | 省略 `delay` 才能使用原生双击。显式设置间隔后，设备通信时延会影响两次点击之间的实际时间。 |

[独立 ArkUI 样例和六条 Flow](../examples/command-lab/README.md)可核对同名按钮、双击次数、最终输入内容、带参数的链接、滚动、进程重启和重试次数。先看页面的业务结果，再看退出码、报告和会话是否释放。

更新锁定版本后，使用配套源码构建 CLI，执行 `node scripts/export-flow-command-schema.mjs` 更新本表与插件数据。加 `--check` 只核对差异。该表不扩展 `agent.action` 的协议范围，接入方仍按 `agent.describe` 和 `agent.preflight` 判断设备能力。

### 哪些情况会停下

检查器沿用 Maestro 对简写、别名、选择器和 YAML 的解析。比如 `- tapOn: 登录` 和带 `text` 的展开写法都能解析。错拼的 `assertVisble` 必须报错。忽略这一行会让没有检查页面的用例看起来通过。

| 情况 | 处理与理由 |
| --- | --- |
| 语法非法，命令无法识别，或必经步骤的固定参数无效 | 阻塞。语法错误出现在条件分支中也要修正，解析期间还没有判断条件。 |
| 无条件依赖的子 Flow、JS、媒体或视觉基准缺失 | 阻塞。先查看诊断中的文件和位置，修复引用方或补上缺少的文件。 |
| 用例必定会执行 `setLocation` 等当前驱动明确不支持的命令 | 阻塞。移除该操作或在用例外准备好环境。 |
| 设备条件、表达式、可选步骤或本次运行才会产生的截图 | 能确认的部分照常检查。仍需执行时判断的部分保留原来的运行时校验，检查器可给出警告。 |
| 解析器异常、读取异常、输出协议不符 | 报告检查本身的问题。不能把整个文件标成语法错误，也不能默认为检查通过。 |

文件是否在装载时就要读取，取决于 Maestro 的命令实现。条件分支允许推迟判断是否要执行某一步。对于解析阶段就要读入的脚本和子 Flow，运行入口或依赖冻结仍可能在分支求值前拒绝缺失的文件。离线检查不运行用户的 JavaScript，不计算表达式是否为真，也不保证应用运行时会出现某个控件。

例如，`index: nope` 在需要点击的步骤中无法解析为索引，`index: ${ROW}` 则要等变量解析。`repeat.times: 0` 中的 `takeScreenshot: cart` 不能给下一步提供 `cart.png`。如果静态基准也不存在，检查器会报缺图。

### 写法合法，为什么还会停下

下面的用例可以解析。第一步会改变页面，最后一步却是一次无法执行的滑动。

```yaml
appId: org.example.offline
---
- tapOn: Login
- swipe: {start: "100,100", end: "100,100"}
```

在鸿蒙入口执行 `test`，检查器会在第 4 行返回 `INVALID_ARGUMENT`，连第 3 行的点击也不会派发。修复方式是指定不同的起止点。若坐标由控件位置或屏幕尺寸决定，执行时取得坐标后再判断。

这些规则由 `HarmonyOSCommandInputs` 提供给驱动和检查器。维护时先区分约束来自哪一层。

| 约束来自 | 检查依据 | 一个例子 |
| --- | --- | --- |
| Maestro 语法与编排 | 已解析的命令、来源位置、选择的套件和条件 | 未识别的命令会阻塞。`scrollUntilVisible` 的 `timeout: 10_000` 按 Maestro 数字写法读取为 10000 毫秒。 |
| 鸿蒙操作参数 | 与驱动共用的纯参数校验 | 擦除字符数为 0 到 10000，滑动时长要大于 0，启动应用传给 `aa` 的整数参数须在 0 到 2147483647 之间。 |
| 命令能力 | `agent.describe` 声明的实现范围与调用入口 | `assertScreenshot` 可在 CLI Flow 中执行。录制面板不能把它当作一次即时设备操作。 |
| 现场条件 | 只读的 `agent.preflight` 和执行期检查 | `clearState` 要看目标应用是否允许清除数据。控件此刻是否可见，仍需在相应步骤断言。 |

新增命令时应先明确驱动是否支持、允许从哪个入口调用，再为已知的参数限制增加共用校验。建议同时保留一条合法边界、一条确定失败和一条依赖设备或变量的用例。

## 批量检查与报告

假设 `orders.yaml` 和 `profile.yaml` 都通过 `runFlow` 引用 `common/login.yaml`。登录按钮的 `text` 拼成 `txet` 时，问题面板在登录文件处显示一条错误，展开能看到两个入口。JUnit 列出两个失败用例，每条都指向登录文件的实际行列。若同时把登录文件作为入口传入，报告里才会多一条用例。

从 Windows 便携包根目录执行以下命令。源码构建用户从仓库根目录运行同一脚本，去掉 `.\source\` 前缀和 `--cli-dir .\cli` 即可。

```powershell
node .\source\scripts\check-flow-syntax.mjs --cli-dir .\cli --junit .\reports\syntax.xml -- .\source\examples\component-collection\ci-smoke.yaml .\source\examples\visual-regression\stable-tab.yaml
$code = $LASTEXITCODE
```

| 退出码 | 报告如何解释 |
| --- | --- |
| 0 | 各入口语法通过。运行前仍可用 `harmonyos-check` 检查媒体、基准图和脚本依赖 |
| 1 | 至少一个入口或引用文件有语法错误。查看 `failure` 中的路径、行、列和错误码 |
| 2 | 无法读取的入口记为 `error`。检查器启动失败、输出不完整、参数错误或报告写入失败时，不得沿用已有报告判定本次结果 |

脚本需要 JDK 17、Node.js 22.12 或以上和配套 CLI。每批最多 200 个不同入口，接受明确列出的 `.yaml`、`.yml` 文件。多次传入同一路径只检查一次。执行限时 60 秒，进程输出上限 8 MiB。大批次或路径过长可拆开执行，每批使用新的报告文件名。省略 `--junit` 时只打印摘要和问题位置。套件筛选、动态表达式和页面断言请分别通过套件预检或实际回放核实。

## 共享结果

CLI 的 `--format json` 将一个对象发到标准输出。协议见 [flow-check-v1.schema.json](protocol/flow-check-v1.schema.json)。消费方同时核对状态、退出码和协议版本。不要从本地化报错文字中提取文件名。

| `status` | 退出码 | 消费方处理 |
| --- | --- | --- |
| `passed` | 0 | 没有发现静态问题，可继续下一项检查 |
| `deferred` | 0 | 有运行时待核验项，保留告警 |
| `blocked` | 1 | 有确定的输入或能力问题，先修复 |
| `error` | 2 | 排查检查器或环境，保留日志 |

命令行参数本身拼错、JVM 未启动、进程超时或崩溃时，可能没有协议对象。此时检查没有完成。诊断中的 `file` 为检查机的绝对路径，`line` 和 `column` 存在时从 1 开始。不要将绝对路径、应用截图或用户输入直接发到公开 Issue。

### 调用链

1. CLI 从入口文件或套件目录选取 Flow，保留工作区配置、标签和执行顺序。公共子 Flow 按引用关系加载。离线解析使用 Maestro 的命令映射，记录来源位置，跟踪递归引用并限制输入规模。
2. `HarmonyOsFlowCheck` 检查命令树、起止钩子、重试与子 Flow。能力判断与 `agent.describe` 共用声明。未出现在设备命令清单中的流程编排指令仍由 Maestro 解释。
3. `test` 在 HarmonyOS 执行路径中做前置检查。这样即使没从编辑器启动，也能在设备动作之前发现确定的错误。离线通过后，设备发现、会话登记、应用检查、运行和清理仍各自独立。
4. VS Code 从 CLI 取得诊断。Agent 和 CI 在已有的 JVM 解析进程中使用同一检查器，避免在 Node 中重写 YAML 规则。旧 CLI 缺少新入口时可用原有流程，旧版的语法通过不代表已经检查了基准图。
5. `assets` 提供本地文件线索，不能作为读取任意文件的授权。Agent 交接与 CI 固定输入时，分别核对源码根、链接、大小和摘要。脚本运行时自己读取的数据仍需显式准备。

### 修复后什么时候能重跑

在 VS Code 中，从**问题**面板打开报错的子 Flow，修改、保存后重新检查。比如主文件引用 `login.yaml`，子文件第 3 行写了 `assertVisble`，诊断应指向 `login.yaml` 的第 3 行。若检查进程中断、超时或没有返回有效结果，先查看 **HarmonyOS Recorder** 输出，不要据此改动 YAML。

交互式执行在设备发现前就被拒绝时，CLI 先写入本次尝试的最终结果。结果必须是 `blocked`，设备影响为 `none`，没有会话、启动时间和失败步骤，清理状态为 `complete` 且没有错误。随后才写入 `<attemptId>.not-started`。插件复核任务、设备、尝试标识和标记内容相符后才能重跑。已经进入会话的任务仍需核对原有的 `.released` 凭据。不要手工创建这两种文件。

### 检查范围和文件限制

| 对象 | 限制和处理 |
| --- | --- |
| 用例、脚本及目录 | 单个源文件至多 4 MiB。扫描和展开各有 32 MiB 的总量限制，展开至多 4,096 份文档，命令嵌套至多 64 层。过大的项目可以按目录拆分。 |
| 基准图 | 检查首帧能否解码。单张最多 16,777,216 像素和 32 MiB，一份报告内最多解码 67,108,864 像素和 128 MiB，同一路径只解码一次。超出预算只检查图片头和尺寸，发出 `SCREENSHOT_DEFERRED` 警告。 |
| Agent 交接和 CI 固定输入 | 可交接的资源受更小的限制。每个文件最多 4 MiB，静态资源最多 128 份。资源合计最多 32 MiB，Agent 交接时源码和资源共用这 32 MiB。 |

## 一次视觉回归

先看 [ComponentCollection 的示例](../examples/visual-regression/README.md)。用 `cropOn` 只比一个稳定控件，能减少状态栏、输入法和系统时间的影响。分辨率、主题、字体缩放、语言及应用提交仍应保持一致。

同尺寸图像沿用锁定版 Maestro 的比对算法。`thresholdPercentage` 表示允许通过的最低匹配百分比，默认 95，合法范围为 0 到 100，包含两个端点。匹配率达到阈值即通过。尺寸不同会单独报错，降低阈值解决不了尺寸差异。

失败报告按执行步骤关联下列图像。即使同一子 Flow 被重试，各次尝试也使用各自的步骤序号。

| 文件后缀 | 来源 |
| --- | --- |
| `-expected.png` | 本次断言读取的基准画面 |
| `-actual.png` | 真正参与这次比对的画面，已应用 `cropOn` |
| `-diff.png` | 同尺寸比对未过阈值时生成的差异图。白点代表计入差异的像素，黑点代表容差内的像素。尺寸不一致只保留前两张。 |

这些图归入运行产物中的 `assert-screenshot/`，继续使用已有的 `screenshot` 证据类型。一般失败截图可能晚于比对发生的时刻，排查像素差异时要看 `-actual.png`。确认产品改动符合预期后，再由人选择新基准并单独审核。自动重试、导出报告和 CI 运行都不更新基准。

要更换基准，可在 VS Code 命令面板选择**将 PNG 另存为视觉基准**，选中已复核的图片，再选择项目中的目标文件。覆盖现有基准需要二次确认。不要把运行证据目录当成基准目录。

扩展会先在独立线程解码临时副本。图片损坏、超出[解码限制](../packages/vscode/README.md)或目标在确认期间发生变化时，已有基准保持不变。保存到项目以后再随 Flow 一起提交，确保开发机和 CI 读取同一张图。

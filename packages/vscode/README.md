# Maestro HarmonyOS Recorder

在 VSCode 中查看鸿蒙手机截图和控件树，选择控件、执行操作，生成标准 Maestro YAML，再保存和回放。

首次准备完整工具链请按仓库 `docs/user-guide.md` 操作；维护扩展或桥接接口前可阅读 `docs/development-design.md`。

插件通过面板生成操作步骤，也提供 UITest 真机触摸录制和记录导入。回放由 HarmonyOSDriver 和 Maestro 执行。桥接协议见仓库 `docs/recorder-protocol.md`。

## 安装与配置

需要 VSCode 1.95 或以上版本、JDK 17，以及包含本项目补丁的 Maestro CLI。HDC 应能发现已授权的设备。可以使用本项目发布的 CLI 分发包，或按仓库 `docs/setup.md` 构建 `:maestro-cli:installDist`。

在 VS Code 扩展视图中选择“从 VSIX 安装”。v0.2.5 的附件名为 `maestro-harmonyos-recorder-0.2.5.vsix`。自行构建时选择 `packages/vscode/dist` 中生成的 VSIX。Java、HDC 和 Maestro CLI 需单独配置。[GitHub 附件](https://github.com/GeorgeGcs/maestro-harmonyos/releases/tag/v0.2.5) · [AtomGit 发行页](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/releases)

打开本地项目并信任工作区，在设置中配置：

| 设置 | 用途 |
| --- | --- |
| `harmonyosRecorder.cliDirectory` | 含 `bin`、`lib` 的 Maestro 分发目录；留空使用当前项目下 `.upstream/maestro/maestro-cli/build/install/maestro` |
| `harmonyosRecorder.javaPath` | Java 原生可执行文件；留空使用 VSCode 进程的 `JAVA_HOME` 或 PATH |
| `harmonyosRecorder.hdcPath` | HDC 原生可执行文件；留空使用 `MAESTRO_HARMONYOS_HDC` 或 PATH |
| `harmonyosRecorder.appId` | 连接时预填的测试应用 bundle 名称 |
| `harmonyosRecorder.abilityName` | 启动 Ability。留空时从已安装的应用查找入口，也可填写应用实际的 Ability 名称 |
| `harmonyosRecorder.moduleName` | 可选入口 module |
| `harmonyosRecorder.flowEnvironment` | 运行文件或套件时传给 Maestro 的 `NAME=VALUE` 数组，参数可能出现在本地产物里 |

扩展不会执行 `config.local.ps1`。在终端加载的临时环境不会自动传入已经启动的 VSCode；这时直接填写 Java 和 HDC 路径即可。多文件夹工作区首次使用时选择一个项目作为产物目录。

首次接设备，或更换 CLI 后，可在命令面板执行 **HarmonyOS: 检查运行环境**，选择设备并填写应用包名。在 **HarmonyOS Recorder** 输出面板查看 CLI、应用 Ability、设备占用和 UITest 的只读检查结果。锁屏状态无法从当前接口确认时会显示 `unknown`，请观察设备屏幕后再运行。

## 准备 HAP 后运行

v0.2.4 起可在命令面板选择 **HarmonyOS: 准备 HAP 后运行 YAML 或套件**。配套 CLI 的 `test --help` 应列出 `--harmonyos-prepare-hap`。普通录制和回放仍使用已安装应用。

在 VS Code 的**用户设置**中填写下面的对象。路径指向本机已审核的 HAP，版本和摘要用该构建的实际值。插件忽略工作区中提供的安装路径和覆盖策略。

```json
{
  "harmonyosRecorder.hapPreparation": {
    "file": "D:/smoke/entry.hap",
    "bundleId": "org.example.counter",
    "versionCode": 1000000,
    "sha256": "<64 位十六进制构建摘要>",
    "replace": false
  }
}
```

执行 **HarmonyOS: 准备 HAP 后运行 YAML 或套件**，选择入口和设备。确认框列出目标设备、包名、版本、绝对路径、摘要和覆盖策略。选择取消不会申请安装。重跑也会重新确认。同名应用存在时默认停止，确需更新才将 `replace` 改为 `true`。

入口 `appId` 可写包名，或通过 `harmonyosRecorder.flowEnvironment` 绑定，例如 `["BUNDLE_ID=org.example.counter"]`。测试目录下的 `hap-receipts/device-1.json` 用于核对安装。缺少匹配的成功回执时，插件不会仅凭 CLI 退出码确认通过。详见[准备签名 HAP](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/blob/main/docs/user-guide.md#准备签名-hap)。

在 Flow 中输入命令或将鼠标移到命令名上，可查看实验功能的设备条件及限制。比如 `setPermissions` 会提示最低 API、调试签名和权限类别。悬停不连接设备，也不会把相同的选择器文字当成命令。实际执行仍由 CLI、应用和设备能力决定。

## 录制、调试与报告工作台

用 v0.2.5 配套的 CLI 和扩展执行 **HarmonyOS: 打开流程录制**。顶部的三个页签共用同一次运行。

- **操作录制**　从截图或控件树选中目标，核对匹配数量后点击。页面变化时可预览建议断言，点“加入断言”才会执行。撤销只改草稿，不会撤销设备上的操作。
- **运行调试**　选择已保存的入口，启动调试。单击代码行号旁的断点区，可以停在子 Flow 内。暂停时可同时查看 YAML、调用栈、只读变量和最近的设备画面。预览帧与命令异步采集。
- **执行报告**　点选步骤核对源码、耗时和可用截图。失败时可以查看原因、日志和导出 HTML。看到设备已释放后再重跑。

在本机浏览器也可以使用这三个页面。使用发行包时，[解压 VSIX 后直接启动](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/blob/v0.2.5/docs/workbench.md#选择入口)。若从源码运行，先在 `packages/vscode` 执行 `npm ci --ignore-scripts` 和 `npm run compile`，再启动一次性会话。路径请换成本机可信项目和配套的 CLI 分发目录。

```powershell
node dist/src/web-workbench.js --root D:/smoke --cli D:/maestro-cli
```

浏览器入口只监听 `127.0.0.1`，请勿分享终端打印的链接。Flow 和脚本以当前用户权限运行。关闭或刷新页面会结束本次会话，请先保存草稿。真机触摸录制、HAP 安装和历史回放仍从插件操作。完整示例见仓库 `docs/workbench.md`。

### 回看同一行的多次执行

下面的功能需要从同一份新源码构建 CLI 和扩展，已发布的 v0.2.5 没有「完整 Trace」开关。

1. 在工作台勾选 **完整 Trace**，运行保存好的 YAML。普通回归建议关掉，额外截图和读树会拖长每一步，也可能记录到业务数据。
2. 在 **执行报告** 中输入子 Flow 文件名。点选具体一次执行，切换操作前、操作后或失败画面，点控件行查看位置，也可以在图上点选。订单列表换序时，查看 `orderCardB / order.open`，就能看出按钮是否跟着订单 B 移动。同名、无法确定归属的节点不做配对。
3. 要在设备上检查某次已通过的点击，点 **调试到所选步骤**。核对设备、入口和目标行，再确认。它会从头执行，目标之前的操作会再做一遍。同一行执行两次时，选第二次就停在第二次之前。只对本轮已保存的单入口开放，需要设备已释放、输入回执可核对，源码和依赖保持原样。
4. 只看旧报告时，断开录制会话，点 **历史回看 → 只读打开**。点图、筛选、翻步都只读本地文件。点 **退出回看** 回到本轮。详见[回看操作前后画面](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/blob/main/docs/workbench.md#回看操作前后画面)。

## 在 VS Code 逐步调试 Flow

安装 v0.2.5 配套的插件与 CLI，打开本地项目并保存入口和子 Flow。也可使用同一次源码构建的插件与 CLI。调试需要支持 `--harmonyos-debug-port` 的 CLI。

1. 打开入口 YAML，在命令起始行左侧单击添加断点。也可以先给 `runFlow` 引用的子文件设置断点。未加载的文件会暂时显示空心断点。
2. 执行 **HarmonyOS: 调试当前 Flow**，选择测试设备。默认在第一条 YAML 命令执行前停住。点击 **继续**（F5）运行至下一个断点。需要检查点击前的界面，就在 `tapOn` 所在行设置断点。
3. **单步跳过**（F10）执行当前命令，**单步进入**（F11）可进入子 Flow 或循环，**单步跳出**（Shift+F11）在外层下一条命令前停住。单步跳过和跳出期间遇到已设置的断点仍会停下。暂停请求等正在执行的命令结束后生效。
4. 在“运行和调试”中查看调用栈和变量。修改过 YAML 时先停止，保存后再启动。停止或断开调试会走回放清理流程，面板显示设备释放后再重跑。

**查看失败现场**　源码版在「执行报告」中提供只读回看。选中失败步骤，点「查看失败现场」，可以核对本次尝试的前后画面、采集时间、简单选择器的匹配数和等待结果。缺图时不会补拍。点「返回步骤列表」退出。只有明确确认调试才会重新执行。

**从报告调试断言**　打开本轮「执行报告」，选中失败的断言，再点「调试到失败步骤」。核对设备和入口。确认后从头执行，之前的点击和输入会重做，到对应的断言执行前暂停。循环中重复出现同一行时，按实际执行次序匹配。已有断点继续生效。入口或依赖有改动时，保存并重新运行。请使用单个已保存的入口，确保设备已释放。[按示例操作](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/blob/v0.2.5/docs/workbench.md#对照失败现场)

要查看参数和脚本输出，可在本机 VS Code **用户设置**里列出非敏感变量。默认只显示当前步骤、序号和调用深度。

```json
{
  "harmonyosRecorder.debugVariables": ["CITY", "output.count"]
}
```

调试器只读当前作用域的环境变量和 `output` 一级标量，不运行表达式，不读取对象属性。最多 32 项。密码、令牌等敏感名称会遮盖，过长或包含控制字符的值也会遮盖。不要把业务隐私或凭据加入列表。工作区和 `launch.json` 无权扩展此列表。调试值只经本机连接发到变量面板。普通 CLI 日志、截图和 Flow 原文件仍可能含有测试数据。

需要固定入口，可以在 `.vscode/launch.json` 的 `configurations` 中添加下面一项。`stopOnEntry` 设为 `false` 后，只在命中断点或手动暂停时停住。

```json
{
  "type": "maestro-harmonyos",
  "request": "launch",
  "name": "调试按钮页",
  "flow": "${workspaceFolder}/examples/component-collection/ci-smoke.yaml",
  "stopOnEntry": false
}
```

调试入口只接受一个已保存的本地 YAML 文件。暂不支持条件断点、日志断点和调试控制台求值。暂停期间设备仍被当前会话占用，设备动画、锁屏计时和应用自身的网络请求会继续。性能统计请用普通运行。

## 录制与回放

1. 从命令面板执行 **HarmonyOS: 打开流程录制**，点击“连接设备”，选择 HDC 设备并填写应用和 Ability。
2. 点击“启动应用”，等待截图和控件树更新。截图是按操作刷新的，不是视频流。
3. 点击截图只会选择控件，不会直接操作手机。确认高亮位置后点击“点击控件”或“断言控件可见”；也可在控件树里选择父节点或其他节点。

4. 输入文字、滑动、返回或保存截图步骤。只有桥接确认执行成功的步骤才追加到 YAML。操作已成功而后续截图刷新失败时，步骤保留；手动刷新即可，不要重复点击。
5. 点击“保存 YAML”生成完整 Flow。若目标文件在编辑器中有未保存的修改，请先保存修改或另选文件名。也可直接“回放流程”：插件先关闭录制会话并确认设备锁释放，再启动 CLI 回放当前步骤。回放结束后可重新连接继续录制。

选中控件后，插件会列出可用的 ID、文字和提示，标明来源和匹配数。配套 CLI 在已有快照上按回放规则查找，不为预览重新取树。选择一个唯一候选，复制和录制都会使用它。例如按钮写着“确定”，另一个图标的无障碍文字也是“确定”，就需要换一个标识。旧版 CLI 仍可使用，面板只在本地估算匹配数。

像 `View(6)@0x12345678` 这样的运行时 ID 会随组件重建改变，录制时跳过。需要把无障碍文本用作候选时，在同一环境为 VS Code 和回放 CLI 设置 `MAESTRO_HARMONYOS_ACCESSIBILITY=true`。先在目标设备验证扩展布局可用。设备不支持时撤销设置，再用普通布局选取控件。

控件优先按唯一 ID 或文字定位。需要按坐标操作时，先在截图上点选位置，再点“按所选坐标点击”。从控件树改选节点会清除先前的坐标。坐标受设备尺寸和布局影响，跨设备流程应优先使用控件定位。页面旋转或尺寸改变时请断开并重新连接。

输入通过 UTF-8 JSON 标准输入传给桥接，避免 Windows 命令行编码改变文字。桥接负责生成和执行同一条 YAML；不能安全表示的内容会明确拒绝，不会悄悄改写。可见文字断言可用于检查输入结果。

插件提供 `maestro-flow`、`maestro-tap` 和 `maestro-assert` 三个 YAML 片段，使用 VSCode 的 YAML 高亮。生成的文件可以继续手工编辑，再从面板运行。点击“回放流程”执行当前面板中的步骤。

### 跟踪一个选择器

两个控件都叫“查看”而且 ID 相同时，展开选择器列表。带「容器内」的项目会写入标准 `childOf` 条件。容器 ID 在全页唯一，按钮在容器内唯一，才会出现这个选项。可用[订单换序样例](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/blob/main/examples/command-lab/README.md#录制两个同名的按钮)试录。没有稳定容器时不会擅自按行号或坐标选择。

选择控件，确认 ID 或文案只匹配一项，点「跟踪定位」。后续刷新只核对同一个条件。选择器从一项变成两项、被弹窗遮挡或所在的 WebView 变化时，面板会显示原因。跟踪不产生 YAML，也不触发额外取树。连接旧版 CLI 时只显示它支持的录制功能。

可以用[源码仓库](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos)里的 `examples/command-lab` 试一下。选「选择 A」的 ID，点「文案」后刷新，再点「重名」后刷新。前一次应仍然命中一项，后一次应显示 `1 → 2`。要换目标，先选新控件，再点「改为跟踪此项」。

### 录制时检查页面变化

使用同一版本的 CLI 和插件才能看到页面变化建议。

假设从商品列表点进详情，页面多了 `productTitle` 和「加入购物车」按钮。面板会在「选择与操作」里显示一个候选，优先选新出现的标题 ID。

```yaml
- assertVisible:
    id: "\\QproductTitle\\E"
```

点 **验证并加入断言** 后，CLI 会重新检查设备当前画面。只有控件仍然唯一命中且断言通过，才会把这一步写进流程。点 **忽略**、刷新画面或继续操作，原建议就会消失。

判断依据是目标应用前后两幅画面里的控件。至少两个标识消失、两个新增，且变化总数达到两幅画面不同标识总数的一半，才提示可能发生了页面切换。应用弹窗另行判断。切换一个开关、输入或滑动不会单凭这些动作生成断言。遇到不提供应用归属的旧版 CLI，仍可手动断言。

面板会优先选稳定的控件 ID，遇到 UUID 等临时标识时更倾向于唯一的固定文案。输入框优先选择 ID 或提示语。仍可手动点选其他唯一候选。

### 保留重复动作的次数

连续点三次同一控件后，可勾选「把相邻相同的控件点击或滑动写成 repeat」。面板中的步数仍按原操作统计。预览、保存与回放共同使用下面的写法。

```yaml
- repeat:
    times: 3
    commands:
      - tapOn:
          id: "\\QaddOne\\E"
          retryTapIfNoChange: false
```

取消勾选可随时恢复逐条显示。这个选项也用于下一次触摸录制或导入。只合并完整内容相同的相邻控件点击和滑动。坐标点击、输入、断言、截图以及带核对注释的动作都分开保留。不会跨越触摸记录中跳过的事件合并。

### 核对混合页面

录制面板会列出当前应用的窗口和原生 Web 控件数量。比如页面上有两个网页，先在应用里给目标 Web 设置唯一 ID，在对应 HTML 中加上同值的 `<meta name="maestro-webview-id" content="probe-secondary">`。

在测试应用中打开 ArkWeb 调试，为该应用进程建立 HDC 转发。启动 VS Code 的进程需继承 `MAESTRO_HARMONYOS_ARKWEB_PORT`、`MAESTRO_HARMONYOS_ARKWEB_BUNDLE`、`MAESTRO_HARMONYOS_ARKWEB_WEBVIEW_ID` 和 `MAESTRO_HARMONYOS_ARKWEB_PAGE_URL`。后两项分别填控件 ID 和调试页面的完整 URL。

刷新截图后，指定控件唯一且能确认所属窗口时，点「核对网页」。面板会分别提示转发失效和页面不匹配。核对只对当前截图有效，换页后要刷新，CLI 回放会重新检查。普通原生录制无需打开调试或配置转发。

## 在 VS Code 里录制真机触摸

使用本分支配套的插件和 CLI，设备列表显示可用、忙碌、离线或待核查。选择设备时只查看状态，开始录制或运行时才取得会话。同一电脑上的 CI、鸿测和编辑器应共用一个已创建的本地状态目录。可在 VS Code 用户设置中指定 `harmonyosRecorder.deviceStateDirectory`，或继承 `MAESTRO_HARMONYOS_SHARED_DEVICE_STATE`。两者同时存在时必须指向同一目录。

触摸录制从启动前到确认清理期间独占设备。编辑器异常退出后，重新选择标记为“待核查”的原设备，按提示核对上次触摸录制。若属于其他任务或无法确认原进程已停止，请先处理对应会话，保留原始记录。旧版 CLI 仍可列出设备和回放已有 Flow，开始直接触摸录制时需要配套 CLI。

在 v0.1.5 平板复测中，先用触摸录制生成点击与滑动，再加入面板记录的输入和断言。四步 YAML 在同一设备回放通过，用时 26 秒。该次触摸源为系统注入，原始滑动使用平板坐标。[用例和证据](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/blob/main/docs/requirements-evidence.md)

在测试设备打开目标应用。在录制面板点击 **开始录制**，选择设备和应用包名，等面板显示「正在录制」后再用手指操作。录制最长两分钟。部分设备会延迟输出操作日志，最终生成的步数以停止后的记录为准。请在整个录制期间保持目标测试应用前台。

点击 **停止并生成 YAML**。插件确认设备端录制进程结束并读取记录后，会在工作区的 `artifacts/recorder/touch-*/touch-flow.yaml` 打开生成的文件。检查步骤并保存修改，再点 **回放触摸流程**。回放失败时可查看错误原因、源码位置、截图和日志。停止回放后，等到「设备已释放」即可继续重跑。

面板可勾选 **将断言建议写成注释**。只在点击前后均有目标应用布局，且新页面有唯一、稳定的 ID 时生成注释。核对后取消 `# - assertVisible:` 和下一行 `#     id: …` 的注释即可执行。触摸录制期间插件不会替你执行断言。这个开关和 `repeat` 开关默认关闭，切换时不会修改已保存的文件。

首次点击用录制开始前的控件树核对，后续点击使用同一段录制中上一动作的布局。只有动作编号连续、目标所属应用与窗口一致、类型与边界等信息吻合时，才用完整节点的属性补齐事件。优先选唯一的稳定 ID，再看文字和提示。遇到 ID 和文字各自重名时，会检查两者能否在同一个节点上唯一命中。仍有同名项时可以用唯一父控件限定 `childOf`。选父容器代替图标前，还要确认容器中心落在原图标内。

证据不足时保留坐标和原因。使用面板的「回放触摸流程」会先提示核对坐标，建议在关键点击后补一条断言。滑动保留原始起点、终点和时长。

在 HarmonyOS 7.0.0.111 手机的 HMOS 代码工坊上，从 VS Code 录入两次实际手指滑动、生成两条 `swipe` 并在同一台手机回放通过。

在 HarmonyOS 7 平板的 HMOS 代码工坊录制一次注入的「设置」点击，生成的 `tapOn` 使用文本选择器。同一份 YAML 通过 Maestro 语法检查并在手机回放通过。

在 API 22 模拟器的 ComponentCollection 中，从 VS Code 面板录制三次注入的点击，均生成 ID 选择器。由同一面板回放通过，录制和回放均确认设备已释放。

如果 VS Code 退出或设备断开，重新连接、开始录制或回放时，插件会检查上次录制。确认已停止且文件归属可核对时，插件先把非空原始记录存到工作区，再释放设备。恢复的文件位于 `artifacts/recorder/touch-recovery-*/uitest-record.log`，可从命令面板导入。若原件仍在写入、无法确认归属或本地保存失败，设备上的文件会保留。前台录制与回放共用该面板，请避免同时从其他工具操作同一设备。

## 导入已有触摸录制

插件会核对已停止录制的归属。原始事件超过 4 MiB 时，插件会把整份记录和同次控件树保留在设备的专属目录，并释放录制入口。面板和输出日志会显示文件路径。可用 `hdc -t <设备序列号> file recv <设备文件路径> <本地文件>` 取回原件，按需要从中整理要导入的片段。

在测试设备上打开目标应用。在终端用 `hdc -t <设备序列号> shell uitest uiRecord record` 开始，执行测试手势后按 Ctrl+C 停止。用 `hdc -t <设备序列号> shell uitest uiRecord read` 读取，保存为 UTF-8 的 `.jsonl` 文件。原始操作记录保存在设备的 `/data/local/tmp/record.csv`，开始前请确认这个文件可以由本次测试使用。[华为 UITest 操作录制说明](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/uitest-guidelines/)

从 VS Code 命令面板运行 **HarmonyOS: 导入设备触摸录制**，选择文件并确认应用包名。插件使用相同规则将单指点击和滑动转换为标准 Maestro YAML，并显示跳过的记录数。如果原始记录由插件保存，可以把同次录制的 `uitest-layouts.json` 放在记录旁边，导入时会校验它与原始记录是否对应。记录中的应用包名为空时，以手动确认的应用为准，请只录制该测试应用。

在 HarmonyOS 7 平板（UITest 7.0.0.1）上，已验证手指滑动可以导出、转换为 YAML，并用 CLI 在同一设备上回放。点击转换已有测试覆盖。

## 看运行进度、停止与重跑

1. 在“运行与证据”中点击 **运行 YAML 或套件**，选择已保存的 YAML 或套件目录，再选择设备。已经连接录制设备时，插件会先断开录制会话并确认释放。
2. 面板显示主 Flow、子 Flow 和最近步骤。编辑器跟随正在运行的 YAML 行。同一子 Flow 多次执行时按步骤编号区分；重试中的步骤显示尝试次数。
3. 运行结束后，点击步骤可查看本次执行的 YAML、执行前和执行后画面。点击失败步骤或 **查看失败证据**，可同时查看失败时画面、错误信息、日志末尾和原文件入口。可见性断言还会显示等待条件、实际耗时和生效的查询预算。重试共用同一 YAML 行，截图和等待记录各归自己的尝试。

4. 回放结束后，有完整清单的运行可以点击 **导出证据包**，选择 HTML、ZIP 或 JSON。HTML 可以跳到首次失败、通道回退或最慢步骤，ZIP 解压后打开 `index.html`。JSON 只含运行标识、状态、命令名、行号和统计数据。请使用新文件名。打包 ZIP 需要 PowerShell 7。
5. 点 **停止任务** 后，插件最多等 45 秒让已就绪的 CLI 停止并收尾。到期会请求终止本轮本机进程，并将设备释放标为未确认。面板提示设备已释放后，可用 **重跑** 沿用上次的路径、设备和参数。回放读取磁盘文件，请先保存本次要用的 YAML 和脚本。
6. 需要看设备画面时勾选 **预览设备画面**。面板优先使用 Flow 已取得的截图，空闲时也能采样，两帧至少间隔两秒。面板隐藏时暂停预览。

在步骤里可以分别看到设备操作回执和控件树的读取记录。RPC 失败后换 HDC 取树，不会因此再点一次。若回执未知或日志无法核对，重跑前请检查应用，尤其是提交、支付一类操作。早期 CLI 没有这类记录时，仍可查看已保存的截图、YAML 和日志。

设备返回的应用崩溃、卡死事件会显示在 **查看失败证据** 中，并链接到包含系统详情的报告。能够核对到某次步骤执行的事件也会出现在该步骤证据里。面板会分别显示原始步骤错误和系统故障。

在本机用户设置填写 `harmonyosRecorder.hostRecordingFfmpeg`，Flow 中的 `startRecording` 和 `stopRecording` 就会用主机 FFmpeg 生成无声 MP4。预览和录屏同时开启时复用采集通道。显式截图继续归档到各自的步骤。

用户设置 `harmonyosRecorder.hostRecordingDeduplicateFrames` 默认沿用 CLI 环境变量 `MAESTRO_HARMONYOS_HOST_RECORDING_DEDUPLICATE_FRAMES`。选 `true` 会跳过连续且字节相同的 PNG 帧，保留画面停留时长。选 `false` 保留每一帧。将设置重置为默认值即可恢复继承。

从 v0.1.8 起，有未保存文件时，插件先向配套 CLI 查询本次目录套件实际选中的 Flow，再检查套件配置、子 Flow 和 `runScript` 脚本。包含规则选中的隐藏目录也会检查。被排除且未被引用的文件可以留着草稿。若旧 CLI 无法返回清单，请先保存修改，或换用同版 CLI。面板缺少设备释放凭据时会提示检查会话。

## 查看哪些入口引用了子 Flow

在资源管理器中多选一个或多个套件目录，右键 **HarmonyOS: 载入测试套件**。选中改动的 YAML、脚本或图片，右键 **HarmonyOS: 查看受影响的 Flow**。展开 **Flow 引用与复测** 可以跳到调用行，检查相关入口语法或另存清单。也可以在 `harmonyosRecorder.flowSuites` 中配置工作区相对目录。动态引用或已移动的文件会提示完整复测。此功能需要配套新 CLI。示例和范围说明见仓库内的 `docs/flow-impact.md`。

## 在测试侧栏运行和复测

用 Git 管理用例时，在资源管理器里选套件目录，执行 **HarmonyOS: 按 Git 改动分析复测范围**。用 `HEAD` 查看未提交的修改，或选已经拉取的 `origin/main` 连同分支提交一起看。工具只读取本地仓库。保存修改后，在“Flow 引用与复测”里核对引用路径，点 **运行建议复测的 Flow**。确认窗口会标出部分运行和录屏入口。没有命中时不会连接设备。

同一次操作选了多个套件，插件会先重新核对输入，再依次用同一台设备回放。多台设备分担用例时，用配套 CLI 的 `harmonyos-plan` 和 `test --shard-split`。

载入套件后，可在 VS Code 的 **测试** 视图运行整组或选择可独立执行的入口。取消、停止和设备释放沿用原回放链路。标记“建议复测”的入口供选择，点击“运行全部测试”会运行所有已载入入口。

在录制面板中打开 **历史失败与复测**，选择当前工作区的回放记录，查看运行时 YAML、截图和日志。只有确认发生断言失败、输入可核对且设备已释放，才可以用当前文件手动复测。动态引用、套件配置、顺序依赖或执行不确定时，优先核对现场和执行记录。旧报告不补写，复测产生新目录。

## 批量检查、快速修复和跳转

在同一个工作区目录中多选 YAML 文件，右键选择 **HarmonyOS: 批量检查 Flow 语法**。也可以从命令面板选取文件。每批最多 200 个入口，一次调用配套 CLI，不连接设备。检查期间可取消。入口、子 Flow 或脚本有未保存的编辑时，请先保存再检查。

源码版在 VS Code 的「问题」里保留 CLI 给出的错误码、位置和原文。目标文件已在编辑器里打开并保存时，展开不支持的命令或参数错误，可查看适用的「鸿蒙参数说明」。例如 `launchApp.clearKeychain: true` 会提示钥匙串限制。关闭的子文件仍可通过错误位置打开。

两个入口引用同一份出错的子 Flow 时，问题面板合并相同的错误，展开可看到入口。编辑其中一个入口，另一个入口的诊断仍然保留。把光标放到拼错的键名上，按 `Ctrl+.` 查看修正建议。当前命令和参数只有一种相差一个字符或交换相邻字符的候选时才会给出建议。修改后仍需手动保存。

要打开引用文件，在 `runFlow`、`retry.file` 和 `runScript` 的相对路径上按 F12。只定位当前受信任工作区目录内已存在的 YAML 或 JavaScript 文件。变量路径、工作区外文件和普通文本不提供跳转。

从 v0.2.1 起，批量检查使用配套的 Maestro 2.14.0。需要核对截图基准、媒体、脚本路径或整个目录时，仍用 **检查 Flow 语法**。配套源码版会在同一次平台检查里补充错误位置。遇到缺少行列的旧版响应，单文件检查仍会尝试补查。编辑时可悬停查看按键、链接和启动参数的限制，完整表格见源码仓库的 `docs/flow-check.md`。

## 离线检查与视觉基准

从命令面板运行 **HarmonyOS: 检查 Flow 语法**，或在资源管理器右键选择 YAML 或套件目录并运行同一命令。触摸录制完成后可点击 **检查录制 YAML**。先保存本次涉及的 Flow 和脚本。检查无需连接设备。

配套 CLI 的 `harmonyos-check` 会检查完整 Flow、子 Flow、脚本引用、媒体和截图路径等。**问题（Problems）** 面板按文件显示错误和警告，点击可跳到对应行。动态表达式可能需要运行时确认，警告不会阻止回放。开启 `harmonyosRecorder.checkSyntaxOnSave` 后，保存带 `appId` 的本地 YAML 会自动检查。详情和已识别的资源路径可在 **HarmonyOS Recorder** 输出面板查看。

回放时，若 CLI 在建立设备会话前发现阻塞项，插件核验本轮未启动凭证后会显示“检查未通过，未占用设备”。修正并保存后可直接 **重跑**。已启动的会话仍需确认设备释放。

若 CLI 明确不支持离线检查，插件会对单个文件改用 `check-syntax` 检查语法。此时套件目录检查需要升级 CLI。工具启动失败、超时或返回无效数据时，请查看输出面板中的检查器错误。要单独检查一段命令，可在支持 `--fragment` 的配套 CLI 上运行 `maestro check-syntax --fragment 文件路径`。

点击 **将 PNG 另存为视觉基准**，手动选择原图，再选择用于 `assertScreenshot` 的目标 PNG。已有基准需要明确确认后才会覆盖。请选择运行证据目录以外的路径，回放不会自动更新基准。

保存前，扩展会在本地解码所选 PNG，无需连接设备或启动 CLI。单张图片最大 32 MiB，每边最多 16,384 像素，总像素数最多 16,777,216。每通道 16 位的图片最多 8,388,608 像素。图片损坏、超过限制或解码超时时，原图和已有基准保持不变。

视觉断言失败后，点击 **查看失败证据** 或对应的失败步骤。面板保留普通步骤截图，另行展示同一次断言的基准图、实际图及可用的差异图。差异图中的白色像素表示差异超出容差。尺寸不一致时仅显示前两张。预览会核对证据索引和文件摘要，每张图片上限为 4 MiB。较大图片可从 **打开本轮产物** 中查看。

**校准视觉断言阈值** 可以在不连设备的情况下试算。选择同一设备、同一裁剪区域的基准图、正常样本和应该检出的图片。正常和变更两组各至少 1 张，合计最多 16 张。结果页可改阈值、展开差异图，查看误报和漏检。两组匹配率重叠时请先检查裁剪区域。试算不会写回 YAML 或覆盖图片。请使用与插件同版的鸿蒙 CLI。

## 产物与失败

v0.1.6 发行附件提供常用命令和参数提示。v0.1.7 使用锁定的 Maestro Flow Schema 提供离线补全。在带 `appId` 和 `---` 的 Flow 中，`childOf` 和 `scrollUntilVisible.element` 等嵌套选择器会提示字段，`swipe.direction` 会列出方向。设备支持哪些操作，可在「检查运行环境」中查看。

每次连接和回放分别写入当前项目的 `artifacts/recorder/` 唯一目录。回放面板刚录制的步骤时，使用的 YAML 在回放目录的 `recorded-flow.yaml` 中。运行已有文件时直接使用选定的 YAML。两种回放的 `cli.log` 和运行产物都可以通过“打开产物”查看。

使用 v0.1.2 或兼容的适配 CLI 时，可跳到本次运行的 YAML 快照对应行，并打开报告中属于该失败步骤实例的截图或日志。YAML 快照保留执行时的内容，便于对照重试及子 Flow 中的实际步骤。遇到启动失败、证据未生成或产物已清理时，仍可查看回放控制台日志。

录制操作超时会结束桥接进程。若操作结果不确定，请先检查手机，再重新连接。关闭录制面板会关闭录制会话；已开始的 CLI 运行可在重新打开面板后继续查看。关闭编辑器前应先保存录制的 YAML。

当前只支持本机 HDC 设备。VSCode Remote 中需要在运行扩展的主机上配置 Java、HDC 和 CLI；未开展远程主机兼容测试。截图、设备标识和应用内容都在本机处理，分享产物前检查其中的个人信息。

## 开发与验证

扩展开发使用 Node.js 22 或以上版本；同时构建 Maestro CLI 时使用 Node.js 22.12 或以上，以满足其前端资源依赖。本次在 Node.js 24 和 VSCode 1.140 的 Windows 环境验证。

```powershell
npm ci --ignore-scripts
npm test
npm run package
```

单元测试覆盖 JSON 通信、UTF-8 分块、请求串行、错误和超时、截图坐标、过期节点、成功步骤保留，以及回放前释放设备会话。测试使用模拟桥接，不操作手机。

Maestro 上游更新后，在仓库根目录构建 CLI，再运行 `node scripts/export-flow-command-schema.mjs` 更新插件附带的 Schema。Windows 构建用实编译的 CLI 核对这份数据，再在独立 VS Code 配置中从成品 VSIX 加载插件，检查嵌套枚举补全和跨目录子 Flow 的保存保护。可用 `scripts/ci/test-extension-package.ps1 -VsixPath <文件>` 单独运行此检查。

使用本机 VSCode 运行隔离 ExtensionHost 检查：

```powershell
$env:VSCODE_EXECUTABLE_PATH = '你的 Code.exe 完整路径'
# 可选，使用支持 harmonyos-check 的配套 CLI 运行跨文件诊断与目录检查
$env:MAESTRO_TEST_CLI_DIRECTORY = '你的 Maestro installDist 完整路径'
$env:MAESTRO_TEST_FLOW_CHECK = '1'
npm run test:extension
```

此命令不下载编辑器，测试用户目录和扩展目录放在 `dist/extension-host/`。它检查扩展激活、命令注册、面板创建、YAML 语言和关闭，不代替真机录制回放。实际设备与 Webview 端到端结果记录在仓库 `docs/progress/`。

如需通过已打包扩展测试工作台，在专用测试设备上安装 ComponentCollection，回到“组件”首页，并配置上述 CLI 路径。测试会点击设备并产生一条预期失败的断言。将 VSIX 解压至单独目录后运行以下命令。

```powershell
$env:MAESTRO_TEST_DEBUG_DEVICE = '<HDC 设备 ID>'
node dist/test/runExtension.js D:/vsix/extension --device-workbench
```

将 `--device-workbench` 换成 `--device-scoped` 可测试同名按钮。先在专用设备上安装并打开[操作核对样例](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/blob/main/examples/command-lab/README.md)。测试会重启样例，跟踪订单 B，换序后选 A，保存 5 步 YAML 并回放。检查生成文件含两处 `childOf`，没有坐标点击。测试还会打开本轮和历史报告，对照按钮换序前后的位置，并核对运行记录只有一份。

`--device-debug` 可单独验证 VS Code 原生调试。`--device-busy` 用于本地 Web 已占用同一设备时的互斥检查，需在 Web 点“连接”后单独执行。

运行时没有额外 npm 依赖。TypeScript、VSCode 类型、ExtensionHost 测试器和 VSIX 打包器仅作为锁定版本的开发依赖；VSIX 仅包含编译后的运行代码、静态面板文件、片段和许可证。

# 智能体调用协议

更新日期：2026-10-30。本文确定能力查询、运行结果、失败证据和取消交接的共同约定，供执行端与调用方实现。

**当前状态：v1 的十个接口和 v2 的受控恢复已接入源码。** 重新构建本仓库的 CLI 后，`harmonyos-bridge` 默认提供 v1；显式协商 v2 才增加 `agent.recover`。CLI Flow 和设备矩阵继续输出 v1 运行结果与证据索引。现有 VSCode 继续使用[原录制协议](recorder-protocol.md)。格式定义见 [v1 Schema](protocol/agent-v1.schema.json)、[v2 Schema](protocol/agent-v2.schema.json)和[协议示例](protocol/examples)，实际验证范围见[进展记录](progress/2026-10-29.md)。完整调用方实现见 [Node 客户端示例](../examples/agent-client/README.md)。

本版不把 HDC 客户端被中断当成手机端命令已经停止。动作已派发但设备端清理无法确认时，结果保留 `effects=possible`、`cleanup.state=unknown`，会话不会返回 `handoffReady=true`。调用方应按恢复约定核对旧会话；不能因取消请求成功而自动重跑，也不能绕过未确认的恢复记录接管设备。

## 1. 版本与通信

协议名为 `maestro.harmonyos.agent`。`schemaVersion` 支持整数 `1`、`2`，新连接默认 v1。JSONL 请求保留现有封包：

```json
{"id":1,"method":"agent.describe","params":{}}
```

上述首条请求选择 v1，`methods` 保持原有十个方法，不包含恢复接口。使用 v2 时，第一条 `agent.*` 请求必须改为：

```json
{"id":1,"method":"agent.describe","params":{"schemaVersion":2}}
```

协商成功后，该连接所有 `agent.*` 成功响应文档均为 v2；`methods` 增加 `agent.recover`。第一条已受理的能力查询或其他 `agent.*` 请求固定版本，之后不能切换；切换请求返回 `PROTOCOL_VERSION_FIXED`。协商后再次查询 `agent.describe {}` 保持当前版本。使用不支持的版本返回 `UNSUPPORTED_PROTOCOL_VERSION`；旧分发包也可能返回 `INVALID_PARAMS` 或 `UNKNOWN_METHOD`，需要恢复能力的调用方应停止并更新分发包，不能默默降版后继续。

`id` 仍为 1～9007199254740991 的整数，同一连接中不得复用。响应仍为 `{id,result}` 或 `{id,error}`。不向旧请求的顶层或旧 `connect/action` 参数中添加新字段；它们有严格白名单。

正常 stdin EOF 后，bridge 停止接收请求，并在现有 5 秒关闭预算内等待已接收的查询返回。预算与设备会话收尾共用；已有设备动作仍立即请求取消、释放。输入或输出故障继续中断执行；等待超时或有查询被丢弃时，进程以非零状态退出。调用方仍应核对每个请求的响应，不能只凭进程退出码判断业务成功。`agent.recover` 也共用查询队列，调用它时应保持 stdin 打开直到收到报告，避免 EOF 的关闭预算提前中断恢复。

成功响应的 `result`，以及持久化的结果和证据文件，使用以下文档封包。线上版本按连接协商；磁盘 `result.json` 和 `evidence-index.json` 继续使用 v1，不因连接协商而改写。

| 字段 | 含义 |
| --- | --- |
| `protocol` | 固定为 `maestro.harmonyos.agent` |
| `schemaVersion` | 线上为协商后的 `1` 或 `2`；磁盘运行结果与证据索引仍为 `1` |
| `kind` | v1 为 `capabilities`、`preflight`、`session`、`snapshot`、`cancelAck`、`runResult` 或 `evidenceIndex`；v2 额外允许 `recoveryReport` |
| `observedAt` | 本次状态观察或文档生成时间，UTC、以 `Z` 结尾 |
| `revision` | 同一状态对象的非负递增修订号；内容变化时增加，不能因重新查询而倒退 |
| `data` | 对应类型的数据，由 Schema 校验 |

初次能力查询使用 `agent.describe`。调用方检查协议版本及返回的 `methods`，只调用明确列出的接口。未知主版本必须拒绝，不能猜测字段含义。返回 `UNKNOWN_METHOD` 表示该分发包没有实现该入口，不能把它解释为设备不支持某个动作。

`revision` 分别属于同一会话、同一次尝试或该尝试的证据索引，不能跨对象比较。独立预检和静态能力文档可以从 0 开始；调用方不能仅依赖主机时间判断哪份运行状态更新。

v1 的字段、枚举和语义保持固定。新增字段或枚举时更新 Schema 并协商版本，不能在原版本中偷偷改变。Schema 校验结构，执行端还必须检查文件归属、哈希、标识关系和真实设备状态。

## 2. 共用标识

| 标识 | 生成与作用域 | 不应承担的用途 |
| --- | --- | --- |
| 请求 `id` | 调用方生成的数字，仅关联本连接中的请求和响应 | 不能作为防重放标识 |
| `sessionId` | 执行端生成 UUID，表示一次设备会话；重连生成新值 | 不等于设备序列号，也不能跨会话继续使用 |
| `runId` | 调用入口在执行前生成 UUID，表示一个逻辑流程任务 | 修改流程或测试目标后应建立新任务 |
| `attemptId` | 调用入口在每次执行前生成 UUID，同一任务的重试生成新值 | 不能用一次新请求重复执行旧尝试 |
| `attemptNo` | 同一 `runId` 内从 1 开始的尝试序号，每次新增尝试递增 | 不代替全局唯一的 `attemptId` |
| `stepId` | 执行端为每次实际步骤执行生成 UUID | 循环中再次执行同一行也必须有新值 |
| `snapshotId` | 沿用录制器生成的不透明快照标识，仅在有效会话与当前页面内使用 | 不能代替稳定控件 ID，不能跨动作或重连复用 |
| `deviceId` | 本机 HDC 目标标识，留在本地结果中 | 公开示例不得使用个人设备标识 |

同一尝试的摘要、错误、步骤和证据均携带相同的 `runId`、`attemptId`。步骤另记录源 Flow、命令序号和命令名称，方便把执行实例定位到脚本；源文件行号不是步骤标识。

标识使用小写 UUID 文本，SHA-256 使用小写十六进制。`source.commandIndex` 从 0 开始，指对应源 Flow 的命令序号；同一源位置的多次执行仍使用不同 `stepId`。

执行端必须先原子地登记 `attemptId`、输入指纹和独立产物位置，再派发设备动作。已登记的尝试再次提交时返回 `ATTEMPT_ALREADY_EXISTS`，引导查询原结果，不再次执行；相同标识携带不同输入返回 `ATTEMPT_CONFLICT`。进程重启后仍检查已有登记，不能因为内存状态丢失而重新执行。找不到可信的完成结果时保留未知状态。

`runResult.input` 保存 `kind`（`action` 或 `flow`）、已归档输入文件的相对 `path` 及实际字节 SHA-256。输入记录包括动作或 Flow、实际应用/设备配置和执行参数，不包括传输请求 `id`、查询时间等无关字段。重复提交比较解析后的有效执行输入，JSON 属性顺序变化不算新输入；原归档文件和哈希保持不变。

`runResult.flow` 单独指向已经存在的 Flow 及其哈希。节点动作可能在生成 YAML 前因快照过期而失败，此时 `flow=null`，不能编造路径或哈希；原始动作输入仍通过 `input` 核对。

请求响应丢失时，调用方查询原尝试。只有明确决定进行另一次尝试时，才生成新的 `attemptId` 和 `attemptNo`；原材料不能覆盖。

## 3. 能力与环境

开发版 CLI 在 `agent.describe` 中将 `assertScreenshot` 列在 `cli` 接口下。需要比对图片时交接完整 Flow，不能把这条命令作为 `agent.action` 的录制动作发送。`harmonyos-check` 是独立的[本地检查命令](flow-check.md)，不需要桥接会话，不增加 v1/v2 协议方法。执行前拒绝的任务仍可从结果中看出是否已操作设备。视觉断言的图像沿用原有 `screenshot` 证据类型。

`capabilities` 说明这份执行端实现了什么，不通过设备试点来证明支持。每条命令包括：

- `implementation`：`supported`、`unsupported` 或 `experimental`。
- `interfaces`：该命令对应的 `cli` 或 `recorder` 入口，是否可用仍由 `implementation` 和前置条件决定。
- `requirements`：执行所需前置条件。
- `verification`：`verified` 或 `unverified`，以及历史验证的适用范围和证据引用。工具存在不能填写为已验证；没有可核对的历史记录时，使用 `unverified`。`agent.describe` 没有设备参数，其验证记录不代表本次目标设备已经验证。

`preflight` 针对明确设备及请求命令做只读检查，例如连接、目标应用、所需工具和当前会话占用。禁止为预检启动应用、点击、输入、解锁、修改权限或启动录屏。

`openLink` 由系统分发 URI。`addMedia` 的只读预检查询 `mediatool`，图库写入和索引结果在执行时核对。`setOrientation` 需要读取设备的 UITest RPC 旋转状态。`clearState` 预检通过包信息确认目标是用户数据可清除的普通应用，实际清理仍由系统执行。命令限制见[使用指南](user-guide.md#当前支持范围)。

| 检查状态 | 含义 |
| --- | --- |
| `passed` | 本次检查明确满足该条件 |
| `failed` | 本次检查明确不满足该条件，附稳定 `code` 和说明 |
| `unknown` | 未检测、无法可靠读取或响应不足以判断 |

预检 `readiness` 的计算规则固定：存在必需检查失败则为 `blocked`；否则存在必需检查未知则为 `unknown`；所有必需检查通过才为 `ready`。非必需检查的失败或未知仍保留，不改变这个汇总规则。查询必须列出实际检查范围，不能用空清单返回就绪。

HDC 启动、枚举或设备列表解析失败时，`device` 检查返回 `unknown / HDC_DISCOVERY_FAILED`；成功枚举且指定设备不在列表中（包括空列表）时返回 `failed / DEVICE_NOT_FOUND`。例如请求 `launchApp` 却未提供 `appId/abilityName`，即使设备发现为未知，整体仍因缺少必需参数而是 `blocked`。真实中断仍返回 `cancelled / CANCELLED`。

检查清单至少包含一个必需检查。`verification.scope` 是验证记录的范围说明，不能代替当前设备的预检结果；填写 `verified` 时必须有非空范围和证据引用。

就绪只描述本次已列明条件，不证明业务页面、账号或网络数据一定正确，也不是设备锁租约。操作前仍需重新确认设备与会话归属。无法确认锁屏或权限时应保留未知，不默认视为通过。

## 4. 运行状态、错误与副作用

`runResult.status` 描述这次尝试的执行进展或结论：

| 状态 | 含义 |
| --- | --- |
| `pending` | 尝试已登记，尚未派发设备步骤 |
| `running` | 正在执行 |
| `cancelling` | 已受理取消，正在停止执行 |
| `passed` | 流程执行通过 |
| `failed` | 已确认执行失败 |
| `blocked` | 执行前因环境、能力或输入问题拒绝，没有设备副作用 |
| `cancelled` | 执行工作已结束，取消结果已确认；不表示此前操作被回滚 |
| `unknown` | 无法确定执行结论，例如进程或通信中断后失去可信结果 |

前三项为进行中状态，`endedAt` 必须为空。其余为终态，记录确定该终态的时间；`unknown` 的结束时间是停止追踪的时间，不冒充设备完成时间。已确认的终态不能被迟到取消改写。

`startedAt` 表示实际开始执行步骤的时间；执行前 `blocked` 的开始时间和失败步骤标识均为空。进行中状态与 `passed` 的 `error` 为空；`failed/blocked/cancelled/unknown` 必须有结构化错误。`passed` 的失败步骤标识为空。

错误单独使用 `{kind,code,message,details?}`。`kind` 固定为 `assertion`、`environment`、`unsupported`、`timeout`、`cancelled`、`invalid_input`、`transport`、`internal`。`code` 是稳定机器码，`message` 用于展示；分类来自异常类型与执行上下文，不解析中英文报错文案。无法可靠分类时归为 `internal` 并保留原始诊断，不猜测业务根因。

共同错误码按以下含义实现。更细的错误码可以增加，但不能改变已有含义；调用方不识别具体 `code` 时按 `kind` 处理，仍保留原码和说明。

| `kind` | 共同错误码 |
| --- | --- |
| `invalid_input` | `INVALID_REQUEST`、`INVALID_PARAMS`、`NOT_FOUND`、`ATTEMPT_ALREADY_EXISTS`、`ATTEMPT_CONFLICT`、`STALE_ATTEMPT`、`UNSUPPORTED_PROTOCOL_VERSION`、`PROTOCOL_VERSION_FIXED`、`RECOVERY_SESSION_MISMATCH` |
| `unsupported` | `UNKNOWN_METHOD`、`UNSUPPORTED_COMMAND` |
| `environment` | `DEVICE_NOT_FOUND`、`DEVICE_UNAUTHORIZED`、`DEVICE_LOCKED`、`DEVICE_BUSY`、`DEVICE_RECOVERY_REQUIRED`、`APP_NOT_INSTALLED`、`PRECONDITION_UNKNOWN`、`STALE_SNAPSHOT`、`AMBIGUOUS_SELECTOR` |
| `assertion` | `ASSERTION_FAILED` |
| `timeout` | `OPERATION_TIMEOUT` |
| `cancelled` | `CANCELLED` |
| `transport` | `DEVICE_DISCONNECTED`、`DEVICE_COMMAND_FAILED`、`HDC_ERROR`、`EXECUTOR_LOST` |
| `internal` | `INTERNAL_ERROR`、`CLEANUP_FAILED`、`CANCELLATION_NOT_CONFIRMED` |

不能确认设备确实未授权或锁屏时，使用 `PRECONDITION_UNKNOWN`，不能凭连接失败猜测具体原因。协商前收到的旧桥接错误可能只有 `code/message`；只有协商成功的新方法才适用完整的新错误约定。

超时属于错误类型，不单独决定执行结论。明确确认操作失败时可用 `failed + timeout`；无法确认操作结果时用 `unknown + timeout`。环境中断发生在已执行的步骤之后时，不能改写成执行前的 `blocked`。

`effects` 汇总整次尝试的设备副作用：

- `none`：确认没有设备副作用。
- `possible`：至少存在一个无法确认是否生效的动作。
- `observed`：已观察到设备动作的效果，且没有未决动作；不保证效果符合业务预期。

只读断言和截图不能把此前点击、输入的副作用清零。有未决动作时优先保留 `possible`。`blocked` 必须为 `none`；`cancelled` 可以是以上任一值。超时、取消或通信错误都不能被调用方当成“动作没发生”，据此自动重发点击、输入或提交。

流程结果与清理结果分别返回。`passed` 不代表设备已经释放；`error` 为原始执行错误，额外的收尾错误放到 `cleanup.errors`，不能覆盖原错误。没有发生 Flow 步骤的失败可以没有 `failedStepId`，但必须有结构化原因。

## 5. 取消、释放与接管

取消返回 `cancelAck`，其中 `acceptance` 仅为 `accepted`、`already_requested` 或 `already_finished`。这些值表示取消请求的处理情况，不是“设备已经停止”的完成证明。

会话状态使用 `idle`、`inspecting`、`busy`、`cancelling`、`releasing`、`closed`、`unknown`。资源清理单独使用 `not_started`、`in_progress`、`complete`、`failed`、`unknown`；锁状态单独使用 `held`、`released`、`unknown`。

`idle` 持有锁且没有活动尝试；`inspecting` 正在读取快照，持有锁且没有动作尝试；`busy/cancelling` 持有锁且必须指向活动尝试；`closed` 没有活动尝试。清理为 `complete` 时错误列表必须为空，为 `failed` 时必须有清理错误。运行结果中的清理状态只涉及该次尝试的资源；交接判断使用会话级清理状态，包含设备锁和本会话全部资源。

`handoffReady=true` 必须同时满足：

1. 会话为 `closed`，`activeAttemptId` 为空。
2. 当前执行工作已经结束，自己持有的执行子进程已经结束。
3. 本会话负责的录屏、临时资源及输出收尾已确认完成，`cleanup.state=complete`。
4. 本会话设备锁已释放，`lockState=released`。

执行端只有核实这些事实后才能发布完成状态；清理失败或无法确认时返回 `handoffReady=false`。关闭 UI、设置 `busy=false`、发送终止信号或终止函数返回，都不能单独证明完成。

```mermaid
sequenceDiagram
    participant A as 调用方
    participant C as 控制入口
    participant W as 执行工作
    participant N as 后续 CLI 会话
    A->>C: agent.cancel(sessionId, attemptId)
    C-->>A: cancelAck：accepted
    C->>W: 请求停止当前尝试
    W-->>C: 执行已结束及本次结果
    A->>C: agent.release(sessionId)
    C->>C: 确认资源收尾并释放设备锁
    A->>C: agent.session(sessionId)
    C-->>A: closed，cleanup complete，handoffReady true
    A->>N: 启动 CLI
    N->>N: 实际获取设备锁后才执行
```

取消只针对指定会话中指定的尝试。目标不匹配返回 `STALE_ATTEMPT`，不停止后来开始的任务。重复取消、重复释放不产生额外设备动作；对已经结束的尝试取消不能改变其结果。

释放请求会停止接收新的设备动作；若有正在执行的尝试，先请求取消并等待其结束，再收尾。受理释放后会话可处于 `releasing`，调用方继续查询，不能仅根据释放请求已返回就接管。超出等待预算时保持未确认状态，不假报释放成功。

接管方仍须实际获取同一设备锁。上一会话已经释放，不保证中间没有其他进程取得设备；`handoffReady` 不是对下一调用方的独占预约。设备文件锁也不能阻止手机上的手工触摸或外部 HDC 操作。

`agent.*` 的控制读取与设备工作线程分离，状态、取消与释放请求在动作执行中仍可处理。新动作入口登记后立即返回，调用方继续查询结果；设备动作严格串行。原五方法保持同步行为，只有新入口提供执行期间的取消查询。

### 5.1 v2 受控恢复

`agent.recover` 的参数固定为 `{deviceId,sessionId}`，设备必须显式指定，`sessionId` 指向待恢复的旧会话。恢复与普通设备会话竞争同一设备锁，执行期间不能建立新会话；它在有限等待预算内返回最终 `recoveryReport`，不只返回“已受理”。显式恢复共用 30 秒设备检查预算，包含命令补查、录屏原件核验与临时文件清理；普通会话关闭也共用 30 秒预算。其中最多 10 秒可用于复查已登记的本机子进程是否退出；进程仍在运行或身份凭据缺失时继续保持 `unknown`。超时或凭据不足保持未知。

调用方应为最终报告落盘和传输留出时间。Node 示例单次恢复请求最多等待 45 秒，且不超过用户指定的 `--timeout-ms`；其他请求仍最多等待 30 秒。这个等待期限不是设备已停止的证明，响应超时不会自动重发恢复或放行下一会话。文件系统操作仍依赖操作系统响应，设备检查预算不等于整个进程必在 30 秒内退出。

同一桥接进程中的顺序是：`agent.release` → 查询 `agent.session` 至 `closed` → 若 `handoffReady=false`，调用 `agent.recover` → 核对恢复报告 → 再查 `agent.session`。只有恢复完成，且会话仍满足上述交接条件，才能接管。恢复前仍有活动会话时返回 `DEVICE_BUSY`。恢复更新会话当前的清理状态，不改写原尝试的 `status/effects/error/cleanup`、原结果文件或失败证据。

跨进程连接若被旧会话阻止，`agent.connect` 返回 `DEVICE_RECOVERY_REQUIRED`，错误 `details.recoverySessionId` 给出待恢复会话标识。调用方使用这个标识和原目标设备恢复，核对成功后重新预检，再建立新会话。不要从文件名猜标识，不重发原动作。若当前设备记录已经属于另一个会话，恢复返回 `RECOVERY_SESSION_MISMATCH`。

预检含必需失败时不能执行动作。仅当所有必需失败均为 `DEVICE_RECOVERY_REQUIRED` 时，可尝试连接以取得上述结构化会话标识。如果标记在预检与连接之间解除，连接意外成功，也应先释放这个用于检查的会话，再重新预检。恢复后其他条件仍可能未知；示例默认停止，由使用者确认后显式传入 `--allow-unknown`，不能把恢复成功等同于全部前置条件通过。

`recoveryReport.data` 包含：

| 字段 | 含义 |
| --- | --- |
| `deviceId`、`sessionId` | 本次恢复对应的设备和旧会话，必须与请求一致 |
| `state` | `complete` 或 `unknown`，说明资源恢复结论，不是业务执行结论 |
| `cleanup` | 本次恢复的清理状态及错误；完成时为 `complete` 且错误数组为空，未知时为 `unknown` |
| `handoffReady` | 只有 `state=complete`、清理完成且未决操作及临时文件均为 0 时为 `true` |
| `operations` | 资源记录中的操作总数 |
| `pendingOperations` | 尚未取得可信完成凭据的操作数 |
| `temporaryFiles` | 尚未确认清理的已登记临时文件数 |
| `reportPath`、`reportSha256` | 独立审计报告的本机绝对路径及实际字节 SHA-256 |

调用方须检查报告在明确可信的恢复目录内，以 `realpath` 排除目录链接越界，再核对 SHA-256；只验证 JSON 结构不够。恢复报告与原尝试结果分别保存：后续资源恢复成功，不会把原来的取消、失败或未知改成通过。

当前分发包在 `~/.maestro/harmonyos-sessions` 保存持久的设备会话记录、资源日志和审计报告。未确认清理的记录会阻止同一新版分发包的 CLI、v1/v2 智能体入口和原录制桥接入口接管。它不约束旧二进制、外部 HDC 命令或手机上的手工操作。

恢复只核对已登记的命令完成凭据，清理归属明确的资源，不重放点击、输入、启动等业务动作，也不按进程名结束无关任务。资源日志缺失、损坏、仍由活跃进程持有，命令完成凭据不足或设备失联时不能确认恢复。不能删除阻止接管的记录或换目录绕过；当前实现不保证恢复所有崩溃场景。

主机会话日志替换遇到短暂的 Windows 访问拒绝时，会有界重试保存同一份日志，不会重试设备动作。明确发生在进入执行器之前的登记失败可撤销；已进入执行器或缺少派发边界证据时仍保留未决记录。`JOURNAL_PERSISTENCE_UNCONFIRMED` 表示最新状态尚未确认写入磁盘，此时不能派发新动作。更新分发包也不会自动解除旧会话缺少完成凭据的状态。

实验性 Huawei 系统录屏使用独立持久资源记录。已确认启动但缺少结束记录时，恢复可通过连续两组进程、采集状态和唯一媒体查询补查；首次归档仍返回 `unknown`，后续显式恢复独立比对后才可清理。未登记的旧会话、启动状态不明、无法确认结束或仍有活动录屏时保持 `unknown`，不会发送录屏切换命令来猜测收尾。已有临时导出在被覆盖或清理前也要核验、保全。内部审计文件在含录屏资源时使用版本 2，增加不可变资源快照引用；消费者还需核对快照及原件哈希，不能只放宽版本判断。线上 `recoveryReport` 仍为 agent v2，参见[录屏检查与恢复](recording-diagnostics.md)。

## 6. 结果与证据文件

每次尝试使用独立的输出目录，输入 Flow 和脚本只读。摘要与证据索引纳入上游产物 bundle 和 manifest，不放在输入 YAML 旁。已有 JUnit、`manifest.json` 和命令产物继续保留，统一摘要不另造一套测试执行器。

`runResult` 固定携带任务与尝试标识、尝试序号、会话与设备、原始输入指纹、已存在的 Flow 信息或空值、起止时间、状态、错误、副作用、清理状态、失败步骤和产物引用。`artifacts.baseDir` 是本次尝试的输出根目录，输入归档和产物引用均为该目录下的相对路径，使用 `/`，不能含 `..` 路径段、盘符、绝对路径或反斜杠。源 Flow 的位置属于输入信息，不授权覆盖或修改该文件。执行端还要校验解析后的真实产物路径没有通过符号链接逃出输出根目录。

`evidenceIndex` 将具体执行步骤与证据关联。证据类型包括 `screenshot`、`hierarchy`、`log`、`commands`、`video`；每项包含：

- 所属尝试和步骤；执行前拒绝等情况可以没有具体步骤。
- `phase`：动作前 `before`、动作后 `after` 或失败留证 `failure`。
- 采集时间、相对路径和 SHA-256。
- `state`：`available`、`missing` 或 `capture_failed`，采集失败附自己的错误。

`available` 必须对应已经完成写入且可核对的文件；缺失文件不能填写可用。设备离线时可能无法取得新截图或布局，应明确缺失或采集失败，并保留日志，不能用旧截图冒充失败时状态。截图和布局分别记录采集时间，不能宣称原子一致。

在标准单设备 `test` 中同时使用 `--harmonyos-agent-output` 和 `--harmonyos-step-trace`，可为前 100 个可见叶子步骤补录前后布局和截图。此选项默认关闭，不能与持续执行、分析、分片、按变更选择或批次输出参数混用。附件沿用现有的 `stepId`、`phase`、`capturedAt`、`path` 和 `sha256` 字段。步骤序号取本次 Flow 执行中的 `executionSequence`。在 `step-004-…` 中编号从 1 开始，等于该序号加一。不能只按行号或附件文件名合并两次执行。操作前的画面不能填作失败证据。[命令和示例](progress/2027-01-01-step-trace.md)

同一次尝试的可用证据路径必须唯一。共享日志或命令文件同时关联阶段和失败步骤时，保留各自的关联，为后续引用生成字节一致、独立路径的副本；同一归属、阶段与内容的重复登记不增加记录。已有副本内容发生变化时拒绝覆盖，不改写原文件或降低调用方的完整性校验。

2026-11-19 定向复核：尝试存储与 CLI 报告共 43 项 JVM 测试通过。以冻结 v0.1.3 加精确类替换的候选，在平板经鸿测 Worker 回放两个原按钮入口；两次失败索引分别有 11 条引用、11 个唯一路径，均经调用方原有合同与实际文件哈希复核，未再出现重复路径阻断。两入口仍因 PC 布局未暴露旧手机用例要求的导航选中状态而断言失败；证据完整、清理完成，不作为业务用例通过。

失败时先保留原执行结果，再尽力采集证据。采集有自己的有限等待预算，不重发业务动作、不覆盖原错误、不阻止取消永久完成。新尝试另建目录，首次失败的摘要、材料和时间不得被后续成功覆盖。

历史非有限范围诊断不能只凭完成文件自动解除隔离；有原构建与可信归档可供明确审查时，可使用独立的[历史故障查询维护入口](legacy-diagnostic-recovery.md)。普通 `agent.recover` 的默认门禁和协议参数保持不变。

状态文件以临时文件写入并原子替换；修订号递增。服务异常退出留下的 `running` 文件不能被读者猜成通过；恢复时必须核实原执行状态，无法核实时形成 `unknown` 记录。调用方查询不存在的尝试时得到 `NOT_FOUND`，不返回虚构的成功结果。

## 7. 方法约定与分批实现

所有方法只控制所属会话及有归属证据的资源，不结束其他应用或工具的进程。默认 v1 保留以下十个方法；参数中的标识均按上述作用域验证。

| 方法 | 参数 | 返回与行为 |
| --- | --- | --- |
| `agent.describe` | `{schemaVersion?}` | `capabilities`；首条请求省略版本时选 v1，显式 `2` 协商 v2，之后不能切换 |
| `agent.preflight` | `{deviceId,commands,appId?,abilityName?,moduleName?}` | `preflight`，`commands` 必须非空；按请求范围只读检查 |
| `agent.connect` | `{deviceId,appId,abilityName?,moduleName?,artifactsDir}` | `session`；与录制器共用设备锁。省略 Ability 时，启动动作根据所选设备的应用元数据解析主 Ability |
| `agent.session` | `{sessionId}` | `session`，执行期间也能读取 |
| `agent.snapshot` | `{sessionId}` | `snapshot`，包含 `sessionId` 及原录制快照的图片、尺寸、节点和 `snapshotId`；不生成动作尝试 |
| `agent.action` | `{sessionId,runId,attemptId,attemptNo,action}` | `runResult`；登记后立即返回当前状态，不等待动作结束；`action` 使用原录制器七类动作及参数 |
| `agent.cancel` | `{sessionId,attemptId}` | `cancelAck`；不表示执行或清理已经结束 |
| `agent.release` | `{sessionId}` | `session`；受理释放后拒绝新动作，查询完成状态 |
| `agent.result` | `{runId,attemptId}` | `runResult`；读已有尝试，不触发重跑 |
| `agent.evidence` | `{runId,attemptId}` | `evidenceIndex`；只读取，不重新操作设备采证 |

v2 在这十个方法之外增加 `agent.recover({deviceId,sessionId})`，返回 `recoveryReport`，具体顺序和交接条件见 [5.1 节](#51-v2-受控恢复)。v1 调用该方法返回 `UNKNOWN_METHOD`，不会把它加入 v1 的能力枚举。

`agent.action` 在新协议中把一条录制动作视为一次明确的执行尝试；完整 Flow 的运行继续由 CLI 承担。两者使用相同的结果与证据格式，不承诺通过当前录制桥接执行任意 Flow。CLI 的取消由拥有该 CLI 进程的调用入口处理，并遵守相同的结束、清理和交接条件。

`agent.snapshot` 仅在 `idle` 会话中受理，读取期间进入 `inspecting`，不排队执行新的设备动作；冲突请求返回 `DEVICE_BUSY`。读取完成恢复 `idle`，返回节点只对该会话与快照有效。释放请求可以中止或等待这项只读工作结束，再按释放条件确认；没有动作尝试时不能伪造一个 `attemptId` 来接受取消。

请求格式错误、未知方法、未知对象和标识冲突使用封包中的 `error`。已经建立尝试之后发生的执行失败写入 `runResult`；调用方不能把“查询请求成功”误当成“流程通过”。现有旧方法的响应语义保持兼容。

**第一批：能力查询与取消交接。** 实现共用标识登记、状态查询和基础结果，以及 `agent.describe/preflight/connect/session/snapshot/action/cancel/release/result` 九个方法。基础结果须符合 v1 Schema，尚未生成的证据路径为空。重点是只读预检、执行期间可达的取消、结果未知的保留和确认释放。旧 VSCode 不必同时迁移。

**第二批：统一结果与证据索引。** 把 CLI、录制动作和矩阵的实际错误、JUnit/manifest、步骤与文件纳入统一摘要，实现 `agent.evidence`。第一批已有字段不换名、不改含义；补全实际分类和证据覆盖，不能用“未知”长期代替已有类型信息。

## 8. 每批必须通过的检查

第一批至少覆盖：旧五方法和现有插件兼容；无设备、设备占用与未知前置条件；长动作执行中能受理取消；取消后实际获取设备锁接管；迟到或重复取消不影响下一次尝试；断连或超时不自动重发；未确认清理时不返回可接管。

第二批至少覆盖：断言失败、环境阻塞、超时和取消分别归类；每项失败关联到尝试和步骤或明确的执行前阶段；设备失联时如实记录证据缺失；动作成功但画面刷新失败不重做动作；重跑保留原尝试；Schema 校验与实际文件、哈希、manifest 引用一致。

v2 恢复还须覆盖：默认 v1 的十方法不变；版本只能在首条请求协商；释放与恢复竞态；跨进程阻止接管；恢复只匹配指定设备及旧会话；凭据缺失和损坏不能放行；恢复不改原尝试历史；审计文件真实路径和哈希可核对。客户端子进程测试见[示例说明](../examples/agent-client/README.md#本地主机测试)。

完成记录写明主机测试、集成测试和真机结果。协议样本及 Schema 校验只证明格式和约束，不能代替运行实现或设备验证。

可在仓库根目录使用 PowerShell 7 校验样本：

```powershell
$schema = './docs/protocol/agent-v1.schema.json'
Get-ChildItem ./docs/protocol/examples -Filter '*.json' -File | ForEach-Object {
  if (-not (Test-Json -Json (Get-Content -LiteralPath $_.FullName -Raw) -SchemaFile $schema)) {
    throw ('协议样本无效：' + $_.Name)
  }
}
```

调用方使用支持 JSON Schema 2020-12 的校验器并启用日期时间格式校验。Schema 不能核实真实文件、设备副作用或资源释放，这些仍须由执行端的实现和测试证明。

## 9. 接入当前实现

启动重新构建的 CLI，并保持标准输入打开：

```powershell
$cli = './.upstream/maestro/maestro-cli/build/install/maestro/bin/maestro.bat'
& $cli --platform harmonyos harmonyos-bridge
```

每行写一条 JSON 请求。标准输出只有协议消息，诊断写标准错误；异步请求可乱序返回，按 `id` 匹配。先发 `agent.describe`，需要恢复时首条请求明确传 `schemaVersion:2`，再用明确的本地设备标识调用 `agent.preflight`。预检不启动应用：当前会查询 HDC 连接、设备锁、持久恢复记录、UITest 路径和可选的应用/模块/Ability 元数据。无法可靠读取的锁屏状态为 `unknown`；录屏还要求显式启用实验后端，工具存在不代表录屏成功。

请求 `tapOn`、`assertVisible` 等取树相关命令时，预检追加可选的 `layoutRpcListener` 观察项。其代码区分 `UITEST_RPC_LISTENER_PRESENT`、`UITEST_RPC_LISTENER_MISSING` 和 `UITEST_RPC_LISTENER_UNKNOWN`，`required` 为 `false`。预检只观察监听。实际会话使用的后端和回退原因写入 `maestro.log`。

预检返回后，调用方仍须明确决定是否执行。`agent.connect` 成功意味着取得会话；只有会话为 `idle` 才能抓快照或提交动作。点击节点使用同会话的新快照，参数沿用[原动作格式](recorder-protocol.md)。每次执行先生成 `runId`、`attemptId` 和序号，收到登记结果后轮询 `agent.result`。响应丢失时查询原尝试，不能换一个传输 `id` 重发动作。

`artifactsDir` 使用稳定的本地绝对目录。登记在 `<artifactsDir>/runs/<runId>/<attemptId>/`，同一输出根下的跨进程登记使用文件锁。相同标识再次提交会被拒绝；主动更换输出根意味着另一份登记空间，调用方不能用换目录规避查重。`agent.result/evidence` 查询本进程已通过 `agent.connect` 配置过的输出根；尚未配置时可直接读取该目录的结果文件。恢复读到失去执行进程的未完成尝试时，保留 `unknown`，不自动续跑。

一次尝试包含 `input.json`、`result.json`、`evidence-index.json`、`agent-manifest.json`；已生成的 Flow 另存 `flow.yaml`，执行层的原 manifest、日志、截图和命令记录继续留在各自 bundle。`state.json` 是内部原子检查点，供恢复读取一致的结果与索引；调用方依赖公开结果文件及协议字段，不修改登记文件。读取 `available` 证据时，再核对相对路径和 SHA-256。

完整 YAML 使用 CLI `test`，通过 `--harmonyos-agent-output` 指定稳定输出根，可同时传 `--harmonyos-run-id`、`--harmonyos-attempt-id` 和 `--harmonyos-attempt-no`。使用 [run-harmonyos.ps1](../scripts/run-harmonyos.ps1) 时默认启用，`RunId`、`AttemptId`、`AttemptNo` 对应这些参数；结果路径由每次调用的 `invocation.json` 给出。重试保留 `RunId`，生成新 `AttemptId` 并递增 `AttemptNo`，输入和设备保持一致。修改流程、配置或设备时创建新任务。

上述新 Attempt 指调用方安排的整次执行。YAML 内部 `retry` 仍在同一个 Attempt 中，通过独立 trace 的 `retryInvocationId`、`tryNo` 和原 `stepId` 关联；新增记录不会改写 agent v1 字段。各磁盘格式及 Schema 见[协议索引](protocol/README.md)。

当前实现对已派发的修改操作保守记录 `possible`，没有仅凭退出码宣称业务副作用已经验证。错误类别依据实际异常类型；无法取得截图或布局时索引明确记为缺失，不能保证每次失败都能从离线设备取回图片。CLI 由拥有它的调用方取消，强制结束进程可能只留下未完成记录；未确认清理时仍不能直接接管。

可直接运行的完整调用方见 [examples/agent-client](../examples/agent-client/README.md)，包括普通断言与截图、取消演示、可选 CLI 接管及原材料保存。示例显式要求设备、应用、Ability 和输出目录，不内置个人设备信息。

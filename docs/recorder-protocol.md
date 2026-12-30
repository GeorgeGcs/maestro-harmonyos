# 操作录制本地协议

版本：1。用于 VSCode 扩展与本机 Maestro 子进程通信，不监听网络端口。此文档随实现更新。

本页记录 VS Code 插件使用的本地方法。智能体接口采用独立的 `agent.*` 方法名，见[智能体调用协议 v1](agent-protocol.md)。两套入口共用设备锁；不要向本页请求添加新协议的追踪字段，也不要在同一设备会话内混用两套动作入口。

启动已构建 CLI 的 `--platform harmonyos harmonyos-bridge` 子命令。标准输入、输出使用 UTF-8 JSON Lines，每行一个请求或响应，诊断写入标准错误。请求串行处理，扩展一次只发送一个设备操作。断开时核对释放结果。进程退出后即使文件锁已经释放，未确认的命令或触摸录制仍可能阻止新会话。

请求：`{"id":1,"method":"devices","params":{}}`。

成功：`{"id":1,"result":{...}}`。

失败：`{"id":1,"error":{"code":"STALE_SNAPSHOT","message":"..."}}`。

`id` 为正整数，响应原样返回。单个请求最多 64 KiB；响应上限 32 MiB。参数错误不得操作设备。失败不自动重发点击、输入等动作。连接与动作发生错误时，原始诊断保留在本地日志。

| 方法 | 参数 | 结果 |
| --- | --- | --- |
| `devices` | `{}` | `{devices:[{id:string}]}`，未连接时也可查询 |
| `deviceStates` | `{}` | `{devices:[{id,status}]}`，在连接前观察在线、离线和占用状态 |
| `touchAcquire` | `{deviceId}` | `{deviceId,token,previous}`，在未连接时申请直接触摸录制，`previous` 为原录制标记或 `null` |
| `touchArm` | `{token}` | `{armed:true}`，确认旧录制处理完毕并登记本次录制 |
| `touchRelease` | `{token}` | `{released:true}`，核对录制停止和标记归属后释放 |
| `connect` | `{deviceId,appId,abilityName?,moduleName?,artifactsDir}` | `{deviceId,appId}`；显式选择设备。省略 Ability 时由启动动作自动解析。已有会话须先断开，产物目录须为绝对路径 |
| `previewSelector` | `{snapshotId,nodeId}` | 当前编辑器快照中该节点的候选与命中数，只读取内存 |
| `inspectWeb` | `{snapshotId}` | `{snapshotId,status}`，主动核对已绑定的网页和原生窗口 |
| `snapshot` | `{}` | 下述截图和节点结构 |
| `action` | 下述动作参数 | `{yaml:string,artifactsDir:string}`；只有执行成功才返回可追加的 YAML 步骤 |
| `disconnect` | `{}` | `{disconnected:true}`；重复调用无副作用 |

### 设备状态和触摸录制

`deviceStates` 的 `status` 取值为 `available`、`busy`、`offline`、`recovery`、`touchRecovery` 或 `unknown`。观察结果只供选设备。只有收到 `connect` 或 `touchAcquire` 的成功响应后才能开始对应操作。旧 CLI 返回 `UNKNOWN_METHOD` 时，可用 `devices` 继续点选录制。直接触摸录制需要配套的 CLI。

`touchAcquire` 成功后，同一连接只接受带本次 `token` 的 `touchArm` 和 `touchRelease`。若有 `previous`，插件先核实上次录制已停止、归档原文件。取得 `armed:true` 后才启动 UITest。停止后，插件取回文件并完成清理，再调用 `touchRelease`。中途断开时保留未核实的标记。重新选择原设备继续处理，不能手动删除占用文件。详见[触摸录制](../packages/vscode/README.md#在-vs-code-里录制真机触摸)。

### 核对网页

编辑器快照中的可选字段 `webContext` 含窗口数 `windows`、网页数 `views`、匹配数 `matches`、选中序号 `window` 和 `view`、`version` 和 `status`。`READY` 只表明原生树中有一个符合配置的目标。调用 `inspectWeb` 后，只有 `VERIFIED` 表明本次进程、转发和网页核验通过。更换页面或切换窗口后需重新获取快照。过期快照会返回 `STALE_SNAPSHOT`。端口、包名和页面条件取自 CLI 启动环境，不能通过请求临时改变。

### 在当前快照上预览

当 `snapshot` 返回 `selectorPreviewVersion: 1` 时，扩展可以请求 `previewSelector`。没有这个字段时使用原来的本地预览，发动作时省略 `selectorSource`。

每个候选都包含 `source`、单行 `yaml`、`count`、`unique` 和 `matches`。匹配总数在完整树上计算，最多返回 200 个面板能显示的节点 ID。只有唯一命中当前节点才允许直接采用。用户选择后，节点动作可带 `selectorSource`，取值为 `resource-id`、`text`、`hintText` 或 `accessibilityText`。服务端根据快照重建并检查这一项，不能通过指定来源绕过唯一性检查。动作执行后，旧的快照号失效。

源码版编辑器节点还带 `inApp`。节点使用自身或最近祖先声明的 `bundleName`，与连接指定的应用一致时才为 `true`。没有归属信息、字段缺失或归属不同的节点不用于推荐断言。该标记只控制推荐范围，查重仍覆盖完整控件树。`agent.snapshot` 的 v1/v2 返回结构保持不变。

扩展只在点击、返回或启动成功后比较前后两个编辑器快照。候选最多核对两个节点，`previewSelector` 不访问设备。接受建议时仍提交 `action`，携带 `type=assertVisible`、`snapshotId`、`nodeId` 和 `selectorSource`。CLI 重新读取布局并确认命中，成功后插件才追加 CLI 返回的 YAML。

预览响应中的 `accessibility` 表示当前会话已要求扩展布局。启用 `MAESTRO_HARMONYOS_ACCESSIBILITY=true` 后必须看到实际字段，字段值为空的节点不会产生候选。默认不额外请求扩展。新字段只用于编辑器，`agent.*` 的请求结构保持原样。

### 快照结构

```json
{
  "snapshotId": "opaque-id",
  "width": 1260,
  "height": 2720,
  "screenshot": { "mimeType": "image/png", "base64": "..." },
  "nodes": [{
    "nodeId": "0.0",
    "parentId": "0",
    "text": "示例",
    "hintText": "",
    "resourceId": "example-title",
    "inApp": true,
    "className": "Text",
    "bounds": { "left": 0, "top": 0, "right": 100, "bottom": 50 },
    "enabled": true,
    "clickable": false
  }]
}
```

根节点的 `parentId` 为 `null`，缺失的文字字段为空字符串，未知的布尔字段为 `null`。坐标采用包含系统栏的设备物理像素。截图和布局不是原子快照：读取前等待页面稳定；后续节点操作重新检查布局，不能把旧截图坐标直接用于已变化页面。

快照采用最多 20 秒的只读采样预算，间隔 100 毫秒；连续布局一致后取图，并再次比较布局。已确认属于 `com.ohos.sceneboard`、含 `StatusBarBox`、且与目标应用窗口完全不重叠的状态栏，其子节点动态内容不参与稳定性比较，也不进入可选控件列表。状态栏窗口自身的几何、属性和出现/消失仍参与检查；键盘、重叠窗口和弹窗不排除。坐标点击不能落入被排除的区域，选择器唯一性仍检查完整布局。

截图尺寸与会话初始尺寸不一致时返回 `ORIENTATION_CHANGED`，需断开重连。真正的页面变化返回 `UNSTABLE_PAGE` 或 `STALE_SNAPSHOT`，由用户刷新后重新选取，不自动重发设备动作。

动作参数：

| `type` | 附加参数 | 说明 |
| --- | --- | --- |
| `launchApp` | 无 | 使用连接时指定的应用 |
| `tapOn` | `snapshotId,nodeId` 或 `snapshotId,point:{x,y}` | 唯一 ID 或文字优先；坐标模式需用户明确选择 |
| `inputText` | `text` | UTF-8 文本，通过标准输入传递 |
| `swipe` | `direction:UP/DOWN/LEFT/RIGHT,duration:600` | 时长为毫秒 |
| `back` | 无 | 返回键 |
| `assertVisible` | `snapshotId,nodeId` 或 `text` | 生成并执行同一条可见断言 |
| `takeScreenshot` | `name` | 1～80 个英文字母、数字、下划线或连字符，首字符为字母或数字；文件归入本次产物目录 |

节点操作只接受最近一次快照的标识。唯一选择器找不到时返回 `AMBIGUOUS_SELECTOR`；扩展可提示用户换选控件，或明确选择坐标点击。每个动作完成后旧快照失效，扩展先追加成功返回的 YAML，再单独刷新快照；刷新失败不能把已成功动作显示为未执行。

生成的 YAML 交由同一份 Maestro 解析和执行层处理。用户文字必须以字面值保存，中文、引号、换行、反斜杠和 `${...}` 等内容不得改变脚本含义。保存完整 Flow 时增加应用配置头。回放前先 `disconnect` 并收到确认，再启动 CLI，避免录制与回放争抢设备。

单层 `${...}` 会按固定上游的字面转义规则处理。嵌套或未闭合的表达式若不能无损保存，返回 `INVALID_PARAMS`，不执行动作；不尝试执行用户输入中的 JavaScript 来获取文字。

第一版不接收任意 shell 命令、不监听设备上手动触摸事件、不通过此协议开启系统视频录屏。

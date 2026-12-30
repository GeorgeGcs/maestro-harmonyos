# 下载和核对同一版附件

只跑 Flow 可以只下载 CLI。维护发行镜像或验收离线介质时，建议把同一标签的六个文件一起核对。下面的完整示例保留了 v0.2.4 的固定摘要。核验 [v0.2.5](releases/0.2.5.md) 时请从对应的发行页获取该版标签、提交和校验值，不要套用旧摘要。命令从当前源码仓库根目录执行，需要 Node.js 22.12 或更高版本。旧便携包里没有这个核验脚本。

```powershell
$pin = @(
  '--tag', 'v0.2.4',
  '--commit', '7cc2a604856734dc9e44de2e2e76c44e9a14f1ef',
  '--checksums-sha256', 'c79e425ccb25a4833723d9c5acd38a40efcf143be24e32b06a3889734451c9d9'
)
node scripts/verify-release.mjs @pin --provider github --save-to ./download-024
if ($LASTEXITCODE) { throw '下载或核验失败，请检查报错的附件' }
```

- `--provider github` 和 `--provider atomgit` 分别检查各自的公开下载入口。脚本不带账号令牌，也不切换镜像。HTTP 404 只能说明本次请求没有取得该附件。
- 不加 `--save-to` 时逐个读取和核对，不保留下载。指定保存目录时只接受新目录。下载中断后，已完成的文件保留，重新跑请指定另一目录。单个附件默认限时 15 分钟。网络较慢时可加 `--timeout-seconds 1800` 改为 30 分钟。只对在线下载生效，接受 1 到 7200 之间的整数秒。
- 若大附件经常传到一半断开，可以在下载命令中加 `--segmented`。对大于 4 MiB 的安装附件逐段请求，服务器须返回匹配的 `206` 和 `Content-Range`。每段最多等待 90 秒，各段共用整个文件的下载时限。网络中断时只重取本段，最多重试两次。小文件和校验清单遇到网络中断时从头重取。遇到限流、区间错误会停止，最终仍按整个文件的长度和 SHA-256 核对。
- 若只能通过浏览器或系统代理下载，在[发行页](https://github.com/GeorgeGcs/maestro-harmonyos/releases/tag/v0.2.4)把六个附件保存到同一目录。执行 `node scripts/verify-release.mjs @pin --directory ./download-024`。离线检查按文件名读取，不会访问网络。

先核对 `SHA256SUMS` 本身，再按清单检查 `release-manifest.json`、`RELEASE-NOTES.md`、VSIX、独立 CLI 和便携包。清单须恰好覆盖这五个文件。构建清单还应与标签、源码提交、三个安装附件的文件名、字节数和摘要一致。命令成功时输出每个文件的长度和 SHA-256。换版本请换用新标签及可信来源给出的两项固定值。省略固定值时只能检查附件之间是否一致。

## 在使用前试跑便携包

解压目录和日志目录都应当未被使用。下面用 JDK 17 在本机检查清单、CLI、Agent 协议和示例语法。该命令不会向手机发送 UI 操作。

```powershell
node scripts/verify-agent-bundle.mjs `
  --archive ./download-024/maestro-harmonyos-portable-v0.2.4-windows.zip `
  --expected-sha256 e1f4179221ae22321ab23dcd1bbe711eb70e88be9aa61ab9aeb7817f8feb8dbc `
  --extract-to ./portable-024 --self-test --java "$env:JAVA_HOME/bin/java.exe" `
  --artifacts ./portable-024-check
if ($LASTEXITCODE) { throw '便携包自检失败' }
node scripts/doctor.mjs --cli-dir ./portable-024/cli --json
if ($LASTEXITCODE) { throw '检查 doctor 输出中的必需项' }
```

`doctor` 先读桥接协议应答，再等待进程退出。只有应答有效且进程正常结束才报告 `CLI_READY`。Windows 临时账号的用户目录不完整时，桥接可能先返回能力列表，再在退出时访问用户数据目录失败。遇到 `CLI_EXIT_FAILED` 请用实际运行作业的账号检查用户配置和 AppData 目录。进程被强停、收到信号或退出码不明时，结果保留为未知。`ready`、`blocked`、`unknown` 的退出码依次为 0、1、2。

设备执行还要按[便携包说明](agent-bundle.md)指定设备和测试应用。每次核对本轮会话的清理回执。未确认释放时先按[维护指引](session-maintenance.md)恢复。

## 用公开下载的 v0.2.4 做一次回归

2026 年 12 月 29 日，在 Windows 主机核对 GitHub 的 6 个附件。下载的便携包通过 654 个文件的检查和离线自检。后续四次调用用的是包内的 `source/examples/agent-client/run.mjs` 和 `cli`。设备为 API 22 模拟器，应用为 `ohos.samples.componentcollection`，入口 `MainAbility`。通过与失败以任务结果为准，桥接进程退出码在这四次调用中都为 0。

| 顺序 | 调用时检查的内容 | 回读的结果 |
| --- | --- | --- |
| 1 | 启动应用，查找“组件” | `passed` |
| 2 | 查找约定不存在的 `MAESTRO-NEGATIVE-DEMO-714` | `failed`，`ASSERTION_FAILED`，任务清理完成 |
| 3 | 查找同一目标，500 毫秒后请求取消 | `cancelAck.data.acceptance=accepted`，任务 `cancelled`。任务返回时清理仍为 `unknown` |
| 4 | 恢复完成后再次查找“组件” | `passed`，未重装应用 |

第三次调用中，客户端先取得 `recovery-1.json`，确认 `pendingOperations` 和 `temporaryFiles` 都为 0。四次调用最终保存的 `released.json` 都显示 `state=closed`、`cleanup.state=complete`、`handoffReady=true`。仅有取消回执时不能开始下一次操作。

这台模拟器的 `screenUnlocked` 预检返回 `unknown`。实测前已核对亮屏和前台窗口，只有这一项状态未知，才在示例客户端中显式传入 `--allow-unknown`。这次试跑不涵盖无人值守下的自动解锁。

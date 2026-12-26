# v0.2.1 多入口检查与发行验证

[打包提交 `eccee4e`](https://atomgit.com/HarmonyPandaWorkshop/maestro-harmonyos/commit/eccee4ecb1ce0dc547fbc1cf2ed096d3ee40ece9) · [发行说明](../releases/0.2.1.md) · [上游基线](2026-12-26-maestro-214.md)

## 两个入口引用同一个错误文件

在同一目录保存 `a.yaml` 和 `b.yaml`，两份文件都使用下面的内容。

```yaml
appId: org.example.demo
---
- runFlow: child.yaml
```

再保存 `child.yaml`。第 4 行故意将 `text` 写成 `txet`。

```yaml
appId: org.example.demo
---
- tapOn:
    txet: 登录 # 保留这条注释
```

选中两个入口执行“批量检查 Flow 语法”。编辑器在 `child.yaml` 第 4 行第 5 列显示一条错误，展开可看到两个入口。以前同一个子文件只记最后一个入口，修改 `b.yaml` 后，`a.yaml` 仍受影响，面板里的错误却一起消失了。现在按入口记录诊断，清除 `b.yaml` 的结果后，仍能从 `a.yaml` 查到这处问题。

在引用路径上按 F12，编辑器打开子文件。对 `txet` 应用快速修复，键名变为 `text`，原值和行尾注释不变，保存后再检查。上述操作在隔离 VS Code 宿主中用发行 VSIX 验证。批量命令核对语法，媒体、脚本路径和截图基准仍由[离线预检](../flow-check.md)核对。

在便携包解压目录放入这三份 YAML，执行以下命令。每次改用新的输出文件名，避免上次的报告被覆盖。其中共享错误和修正后的用例也在带中文和空格的解压路径下复测过。

```powershell
node .\source\scripts\check-flow-syntax.mjs --cli-dir .\cli --junit .\reports\before.xml -- .\a.yaml .\b.yaml .\a.yaml
$LASTEXITCODE
```

| 输入条件 | 进程退出码 | 实测报告 |
| --- | ---: | --- |
| 两个入口引用拼错的子文件，重复传入第一个入口 | 1 | 两条失败记录，都指向 `child.yaml:4:5` |
| 保存修正后的子文件 | 0 | 两个入口都通过 |
| 修正后再传入一个不存在的文件 | 2 | 两条通过，一条读取错误 |
| 使用 Maestro 2.12.0 的 CLI | 2 | 提醒使用配套版本，不产生通过报告 |

## 49 份示例的检查耗时

测试在同一台 Windows 电脑上完成。使用 v0.2.1 便携包的 CLI、JDK 17.0.13 和 Node.js 24.14.0。用 `git ls-files -- 'examples/*.yaml' 'examples/*.yml'` 列出 49 个文件，核对便携包里的文件与构建提交逐个一致。两种方式均使用 `check-syntax --format json`。逐份检查每个文件启动一次 JVM，批量检查只启动一次。先对首份文件和整批文件各预热一次，再按下表顺序交替执行。

| 顺序 | 逐份检查 | 批量检查 |
| --- | ---: | ---: |
| 第一组，先逐份 | 85.954 秒 | 2.503 秒 |
| 第二组，先批量 | 86.871 秒 | 2.163 秒 |
| 第三组，先逐份 | 91.389 秒 | 2.420 秒 |
| **中位数** | **86.87 秒** | **2.42 秒** |

两种方式每组均通过 49 个入口。按未舍入的中位数计算，耗时减少 **97.2%**。计时从发起检查到 JSON 回执解析和核对完成，包含 JVM 启动，不含 JUnit 写盘、设备操作或录屏。项目规模、Java 版本和本机负载都会影响耗时。

## 成品回归

| 范围 | 结果 |
| --- | --- |
| 主机套件 | JVM 1,100 项，Agent、恢复与脚本 753 项，插件 126 项，共 1,979 项通过。另有 4 个涉及符号链接和文件名中反斜杠的用例按 Windows 平台规则排除。PowerShell 测试步骤另按退出码核验 |
| 干净构建 | 从打包提交导出源码，检出固定上游后应用补丁。结果与 [鸿蒙源码树](https://atomgit.com/GeorgeGcs/maestro-source-fork/commit/ca8962759a92994382ae289b663c001769fad681) 相同。使用已校验的本机依赖离线构建，关闭 Gradle 构建缓存 |
| 分发文件 | 便携包清单核验 586 个文件。解压独立包和便携包，逐个比对 201 个 CLI 文件，SHA-256 全部相同 |
| 编辑器 | 发行 VSIX 在隔离宿主中通过 12 项检查，包含未保存的子 Flow、脚本、Unicode 路径、共享诊断、F12 跳转与快速修复 |
| Windows CI | [验证分支第 88 次构建](https://github.com/GeorgeGcs/maestro-harmonyos/actions/runs/51932713337)通过，构建提交与本次打包提交一致。发行附件来自本地干净构建 |

在已有 ComponentCollection 的 HarmonyOS API 22 模拟器里使用便携包 CLI。6 次独立运行分别核对 JUnit、会话回执和步骤索引，共有 27 个带 `stepId` 的步骤，26 个通过，1 个按设计触发视觉断言。核对了 49 条带摘要的证据记录。6 次会话均正常释放，测试结束后模拟器关停、端口关闭，HDC 列表中不再有该实例。

| 场景 | 预期与实测 |
| --- | --- |
| 启动示例、点选页签、断言并截图 | 通过 |
| 回到首页 | 通过 |
| 裁剪同一控件并比对 | 通过 |
| 与已保存的基准比对 | 通过 |
| 切换页签后比对原控件 | 检出变化，返回 `ASSERTION_FAILED` 和退出码 1 |
| 恢复首页后复测 | 通过，原基准图的摘要未变 |

独立读取 314 × 181 像素的裁剪图片，逐像素核对 4,390 个变化点。以下三张图与这次运行保存的文件摘要一致。

| 基准图 | 实际图 | 变化像素 |
| --- | --- | --- |
| ![选中的组件页签](../images/flow-check/expected.png) | ![切换后组件页签](../images/flow-check/actual.png) | ![变化点](../images/flow-check/diff.png) |

本版没有重新跑手机或平板的 20 轮套件。历史长测数据仍对应各自的设备与构建版本。

## 附件核对

用 `Get-FileHash -Algorithm SHA256` 核对下载文件。`SHA256SUMS` 收录其余五个文件的摘要。

| 文件 | SHA-256 |
| --- | --- |
| `maestro-harmonyos-cli-v0.2.1-windows.zip` | `deca958209a49b2ac6f458764e3793d2481ccd0efdbda621dcb28b30a5059182` |
| `maestro-harmonyos-recorder-0.2.1.vsix` | `49b299ae0ef5ac692c0b7bdf60f203ab60164f5df34715af6ab30c3413a3930a` |
| `maestro-harmonyos-portable-v0.2.1-windows.zip` | `7fa19d81ae9c4db3cc02ac160ff8e83075a0d1e0a3e4072a4035dec1ca830756` |
| `release-manifest.json` | `8a4f2a30adb6cbef7036593ce82fb93fec2e1b1b86c6928b52e93990f06bdc6a` |
| `RELEASE-NOTES.md` | `918f8fa7ba99084ad531bad305f79f9ccdacdc901f04c12171ca5371722c7f2a` |
| `SHA256SUMS` | `d35455bc1a7903b0120c3ede3d7dabdba83c90e4eeb772cc7eba034a4a815aec` |

---
name: maestro-harmonyos-release
description: 核对 Maestro HarmonyOS 适配仓、Maestro 源码 fork 和鸿测 Agent 的优化分支是否同步，整理版本差异，核实 Windows CI、CLI、VSIX、便携包、公开镜像和发行摘要。适用于合入、版本升级或发行审计，单纯写用例无需使用。
---

# 从源码变更追到实际下载文件

先确认这次要做的是查状态、合并、准备材料还是公开发布。只有用户要求的范围内才执行远端写操作。已指定手工上传的平台交付本地包和校验值。不要将源码已推送写成新版本已发布。

## 1. 理清仓库和分支

- 适配仓 `HarmonyPandaWorkshop/maestro-harmonyos` 的 `main` 保存补丁、脚本、VS Code 扩展、示例和 README。用 `git worktree list`、`git status --short --branch`、`git branch -vv` 确认目标目录和未提交改动。核对远端时避免输出带凭据的地址。
- 先读适配仓 `source-fork.lock.json` 的 `repository`、`branch`、`commit`、`upstreamCommit`。源码 fork 的鸿蒙分支通常是 `harmonyos/stable`。保留追踪上游的原始 `main`。不要替换锁定分支、上游仓或无关工作树。
- 鸿测 `HarmonyPandaWorkshop/hongce-agent` 独立维护执行器和离线报告。只有涉及接口、证据或报告的变化才需要同步该仓。以实际配置的远端为准。
- 按真实发行标签解析提交，核对多仓提交关系。例如 `git rev-parse 'v0.2.4^{}'`、`git diff --stat v0.2.4..main`，再对照两个版本的源码锁和 CLI 实际行为。区分原本支持、这次新增、需显式启用和未发布。

把 `$skill` 指向本 Skill 根目录。下面是分支核对示例，在适配仓根目录执行。`$feature`、`$sourceFeature`、`$agentFeature` 分别填三个仓库自己的本地开发分支名，`$fork` 和 `$hongce` 用各自工作树根目录，`$tag` 填适配仓已有发行标签。

```powershell
$check = Join-Path $skill 'scripts/branch_status.py'
python -B $check --repo . --target main --candidate $feature --tag $tag
$adapterStatus = $LASTEXITCODE
python -B $check --repo $fork --fork-lock ./source-fork.lock.json --candidate $sourceFeature
$forkStatus = $LASTEXITCODE
python -B $check --repo $hongce --target main --candidate $agentFeature
$agentStatus = $LASTEXITCODE
```

逐项读取退出码。默认只查本地。需要在线核对时，在对应命令加 `--remote origin`，有已配置的镜像再加 `--remote github`。这些参数只读同名远端分支，不执行 fetch 或 push。0 表示所查条件满足，1 表示存在差异，2 表示缺引用、历史不可读或连接异常。浅克隆和压缩合并时不能单凭祖先检查否定已合入，需查看对应 PR 和内容差异。`pinnedAncestor` 说明锁定提交仍在历史中，`exactlyPinned` 说明恰好位于分支尖端。

## 2. 核对源码和 CI

在适配仓中运行，`$fork` 指向包含所需两个提交的源码仓，`$evidence` 是本次的新目录。

```powershell
node scripts/verify-source-fork.mjs --repository $fork --output "$evidence/source-fork.json"
if ($LASTEXITCODE -ne 0) { throw '上游、补丁与源码树未核对通过' }
```

在差异未解释前，保留本地改动并停止相关合入。需要重放时从锁定上游另建全新工作树，不清空他人现有检出。合入前核实提交范围、祖先关系、同名远端分支和各自仓库规范。先保证源码提交可从锁定的远端获取，再同步引用它的适配仓和相关鸿测变更。合入后逐个 `git ls-remote --heads` 回读，不强推或自动删分支。

驱动调整命令形态时，同时检查 `maestro-test/src/test/kotlin/maestro/harmonyos/SimulatedHarmonyOSDevice.kt` 等测试设备是否理解新命令。驱动单测和真机回归都可能通过，模拟设备仍可能拒绝新的组合查询。对照 `scripts/ci/build-windows.ps1` 的 `flow-cli-tests` 阶段，在已应用当前补丁的独立源码树至少跑完这一组，再核对 JUnit 里实际执行数。现行版本可从该源码树根目录运行以下命令。

```powershell
& .\gradlew.bat --no-daemon --console=plain `
  :maestro-test:test --tests 'maestro.harmonyos.*' `
  :maestro-cli:test --tests 'maestro.cli.harmonyos.*' --tests 'maestro.cli.session.*' `
  --tests 'maestro.cli.command.TestCommandTest' --tests 'maestro.cli.command.CheckSyntaxCommandTest'
if ($LASTEXITCODE -ne 0) { throw 'Flow 或 CLI 回归失败，先查对应模块的 JUnit' }
```

在 `.github/workflows/windows-build.yml` 查实际触发条件。从运行记录核对事件、分支、完整 SHA 和作业结论。先查小附件 `windows-evidence`，对照 `host-job.json`、`source-fork.json`、`core-test-results.json`、`script-tests/summary.json`、`flow-syntax.xml`、插件日志和 `SHA256SUMS`。区分平台排除、取消和失败。下载 `windows-cli`、`windows-vsix` 时，外层归档按平台摘要核对，内部文件按同次作业的清单核对。主机通过和设备回归分列。

## 3. 检查对外发行

在含 `scripts/verify-release.mjs` 的当前适配源码仓运行。`$tag` 包含 v 前缀，`$commit` 是实际构建的完整提交，`$trustedHash` 从独立交接记录取 SHA256SUMS 的 SHA-256。若仅能自校验，明确报告可信来源缺失。每次切换版本要更新这三个值。

```powershell
$pin = @('--tag',$tag,'--commit',$commit,'--checksums-sha256',$trustedHash)
node scripts/verify-release.mjs @pin --directory $download
if ($LASTEXITCODE -ne 0) { throw '发行附件或版本信息有误' }
```

- 在线核对时用 `--provider github` 或 `--provider atomgit` 替换 `--directory $download`。需要留存才加 `--save-to 新目录`，大文件网络中断可用 `--segmented`。它会实际下载大文件。某一平台匿名访问返回 404 时，只能确认该入口未取到附件。
- 依据 `docs/release-verification.md` 和对应的 `docs/releases` 记录检查该版实际附件。六件套通常包括 CLI、VSIX、便携包、发行说明、清单及 SHA256SUMS。检查便携包用 `node scripts/verify-agent-bundle.mjs --archive $portable --expected-sha256 $portableHash --extract-to $fresh --self-test --java "$env:JAVA_HOME/bin/java.exe" --artifacts $checks`，所有输出用新路径。
- 用刚解出的 CLI 做语法和设备冒烟，VSIX 在隔离配置下检查真实回放和失败定位。不能用工作区产物替代发行附件。分别写明使用的是工作树、CI 成品还是实际下载件。

交接时列出每个已同步的分支及短 SHA、CI 链接和验证范围、实际可下载标签、未发或待人工上传的部分。README 的下载入口跟随可获得的安装包，主干独有功能单列。

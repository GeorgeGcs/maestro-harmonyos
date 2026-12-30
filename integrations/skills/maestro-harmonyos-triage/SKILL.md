---
name: maestro-harmonyos-triage
description: 诊断 Maestro HarmonyOS 回放失败、子 Flow 重试、HDC 或 RPC 超时、截图比对、停止后设备隔离。适用于用户提供回放目录、summary.json、JUnit、VS Code 日志或鸿测证据的场景，先离线还原失败步骤和收尾状态。
---

# 从具体尝试定位失败

先读现有归档。区分执行进程退出、业务断言、证据完整性、设备释放四个结果。退出码、截图或单个 `cleanup.state` 都不能代表其他三项。保留首轮结果及原始文件，复跑写入新目录。

## 先找到同一次尝试

先把 `$skill` 指向本 Skill 根目录。以下 Python 3 脚本只读显式传入的 JSON，不访问设备，不输出原始日志或设备号。两种调用按现有材料选用。

```powershell
python -B "$skill/scripts/read_run.py" "$batch/summary.json"
python -B "$skill/scripts/read_run.py" "$attempt/result.json" "$attempt/evidence-index.json"
```

- 批次类型应是 `maestro.harmonyos.shard-result`。按 `shards[].index` 找计划位置，对照 `flows` 和 `plan.shards`。`nonPassing.position` 从 1 开始。`releaseUnconfirmed` 列出原汇总写入时未确认释放的位置。没有汇总时先查启动器退出码和预检，不要伪造一个执行结果。
- 从批次根目录核实对应的 `shards[].attempt` 确实指向本次归档，拒绝越界路径或链接。单次运行则直接找对应的 `result.json`。同时核对 `runId` 和 `attemptId`，不要从不同目录拼证据。
- 脚本返回 0 仅表示读取成功，2 表示材料不适用、缺失或矛盾。`evidenceVerified` 固定为假。要核验原始材料，在可信适配仓执行下面的命令，报告用全新路径。

```powershell
node scripts/shard-report.mjs --input "$batch/summary.json" --verify-evidence --output "$review/batch.html"
```

若出现 `RESULT_UNCONFIRMED` 或 `RELEASE_UNCONFIRMED`，记录原退出码与原因。需要查看部分结果时，另存仅供排障的摘要，不能作为已核验结果。

```powershell
node scripts/shard-report.mjs --input "$batch/summary.json" --output "$review/incomplete-summary.html"
```

单次尝试可独立导出，在可用的归档上执行。

```powershell
node scripts/export-run-evidence.mjs --attempt $attempt --output "$review/attempt.html"
```

## 找到最早可解释的错误

1. `failedStepId` 是本次报告指向的具体步骤。按相同 `stepId` 找 `evidence-index.json`、源码位置、前后画面及 `transport-<stepId>.log`。`firstProblemInIndex` 仅表示索引次序，跨设备要看各自时间线。无步骤编号的运行日志单列，不能拿它定位 YAML 行。
2. 子 Flow 重试可能反复走同一行。按尝试号、重试上下文、步骤编号区分。VS Code 可从失败步骤直接打开源码和「步骤通道日志 · RPC / HDC」。只有 `commandIndex` 时用源码映射或编辑器定位，切勿直接当作行号。
3. 逐段确认最后完成的事件。判断代理是否启动、是否真正经 RPC 取树、是否回退到 HDC、点击是否派发、下一棵树是否返回。区分操作超时和操作后的观察超时。例如点击后取树超时，保留“动作结果未知”，不要自动补点。
4. 截图断言核对所选基准、实际图、差异图、尺寸、裁剪、阈值和原始哈希。区分缺图、尺寸不一致及相似度不足。缺少差异图时说明原因，不能拿本次失败图直接覆盖基准。
5. 若释放未确认，保留会话占用。按 `docs/session-maintenance.md` 和具体版本的恢复入口核对原设备、原主机、原会话及操作完成凭据。不要删除锁、清全局转发或杀其他会话。后续恢复单独记时间和依据，原批结果保持不变。

交付一段能直接行动的结论。写明哪个 Flow 的哪次尝试、哪一步出现了什么，哪些仅为推断，设备释放证据在哪里，以及最小复验动作。公开日志先脱敏。

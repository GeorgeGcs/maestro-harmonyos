import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isMain } from './is-main.mjs';
import { analyzeSeries } from './shards/series.mjs';
import { noLinks, requireValue } from './validation/io.mjs';

const usage = 'node scripts/shard-series.mjs (--input batch/summary.json [--input ...] | --replay directory --expected-rounds N) ' +
  '[--baseline previous/summary.json ... | --baseline-replay directory --expected-rounds N] ' +
  '[--context environment.json [--vary field]] [--expected-rounds N] [--require-success] [--require-comparable] --output <new.md|new.json>';
const notes = {
  PARTIAL_TRACE: '步骤记录不全', DYNAMIC_INPUT: '存在动态依赖', FAILED_BATCH: '包含失败批次',
  RETRY_OBSERVED: '出现步骤重试或补点', TRANSPORT_CHANGE: '出现取树失败或回退',
  DIFFERENT_WORK: '模式或输入不同', DIFFERENT_VARIABLES: '运行参数不同',
  DIFFERENT_REPLICAS: '全量复测的设备或顺序不同', SAMPLE_COUNT: '两组轮数不同或不足三轮', NO_MEDIAN: '缺少有效中位数',
  MIXED_ENVIRONMENTS: '同组内有多种环境', UNDECLARED_CHANGE: '存在未声明的环境或分配变化',
  MISSING_VARIATION: '未观察到指定的变量变化', DIFFERENT_POSITIONS: '设备或顺序不同',
  BACKEND_UNOBSERVED: '缺少取树后端记录', BACKEND_MISMATCH: '取树记录与环境声明不符',
  RETRY_UNOBSERVED: '部分通过批次缺少完整的重试轨迹',
};
const seconds = ms => ms == null ? '—' : (ms / 1000).toFixed(3);
const note = codes => codes.map(code => notes[code]).join('、');

function table(group, name) {
  const timing = group.timings;
  const lines = [
    '## ' + name, '',
    group.devices + ' 台设备，' + (group.mode === 'all' ? '每台执行整套' : '按入口分担') +
      '。通过 ' + group.passed + ' / ' + group.batches + ' 轮，其中有记录的重试轮数为 ' + group.retried + '。',
    '', '| 通过轮次的耗时（秒） | 最短 | 中位数 | P95 | 最长 |', '| --- | ---: | ---: | ---: | ---: |',
    '| ' + group.passed + ' 轮 | ' + [timing?.minMs, timing?.medianMs, timing?.p95Ms, timing?.maxMs].map(seconds).join(' | ') + ' |',
    '', '| 轮次 | 通过 / 执行 | 总计（秒） | 首台起跑前 | 执行区间 | 末台执行后 | RPC / HDC 成功取树 | 回退次数 | 补点次数 |',
    '| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const r of group.rounds) {
    const t = r.transport;
    lines.push('| ' + [r.number, r.passed + ' / ' + r.executions, ...[r.elapsedMs, r.startMs, r.runWindowMs, r.tailMs].map(seconds),
      t.recordedShards ? t.rpcOk + ' / ' + t.hdcOk : '—', t.recordedShards ? t.fallbackOk + t.fallbackFailed : '—',
      t.retryTaps ?? '—'].join(' | ') + ' |');
  }
  if (group.transport.recordedShards < group.devices * group.batches) {
    lines.push('', '取树和补点次数仅统计有记录的设备。整轮缺少这类记录时显示“—”。');
  }
  const first = group.firstPass;
  lines.push('', '通过的轮次中，' + first.passed + ' 轮未发生 Flow 重试，' +
    first.passedWithRetry + ' 轮发生过重试，' + first.unknown + ' 轮缺少完整轨迹。补点另计。');
  if (group.environments.length > 1) {
    lines.push('', '以下环境分开统计，合并时间只作概览。');
    for (const e of group.environments) {
      lines.push('', '- 环境 ' + e.key.slice(0, 12) + '，第 ' + e.rounds.join('、') + ' 轮，通过 ' +
        e.passed + ' 轮，耗时中位数 ' + seconds(e.timings?.medianMs) + ' 秒。');
    }
  }
  for (const e of group.environments) {
    lines.push('', '环境 ' + e.key.slice(0, 12) + '，执行器 ' + e.runner + '，应用 ' + e.hap + '。', '',
      '| 设备位置 | 类别 | 系统 | API | 取树 | 分辨率 | 密度 | 语言 | 主题 |',
      '| ---: | --- | --- | ---: | --- | --- | ---: | --- | --- |');
    e.devices.forEach((d, i) => lines.push('| ' + [i + 1, d.kind, d.system + ' ' + d.version, d.api, d.backend,
      d.widthPx + ' × ' + d.heightPx, d.densityDpi, d.locale, d.theme].join(' | ') + ' |'));
  }
  const exceptions = group.flows.flatMap((flow, index) => flow.failures.length || flow.retryPassed.length
    ? ['| ' + [index + 1, flow.index, flow.failures.join(', ') || '—', flow.retryPassed.join(', ') || '—',
      flow.mixedOutcomes ? '有通过也有失败' : flow.failures.length ? '全部失败' : '出现重试'].join(' | ') + ' |'] : []);
  if (exceptions.length) lines.push('', '| 入口序号 | 设备位置 | 失败轮次 | 重试后通过轮次 | 观察结果 |',
    '| ---: | ---: | --- | --- | --- |', ...exceptions, '', '入口序号对应 JSON 中 flows 数组的顺序，从 1 开始。');
  for (const [title, launch] of [['紧接 stopApp 的启动', group.launch.afterStop], ['其他启动', group.launch.other]]) {
    if (!launch.launches) continue;
    const checks = launch.focusChecks;
    lines.push('', title + '共 ' + launch.launches + ' 次。');
    if (checks) {
      lines.push('', '有焦点记录 ' + checks.recorded + ' 次，其中稳定 ' + checks.stable + ' 次。有效采样 ' +
        checks.observations + ' 次，查询超时 ' + checks.timeouts + ' 次，读取错误 ' + checks.readErrors +
        ' 次，重新激活 ' + checks.reactivations + ' 次。');
    }
    lines.push('',
      '| 观测区间 | 次数 | 中位数（秒） | P95（秒） |', '| --- | ---: | ---: | ---: |');
    for (const [label, sample] of [['启动指令派发', launch.dispatch], ['派发返回至首次焦点', launch.firstFocus],
      ['派发返回至连续确认焦点', launch.stableFocus], ['整个 launchApp', launch.command],
      ['启动至紧随的 assertVisible 通过', launch.firstVisible]]) {
      if (sample) lines.push('| ' + [label, sample.count, seconds(sample.medianMs), seconds(sample.p95Ms)].join(' | ') + ' |');
    }
  }
  if (group.warnings.length) lines.push('', '需核对的情况包括' + note(group.warnings) + '。');
  return lines.join('\n');
}

// Keep the portable Markdown table free of raw filenames, device identifiers and CLI arguments.
export function markdown(report) {
  const lines = ['# Maestro HarmonyOS 多轮回归', ''];
  if (report.context.source === 'declared') {
    lines.push('环境由操作者提供，已按每份批次摘要的 SHA-256 绑定。' +
      (report.context.vary ? '指定变量为 ' + report.context.vary + '。' : '未指定可变字段。') +
      (report.context.differences.length ? '差异字段有 ' + report.context.differences.join('、') + '。' : ''), '');
  } else {
    lines.push('仅核对了批次回执。未提供环境记录，时间差不能单独用来判定版本提速。', '');
  }
  const c = report.comparison;
  if (c) {
    if (c.reasons.length) lines.push('未计算两组时长差。' + note(c.reasons) + '。');
    else if (c.deltaMs === 0) lines.push('两组的批次耗时中位数相同。');
    else lines.push('本组批次耗时中位数比对照组' + (c.deltaMs > 0 ? '增加 ' : '减少 ') +
      seconds(Math.abs(c.deltaMs)) + ' 秒（' + Math.abs(c.deltaPercent) + '%）。');
    if (!c.samePositions) lines.push('', '两组的设备列表或顺序不同。');
    lines.push('');
  }
  lines.push(table(report.current, '本组'));
  if (report.baseline) lines.push('', table(report.baseline, '对照组'));
  lines.push('', '## 统计范围', '',
    '轮次按输入顺序排列。每轮均已核对原始回执、设备释放和 JUnit。通过数按批次最终结果统计，重试指轨迹中可见的第二次及以后尝试。',
    '', '时间从批次开始算到全部设备任务结束。执行区间从首台开始执行到末台完成执行，包含多台重叠的时间。外部安装、CLI 启动和 RPC 准备另计。',
    '', '批次耗时仅统计通过轮次，满 20 个样本才显示 P95。启动样本统计成功的启动步骤，首次可见指紧随的可见性断言通过时刻。环境声明和人工操作需结合现场记录核实。', '');
  return lines.join('\n');
}

// A replay directory is only a locator. Verify every original summary and all evidence
// below it as for explicit --input. Never silently reduce the sample after a failed launch.
async function replayFiles(root, files, count) {
  if (root === undefined) return files;
  requireValue(!files && root.trim() && count !== undefined,
    'Use one source per group. Replay directories require --expected-rounds.');
  await noLinks(root);
  const seen = new Set();
  const directory = await fs.opendir(root);
  for await (const entry of directory) {
    if (!/^batch-/i.test(entry.name)) continue;
    requireValue(entry.isDirectory() && /^batch-[1-9]\d*$/.test(entry.name) && seen.size < count,
      'Unexpected replay batch directory.');
    seen.add(entry.name);
  }
  const expected = Array.from({ length: count }, (_, i) => 'batch-' + (i + 1));
  requireValue(expected.every(name => seen.has(name)), 'Replay directory is missing expected batches.');
  return expected.map(name => path.join(root, name, 'summary.json'));
}

export async function run(args) {
  const repeat = { type: 'string', multiple: true };
  const { values: options } = parseArgs({ args, options: {
    replay: { type: 'string' }, 'baseline-replay': { type: 'string' },
    input: repeat, baseline: repeat, 'expected-rounds': { type: 'string' }, output: { type: 'string' },
    context: { type: 'string' }, vary: { type: 'string' },
    'require-success': { type: 'boolean' }, 'require-comparable': { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (options.help) { console.log(usage); return 0; }
  const { output } = options;
  const count = options['expected-rounds'];
  requireValue(count === undefined || /^(?:[1-9]\d?|100)$/.test(count), usage);
  const input = await replayFiles(options.replay, options.input, count);
  const baseline = await replayFiles(options['baseline-replay'], options.baseline, count);
  const strict = options['require-comparable'];
  requireValue(!strict || (baseline?.length && options.context), '--require-comparable needs --baseline and --context.');
  const ext = path.extname(output ?? '').toLowerCase();
  requireValue(input?.length && [...input, ...(baseline ?? [])].every(f => f.trim().length) &&
    ['.json', '.md'].includes(ext), usage);
  await noLinks(output);
  const report = await analyzeSeries({ input, baseline, context: options.context, vary: options.vary,
    expected: count === undefined ? undefined : Number(count) });
  const contents = ext === '.json' ? JSON.stringify(report, null, 2) + '\n' : markdown(report);
  requireValue(Buffer.byteLength(contents) <= 48 * 1024 * 1024, 'Report exceeds the output limit.');
  await fs.writeFile(output, contents, { flag: 'wx', mode: 0o600 });
  console.log('Verified ' + report.current.batches + ' batches, ' + report.current.passed + ' passed.');
  if (strict && report.comparison.reasons.length) {
    console.error('Comparison blocked: ' + report.comparison.reasons.join(', '));
    return 1;
  }
  return options['require-success'] && report.current.failed ? 1 : 0;
}

if (isMain(import.meta)) {
  try { process.exitCode = await run(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 2; }
}

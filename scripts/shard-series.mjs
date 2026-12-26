import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isMain } from './is-main.mjs';
import { analyzeSeries } from './shards/series.mjs';
import { noLinks, requireValue } from './validation/io.mjs';

const usage = 'node scripts/shard-series.mjs --input batch/summary.json [--input ...] [--baseline previous/summary.json ...] ' +
  '[--expected-rounds N] [--require-success] --output <new.md|new.json>';
const notes = {
  PARTIAL_TRACE: '步骤记录不全', DYNAMIC_INPUT: '存在动态依赖', FAILED_BATCH: '包含失败批次',
  RETRY_OBSERVED: '出现步骤重试或补点', TRANSPORT_CHANGE: '出现取树失败或回退',
  DIFFERENT_WORK: '模式或输入不同', DIFFERENT_VARIABLES: '运行参数不同',
  DIFFERENT_REPLICAS: '全量复测的设备或顺序不同', SAMPLE_COUNT: '两组轮数不同或不足三轮', NO_MEDIAN: '缺少有效中位数',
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
  if (group.warnings.length) lines.push('', '需核对的情况包括' + note(group.warnings) + '。');
  return lines.join('\n');
}

// Keep the portable Markdown table free of raw filenames, device identifiers and CLI arguments.
export function markdown(report) {
  const lines = ['# Maestro HarmonyOS 多轮回归', ''];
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
    '', '仅通过的轮次参与耗时统计，满 20 个样本才显示 P95。报告无法判断应用版本、设备系统、测试数据和人工操作是否相同，需要结合现场记录核实。', '');
  return lines.join('\n');
}

export async function run(args) {
  const repeat = { type: 'string', multiple: true };
  const { values: options } = parseArgs({ args, options: {
    input: repeat, baseline: repeat, 'expected-rounds': { type: 'string' }, output: { type: 'string' },
    'require-success': { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (options.help) { console.log(usage); return 0; }
  const { input, baseline, output } = options;
  const count = options['expected-rounds'];
  const ext = path.extname(output ?? '').toLowerCase();
  requireValue(input?.length && [...input, ...(baseline ?? [])].every(f => f.trim().length) &&
    (count === undefined || /^(?:[1-9]\d?|100)$/.test(count)) && ['.json', '.md'].includes(ext), usage);
  await noLinks(output);
  const report = await analyzeSeries({ input, baseline, expected: count === undefined ? undefined : Number(count) });
  const contents = ext === '.json' ? JSON.stringify(report, null, 2) + '\n' : markdown(report);
  requireValue(Buffer.byteLength(contents) <= 48 * 1024 * 1024, 'Report exceeds the output limit.');
  await fs.writeFile(output, contents, { flag: 'wx', mode: 0o600 });
  console.log('Verified ' + report.current.batches + ' batches, ' + report.current.passed + ' passed.');
  return options['require-success'] && report.current.failed ? 1 : 0;
}

if (isMain(import.meta)) {
  try { process.exitCode = await run(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 2; }
}

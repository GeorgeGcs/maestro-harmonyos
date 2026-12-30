// Recompute from these two fixed exports. Their fields contain no quoted text.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const read = name => readFileSync(new URL(name, import.meta.url))
const flowHash = createHash('sha256').update(read('target.yaml')).digest('hex')
const planHash = 'f5ab4178b85a9aca71f4df37b2790e5f927f8429a1208f5cb819bd974987e81a'

function load(group) {
  const [line, ...lines] = read(group + '.csv').toString('utf8').trimEnd().split(/\r?\n/)
  const fields = line.split(',')
  assert.equal(new Set(fields).size, fields.length)
  assert.equal(lines.length, 12)
  const rows = lines.map((text, i) => {
    const cells = text.split(',')
    assert.equal(fields.length, cells.length)
    const r = Object.fromEntries(fields.map((key, j) => [key, cells[j]]))
    assert.equal(+r.order, i + 1)
    assert.equal(+r.pair, Math.floor(i / 2) + 1)
    assert.equal(r.version, 'abba'[i % 4])
    assert.equal(r.driver, r.version === 'a' ? '2b98963a' : 'd1e7bcc0')
    assert.equal(r.attempt, '1')
    assert.equal(r.status, 'passed')
    assert.equal(r.cleanup, 'complete')
    if (group === 'solo') {
      assert.equal(r.flowSHA256, flowHash)
      assert.equal(r.taps, '2')
      assert.equal(r.layouts, r.dumps)
      assert.ok(Math.abs(+r.tapMs - r.tapId3Ms - r.tapId0Ms) < 0.002)
      assert.ok(+r.totalSeconds > +r.flowSeconds)
    } else {
      assert.equal(r.planSHA256, planHash)
      assert.deepEqual([r.taps, r.inputText, r.swipes, r.junit, r.screenshots], ['25', '3', '1', '5', '6'])
      assert.ok(+r.totalSeconds > +r.batchSeconds)
    }
    return r
  })
  return ['a', 'b'].map(v => rows.filter(r => r.version === v))
}

function median(values) {
  assert.ok(values.every(v => Number.isFinite(v) && v > 0))
  const sorted = values.toSorted((a, b) => a - b)
  return (sorted[2] + sorted[3]) / 2
}

for (const [group, columns] of Object.entries({
  solo: ['flowSeconds', 'totalSeconds', 'tapMs', 'layouts', 'hdcCalls', 'recv', 'rm'],
  dual: ['batchSeconds', 'totalSeconds', 'layouts', 'hdcCalls', '01-buttons', '02-dialogs', '03-input', '04-scroll', '05-hide-keyboard'],
})) {
  const arms = load(group)
  console.log(group, 'metric, median A, median B, reduction, B faster or lower')
  for (const col of columns) {
    const [a, b] = arms.map(rows => rows.map(r => +r[col]))
    const old = median(a)
    const current = median(b)
    const wins = b.filter((v, i) => v < a[i]).length
    console.log([col, old.toFixed(4), current.toFixed(4), ((1 - current / old) * 100).toFixed(2) + '%', wins + '/6'].join(', '))
  }
}

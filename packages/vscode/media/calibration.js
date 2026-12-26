'use strict';
(() => {
  const form = document.querySelector('form');
  const field = document.getElementById('threshold');
  const summary = document.getElementById('result');
  const rows = [...document.querySelectorAll('tr[data-match]')];
  function update() {
    const threshold = field.valueAsNumber;
    const valid = Number.isFinite(threshold) && threshold >= 0 && threshold <= 100;
    let missed = 0, falseAlarms = 0;
    for (const row of rows) {
      const cell = row.querySelector('.outcome');
      const matched = Number(row.dataset.match) >= threshold;
      const normal = row.dataset.group === 'normal';
      const wrong = valid && matched !== normal;
      cell.classList.toggle('incorrect', wrong);
      if (wrong && normal) falseAlarms++;
      if (wrong && !normal) missed++;
      cell.textContent = !valid ? '—' : normal ? (matched ? '通过' : '误报') : (matched ? '漏检' : '检出变化');
    }
    summary.textContent = !valid ? '请输入 0 到 100 之间的数字。' :
      missed || falseAlarms ? `漏检 ${missed} 张 · 误报 ${falseAlarms} 张` : '当前阈值可以区分这两组样本。';
    summary.classList.toggle('incorrect', !valid || missed + falseAlarms > 0);
  }
  field.addEventListener('input', update);
  form.addEventListener('reset', () => queueMicrotask(update));
  form.addEventListener('submit', e => e.preventDefault());
  update();
})();

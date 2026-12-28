import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const src = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const tightWhy = src.match(/^const tightWhy = .*;$/m)[0];
const priceTip = src.slice(src.indexOf('const priceTip ='), src.indexOf('const posTip ='));
// 独立执行共享说明函数，不能意外依赖 renderPool 内部的局部变量。
const ctx = vm.createContext({
  pct: v => (v * 100).toFixed(2) + '%',
  fp: v => (v * 100).toFixed(0) + '%',
  sgn: v => (v * 100).toFixed(1) + '%',
});
vm.runInContext(`${tightWhy}\n${priceTip}\nthis.renderWhy = tightWhy; this.renderTip = priceTip;`, ctx);

test('买入线超过年内高点时，共享说明无需榜单内部格式化函数', () => {
  assert.match(ctx.renderWhy({ sgH: true, hi52: 4.35 }), /¥4\.350/);
  assert.match(ctx.renderWhy({ sgH: true, hi52: 331.88 }), /¥331\.88/);
});

test('价格单元格生成完整提示时，收紧买入线分支不再中断榜单', () => {
  const o = {
    sgH: true, hi52: 4.35, lo52: 3.8, F: 5, dps: .2, y50: .04, Fy: 5,
    L: 4, ty: .05, Ly: 4, dd: -.02, r4: -.01, sm: .05,
    b1: 4.1, b1Raw: 4.606, b1Ma: 4.32, b2: 3.9,
  };
  assert.match(ctx.renderTip(o), /原买入线 4\.61 因原买入线高于近一年最高周收盘价 ¥4\.350/);
});

test('其他收紧原因和无原因回退均可独立渲染', () => {
  const why = ctx.renderWhy({ sgS: true, sgD: true, sgP: { nm: '三季报', npy: -12 } });
  assert.match(why, /四档会一次跌穿/);
  assert.match(why, /下跌通道/);
  assert.match(why, /三季报累计归母利润同比 -12\.0%/);
  assert.equal(ctx.renderWhy({}), '还在创近期新低');
});

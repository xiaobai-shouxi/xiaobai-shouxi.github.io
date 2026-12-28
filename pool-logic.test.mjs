import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const src = readFileSync(new URL('./index.html', import.meta.url), 'utf8');

function grab(name) {
  const fn = src.indexOf(`function ${name}`);
  const cn = src.indexOf(`const ${name} =`);
  const start = fn >= 0 ? fn : cn;
  if (start < 0) throw new Error(`缺少 ${name}`);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`函数没收尾 ${name}`);
}

const TODAY = new Date().toISOString().slice(0, 10);
const code = [
  `const TODAY = ${JSON.stringify(TODAY)};`,
  'const iso = d => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");',
  'const addDays = (s, n) => { const d = new Date(s + "T00:00:00"); d.setDate(d.getDate() + n); return iso(d); };',
  grab('sgOf'),
  grab('fwdAdj'),
  grab('poolPullback'),
  grab('poolTier'),
  grab('poolEntryGuard'),
  grab('gambPrice'),
  grab('distressAct'),
  grab('yieldLadder'),
  grab('dayAmp'),
  grab('gridOn'),
  grab('POOL_BUSINESS'),
  grab('poolBusiness'),
  'const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);',
].join('\n');
const fns = new Function(`${code}\nreturn { sgOf, fwdAdj, poolPullback, poolTier, gambPrice, distressAct, yieldLadder, dayAmp, gridOn, poolBusiness, poolEntryGuard };`)();

const pbBars = prices => prices.map((p, i) => [new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10), p + .05, p - .05, p]);
const pbRun = (rows, evs = [], live = false, today = rows.at(-1)[0]) => fns.poolPullback(rows, evs, today, live);
test('连跌与5日收益按收盘计算,能区分上升趋势内的三日回调', () => {
  const ps = Array.from({ length: 80 }, (_, i) => 10 + i * .1); ps.splice(-3, 3, 17.5, 17.2, 16.9);
  const r = pbRun(pbBars(ps));
  assert.equal(r.streak, 3); assert.equal(r.trend, 'up'); assert.equal(r.watch, true);
  assert.ok(Math.abs(r.r5 - (16.9 / ps[74] - 1)) < 1e-12);
});
test('现金除息缺口不会被识别为连续下跌或高点回撤', () => {
  const rows = pbBars(Array.from({ length: 80 }, (_, i) => i < 77 ? 10 : 9.5));
  const r = pbRun(rows, [{ ex: rows[77][0], ps: .5, sg: 0 }]);
  assert.equal(r.streak, 0); assert.ok(Math.abs(r.dd) < 1e-12); assert.equal(r.watch, false);
});
test('送转除权不会伪造短期跌幅', () => {
  const rows = pbBars(Array.from({ length: 80 }, (_, i) => i < 77 ? 20 : 10));
  const r = pbRun(rows, [{ ex: rows[77][0], ps: 0, sg: 1 }]);
  assert.equal(r.streak, 0); assert.ok(Math.abs(r.r5) < 1e-12);
});
test('盘中当日不计入连跌,未来日线也不计入', () => {
  const rows = pbBars(Array(80).fill(10)); rows[79] = [rows[79][0], 10, 5, 5];
  const r = pbRun(rows, [], true);
  assert.equal(r.streak, 0); assert.equal(r.date, rows[78][0]);
  assert.equal(pbRun(rows, [], false, rows[78][0]).streak, 0);
});
test('中期下降中的小反弹不包装成上升趋势回调机会', () => {
  const ps = Array.from({ length: 80 }, (_, i) => 20 - i * .1); ps[79] = ps[78] + .05;
  const r = pbRun(pbBars(ps)); assert.equal(r.trend, 'weak'); assert.equal(r.stage, 'weak'); assert.equal(r.watch, false);
});
test('回调后收涨且低点抬高才标初步企稳', () => {
  const ps = Array.from({ length: 80 }, (_, i) => 10 + i * .1); ps.splice(-4, 4, 17.5, 17.2, 16.9, 17.0);
  const r = pbRun(pbBars(ps)); assert.equal(r.stage, 'steady'); assert.equal(r.streak, 0); assert.equal(r.watch, true);
});
test('缺历史、旧日线和平收不会冒充有效回调信号', () => {
  assert.equal(pbRun(pbBars(Array(20).fill(10))), null);
  assert.equal(pbRun(pbBars(Array(30).fill(10))).trend, 'short');
  const rows = pbBars(Array(80).fill(10));
  const old = pbRun(rows, [], false, '2026-12-28'); assert.equal(old.stale, true); assert.equal(old.watch, false);
  const flat = pbRun(rows); assert.equal(flat.streak, 0); assert.equal(flat.stage, 'high');
});

const bizFin = (q = {}) => ({ qs: [{ d: TODAY, y: TODAY.slice(0, 4), nm: '最新季报', kf: 100, kfy: 35.64, npy: -30.29, revy: 14.06, ...q }] });
test('业务摘要区分扣非增长和归母下滑,不改变原有结论', () => {
  const o = { code: 'test', t: 'cyc', cfT: 2, cl: { c: 'y' } }, before = structuredClone(o);
  const b = fns.poolBusiness(o, bizFin());
  assert.equal(b.tags[0].t, '扣非高增长');
  assert.match(b.tags[0].tip, /归母净利润同比 -30.3%/);
  assert.deepEqual(o, before);
  assert.ok(b.tags.length <= 3);
});
test('现金流风险不会被高增长和业务亮点挤掉', () => {
  const b = fns.poolBusiness({ code: '002746', t: 'cyc', cfT: .54, yld: .05 }, bizFin());
  assert.equal(b.tags[1].t, '现金流偏弱');
  assert.equal(b.tags[1].warn, true);
});
test('没有扣非同比时只概括归母,不编造主业增长', () => {
  const b = fns.poolBusiness({ code: 'test' }, bizFin({ kfy: null, npy: 30 }));
  assert.equal(b.tags[0].t, '归母高增长');
  assert.match(b.tags[0].tip, /缺少扣非增长数据/);
});
test('亏损和扭亏不会被百分比包装成高增长', () => {
  assert.equal(fns.poolBusiness({}, bizFin({ kf: -100, kfy: 50 })).tags[0].t, '扣非亏损');
  const f = bizFin();
  f.qs.push({ d: (+f.qs[0].y - 1) + TODAY.slice(4), kf: -10 });
  assert.equal(fns.poolBusiness({}, f).tags[0].t, '扣非扭亏');
});
test('旧报告期的人工业务解释不沿用到新财报', () => {
  const b = fns.poolBusiness({ code: '002299' }, bizFin({ d: TODAY === '2026-09-30' ? '2026-10-01' : TODAY }));
  assert.ok(!b.tags.some(x => x.t === '深加工放量' || x.t === '种源降本'));
  assert.equal(b.url, '');
});
test('缺财报和过期财报不生成当前经营判断', () => {
  assert.equal(fns.poolBusiness({}, null).tags[0].t, '财报待补齐');
  assert.equal(fns.poolBusiness({}, bizFin({ d: '2000-01-01' })).tags[0].t, '财报待更新');
});
test('金融股不使用普通企业的现金流覆盖标签', () => {
  const b = fns.poolBusiness({ t: 'fin', cfT: .1 }, bizFin());
  assert.ok(!b.tags.some(x => /现金/.test(x.t)));
});
test('圣农同报告期显示经核实的业务原因和来源', () => {
  const at = new Function(code.replace(`const TODAY = ${JSON.stringify(TODAY)};`, 'const TODAY = "2026-12-28";') + '\nreturn poolBusiness;')();
  const b = at({ code: '002299', t: 'cyc', cfT: 4.85 }, bizFin({ d: '2026-09-30', y: '2026' }));
  assert.deepEqual(b.tags.map(x => x.t), ['扣非高增长', '深加工放量', '种源降本']);
  assert.match(b.url, /^https:\/\/static\.cninfo\.com\.cn\//);
});

test('送转股数按每 10 股折成比例', () => {
  assert.equal(fns.sgOf('10派5.00元(含税)送2股转增3股'), 0.5);
  assert.equal(fns.sgOf('10派3.00元'), 0);
});

test('前复权抹平送转缺口，最后一根仍是现价', () => {
  const bars = [['2024-01-05', 10], ['2024-01-12', 10], ['2024-01-19', 5]];
  const adj = fns.fwdAdj(bars, [{ ex: '2024-01-15', ps: 0, sg: 1 }]);
  assert.deepEqual(adj.map(v => +v.toFixed(4)), [5, 5, 5]);
});

test('前复权抹平现金除息缺口', () => {
  const bars = [['2024-01-05', 10], ['2024-01-12', 9.5]];
  const adj = fns.fwdAdj(bars, [{ ex: '2024-01-08', ps: 0.5, sg: 0 }]);
  assert.equal(+adj[0].toFixed(4), 9.5);
  assert.equal(+adj[1].toFixed(4), 9.5);
});

test('没有除权时前复权等于原价', () => {
  const bars = [['2024-01-05', 8], ['2024-01-12', 9]];
  assert.deepEqual(fns.fwdAdj(bars, []), [8, 9]);
});

test('数据不足是待验证，不是一般观察；已知风险仍优先', () => {
  assert.equal(fns.poolTier({ hard: true, unverified: true, t: 'stable', Q: 90, C: 0.8, P: 0.8 }), 'r');
  assert.equal(fns.poolTier({ hard: false, unverified: true, t: 'stable', Q: 90, C: 0.8, P: 0.8 }), 'd');
  assert.equal(fns.poolTier({ hard: false, unverified: false, t: 'stable', Q: null, C: 0.8, P: 0.8 }), 'd');
  assert.equal(fns.poolTier({ hard: false, unverified: false, t: 'stable', Q: 80, C: null, P: 0.8 }), 'd');
  assert.equal(fns.poolTier({ hard: false, unverified: false, t: 'cyc', Q: 80, C: 0.8, P: 0.8 }), 'y');
  assert.equal(fns.poolTier({ hard: false, unverified: false, t: 'stable', Q: 60, C: 0.8, P: 0.5 }), 'y');
  assert.equal(fns.poolTier({ hard: false, unverified: false, t: 'stable', Q: 80, C: 0.5, P: 0.5 }), 'y');
  assert.equal(fns.poolTier({ hard: false, unverified: false, t: 'stable', Q: 80, C: 0.7, P: 0.5 }), 'g');
  assert.equal(fns.poolTier({ hard: false, unverified: false, t: 'oth', Q: 80, C: 0.7, P: 0.5 }), 'g');
  assert.equal(fns.poolTier({ hard: false, unverified: false, t: 'oth', Q: 80, C: 0.7, P: 0.1 }), 'y');
  assert.equal(fns.poolTier({ hard: false, live: true, deadGap: false, unverified: false, t: 'fin', Q: 70, C: 0.8, P: 0.5 }), 'k');
  assert.equal(fns.poolTier({ hard: true, live: true, t: 'fin', Q: 90, C: 0.8, P: 0.9 }), 'r');
  assert.equal(fns.poolTier({ hard: false, live: true, deadGap: true, unverified: true, t: 'fin', Q: 90, C: 0.8, P: 0.9 }), 'd');
});

test('困境股博弈价是合理价再往下 1.5 个月度波动', () => {
  assert.equal(fns.gambPrice(10, 0.1), 8.5);
  assert.equal(fns.gambPrice(10, null), null);
  assert.equal(fns.gambPrice(null, 0.1), null);
});

test('困境股不到博弈价不买，跌破就可以轻仓', () => {
  assert.equal(fns.distressAct(8.82, 7.5), 'above');
  assert.equal(fns.distressAct(7.4, 7.5), 'bet');
  assert.equal(fns.distressAct(7.5, 7.5), 'bet');
  assert.equal(fns.distressAct(7.4, null), 'na');
});

test('阶梯价按当前股息率向下取 0.5 个百分点', () => {
  const bank = 8.8 * 0.0591;
  const sh = fns.yieldLadder(bank, 0.0591);
  assert.ok(Math.abs(sh.r1 - 0.055) < 1e-9);
  assert.ok(Math.abs(sh.r2 - 0.06) < 1e-9);
  assert.ok(sh.p1 > 8.8 && sh.p2 < 8.8);
  const gree = 37.13 * 0.0808;
  const gl = fns.yieldLadder(gree, 0.0808);
  assert.ok(Math.abs(gl.p1 - 37.5) < 0.02);
  assert.ok(Math.abs(gl.p2 - 35.29) < 0.02);
  const haier = fns.yieldLadder(19.69 * 0.0453, 0.0453);
  assert.ok(Math.abs(haier.r1 - 0.045) < 1e-9);
  assert.ok(Math.abs(haier.r2 - 0.05) < 1e-9);
  assert.equal(fns.yieldLadder(0, 0.05), null);
  assert.equal(fns.yieldLadder(1, 0), null);
});

test('日振幅是每天高低差的平均，不是 20 日最高减最低', () => {
  const bars = Array.from({ length: 20 }, (_, i) => ['d' + i, 10.19, 10, 10]);
  assert.ok(Math.abs(fns.dayAmp(bars) - 0.019) < 1e-9);
  assert.equal(fns.dayAmp(bars.slice(0, 9)), null);
  const wide = [...bars];
  wide[0] = ['d0', 12, 8, 10];
  assert.ok(fns.dayAmp(wide) < 0.05);
  assert.ok(fns.dayAmp(wide) > 0.019);
});

test('网格只在重点关注到买入价或困境观察到博弈线时出现', () => {
  assert.equal(fns.gridOn({ cl: { c: 'g' }, q: { price: 10 }, b1: 10.5 }), true);
  assert.equal(fns.gridOn({ cl: { c: 'g' }, q: { price: 11 }, b1: 10.5 }), false);
  assert.equal(fns.gridOn({ cl: { c: 'y' }, q: { price: 9 }, b1: 10 }), false);
  assert.equal(fns.gridOn({ cl: { c: 'k' }, q: { price: 7.9 }, gamb: 8, b1: 9 }), true);
  assert.equal(fns.gridOn({ cl: { c: 'k' }, q: { price: 8.8 }, gamb: 7.98, b1: 8.2 }), false);
  assert.equal(fns.gridOn({ cl: { c: 'r' }, q: { price: 5 }, b1: 8, gamb: 7 }), false);
  assert.equal(fns.gridOn({ cl: { c: 'd' }, q: { price: 5 }, b1: 8 }), false);
});


// 回归输入是构造数据,不代表中国联通的实际一年行情或建议交易价格。
const entryFixture = extra => ({ t: 'stable', b1: 4.606, hi52: 4.5, ma52: 4.2, ma13: 4.1, sm: .055, q: { price: 4.28 }, sgS: false, sgD: false, sgP: null, ...extra });
test('稳定行业的买入线超过一年高点也会收紧,不再因行业豁免', () => {
  const o = entryFixture(), g = fns.poolEntryGuard(o);
  assert.equal(g.high, true); assert.equal(g.tight, true);
  assert.ok(g.cap < o.hi52); assert.ok(g.cap < o.q.price);
  assert.ok(Math.abs(g.cap - 4.2 * .945) < 1e-12);
  assert.ok(o.q.price > g.cap * (1 - o.sm)); // 本例不再错误触发第二笔。
});
test('买入线未超过一年高点时,稳定行业保留原规则', () => {
  const g = fns.poolEntryGuard(entryFixture({ hi52: 5, sgP: { npy: -10 }, sgD: true, sgS: true }));
  assert.equal(g.high, false); assert.equal(g.tight, false); assert.equal(g.cap, null);
});
test('银行原有下跌与利润组合规则保留,年内高点检查不受行业限制', () => {
  assert.equal(fns.poolEntryGuard(entryFixture({ t: 'fin', hi52: 5, sgP: { npy: -10 }, sgD: true })).tight, true);
  assert.equal(fns.poolEntryGuard(entryFixture({ t: 'fin', hi52: 5, sgD: true })).tight, false);
  assert.equal(fns.poolEntryGuard(entryFixture({ t: 'fin' })).high, true);
});
test('下方运行取更低均线,缺乏高点数据时不虚构脱节信号', () => {
  const g = fns.poolEntryGuard(entryFixture({ q: { price: 4 } }));
  assert.equal(g.ma, 4.1); assert.ok(Math.abs(g.cap - 4.1 * .945) < 1e-12);
  assert.equal(fns.poolEntryGuard(entryFixture({ hi52: undefined })).high, false);
  assert.equal(fns.poolEntryGuard(entryFixture({ ma52: undefined })).cap, null);
  assert.equal(fns.poolEntryGuard(entryFixture({ sm: 1.2 })).cap, null);
});

/* Pure report-period calculations. Amounts, never cumulative percentages, are differenced. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.QuarterFinance = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const VERSION = 1;
  const fields = ['rev', 'np', 'kf'];
  const names = { rev: '营收', np: '归母利润', kf: '扣非利润' };
  const finite = v => typeof v === 'number' && Number.isFinite(v);
  const num = v => v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
  const day = v => String(v || '').slice(0, 10);
  function normalize(rows) {
    return rows.map(z => ({
      d: day(z.REPORT_DATE), n: day(z.NOTICE_DATE), updated: day(z.UPDATE_DATE), currency: z.CURRENCY || '',
      rev: num(z.TOTALOPERATEREVE), np: num(z.PARENTNETPROFIT), kf: num(z.KCFJCXSYJLR),
      revy: num(z.TOTALOPERATEREVETZ), npy: num(z.PARENTNETPROFITTZ), kfy: num(z.KCFJCXSYJLRTZ),
      single: { rev: num(z.DJD_TOI_YOY), np: num(z.DJD_DPNP_YOY), kf: num(z.DJD_DEDUCTDPNP_YOY) },
    }));
  }
  function quarter(d) { return { '03-31': 1, '06-30': 2, '09-30': 3, '12-31': 4 }[d.slice(5)] || 0; }
  function previous(d) {
    const q = quarter(d), y = +d.slice(0, 4);
    return q === 1 ? `${y - 1}-12-31` : q ? `${y}-${['03-31', '06-30', '09-30'][q - 2]}` : '';
  }
  function series(fin, asOf) {
    const by = new Map();
    for (const r of fin?.reports || []) {
      if (!quarter(r.d) || !r.n || r.n > asOf || r.d > asOf || r.updated > asOf) continue;
      const old = by.get(r.d);
      if (!old || (r.updated || r.n) > (old.updated || old.n)) by.set(r.d, r);
    }
    const amount = (d, key) => {
      const r = by.get(d);
      if (!r || !finite(r[key])) return null;
      if (quarter(d) === 1) return r[key];
      const p = by.get(previous(d));
      if (!p || !finite(p[key]) || !r.currency || r.currency !== p.currency) return null;
      return r[key] - p[key];
    };
    return [...by.values()].sort((a, b) => b.d.localeCompare(a.d)).map(r => {
      const y = +r.d.slice(0, 4), prior = `${y - 1}${r.d.slice(4)}`, data = {};
      for (const key of fields) {
        const current = amount(r.d, key), base = amount(prior, key), direct = r.single?.[key];
        const computed = finite(current) && base > 0 ? (current / base - 1) * 100 : null;
        // Compare provider's direct single-quarter percentage with reconstructed amounts.
        const mismatch = finite(computed) && finite(direct) && Math.abs(computed - direct) > .2;
        const old = by.get(prior), cy = r[key + 'y'];
        const cumulativeMismatch = old?.[key] > 0 && finite(r[key]) && finite(cy) && Math.abs((r[key] / old[key] - 1) * 100 - cy) > .2;
        const currencyMismatch = !!old && (!r.currency || r.currency !== old.currency);
        const comparable = !mismatch && !cumulativeMismatch && !currencyMismatch;
        data[key] = { current, base, yoy: comparable ? computed : null, cumulative: r[key + 'y'],
          mismatch: !comparable, ready: finite(current) && finite(base) && comparable };
      }
      return { d: r.d, n: r.n, q: quarter(r.d), label: `${y}年第${quarter(r.d)}季度单季`, data };
    });
  }
  function metricText(key, m) {
    if (!m?.ready) return `${names[key]}单季${m?.mismatch ? '可比口径待核实' : '数据不足'}`;
    if (m.base <= 0) {
      const t = m.current > 0 ? '扭亏为盈' : m.current === 0 ? '盈亏平衡' : m.base === 0 ? '转亏' : m.current > m.base ? '减亏' : m.current < m.base ? '增亏' : '亏损持平';
      return `${names[key]}${t}（本季${(m.current / 1e8).toFixed(2)}亿元，上年同期${(m.base / 1e8).toFixed(2)}亿元）`;
    }
    return `${names[key]}同比 ${m.yoy >= 0 ? '+' : ''}${m.yoy.toFixed(2)}%`;
  }
  function analyze(fin, asOf) {
    const quarters = series(fin, asOf), latest = quarters[0], reasons = [];
    if (!latest || fin?.quarterVersion !== VERSION) return { ready: false, reasons: ['单季资料待补齐'], quarters, latest: null, token: '' };
    if (fin.qs?.[0]?.d && latest.d !== fin.qs[0].d) reasons.push('最新报告公告日期或单季资料待核实');
    const { rev, np, kf } = latest.data;
    if (fields.some(k => latest.data[k].mismatch)) reasons.push('单季与累计比较数不一致，可比口径待核实');
    if (fields.some(k => !latest.data[k].ready)) reasons.push('最新单季可比数据不足');
    if (kf.ready && kf.current < 0 && kf.base >= 0) reasons.push('最新单季扣非由盈转亏，需复核经营原因');
    if (rev.ready && kf.ready && rev.yoy < 0 && kf.yoy < 0) reasons.push('最新单季营收与扣非利润同比同步下降');
    if ((rev.ready && rev.cumulative >= 0 && rev.yoy < 0) || (kf.ready && kf.cumulative >= 0 && kf.yoy < 0)) reasons.push('累计增长但最新单季转降，需复核投资依据');
    const prior = quarters.find(x => x.d === previous(latest.d));
    const twoLoss = !!(prior && !kf.mismatch && !prior.data.kf.mismatch && finite(kf.current) && finite(prior.data.kf.current) && kf.current < 0 && prior.data.kf.current < 0);
    const trend = prior?.data.kf.ready && kf.ready && finite(kf.yoy) && finite(prior.data.kf.yoy) ? kf.yoy < prior.data.kf.yoy ? 'slower' : kf.yoy > prior.data.kf.yoy ? 'faster' : 'flat' : '';
    const cumulative = latest.q === 4 ? '全年累计' : latest.q === 3 ? '前三季度累计' : latest.q === 2 ? '上半年累计' : '一季度累计';
    const detail = `${latest.label}：${fields.map(k => metricText(k, latest.data[k])).join('；')}。${cumulative}：${fields.map(k => `${names[k]}${finite(latest.data[k].cumulative) ? `同比 ${latest.data[k].cumulative >= 0 ? '+' : ''}${latest.data[k].cumulative.toFixed(2)}%` : '同比缺失'}`).join('；')}。按接口累计金额拆分，并与接口单季同比交叉核对；低基数及并表影响仍需结合公告。`;
    const token = JSON.stringify([VERSION, latest.d, latest.data, prior?.d, prior?.data]);
    const ready = fields.every(k => latest.data[k].ready) && (!fin.qs?.[0]?.d || latest.d === fin.qs[0].d);
    return { ready, quarters, latest, prior, twoLoss, trend, cumulative, detail, token, reasons: [...new Set(reasons)] };
  }
  function reviewValid(review, q) {
    return !!(q.ready && review?.token === q.token && review.note?.trim() && /^https:\/\//.test(review.source || ''));
  }
  return { VERSION, normalize, series, analyze, previous, metricText, reviewValid };
});

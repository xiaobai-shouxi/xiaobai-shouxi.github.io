/* Shared local planning engine. Quotes are evidence, fills are user records, neither is an order. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.EntryPlan = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const VERSION = 'budget-v1';
  const number = x => Number.isFinite(Number(x)) ? Number(x) : 0;
  const round = x => Math.round(x * 100) / 100;
  function basis(s) {
    return JSON.stringify([s.report || '', s.fy || '', number(s.dps), number(s.earnings), s.multiple || '', s.kind || 'normal']);
  }
  function mode(s) { return s.kind === 'distress' || s.confirm ? 'confirm' : 'price'; }
  function levels(s, strategy = 'value', step = .05) {
    const line = number(s.line), fair = number(s.fair), sm = number(s.sm);
    if (!(line > 0) || !(sm > 0 && sm < .5)) return [];
    if (mode(s) === 'confirm') return [
      { id: 'r1', price: line, weight: 1 / 6, condition: 'price', label: '试探 · 价格到线' },
      { id: 'r2', price: line * (1 + sm), weight: 2 / 6, condition: 'ma5', label: '加仓 · 收盘重新站回5日线' },
      { id: 'r3', price: line * (1 + sm), weight: 3 / 6, condition: 'ma10', label: '加仓 · 收盘重新站回10日线' },
    ];
    if (strategy === 'value' && !(fair > 0)) return [];
    const weights = strategy === 'value' ? [.15, .25, .30, .30] : [1 / 6, 1 / 6, 2 / 6, 2 / 6];
    return weights.map((weight, i) => ({ id: 'r' + (i + 1), price: strategy === 'value' ? Math.min(line, fair) - fair * step * i : line * (1 - .5 * sm * i), weight, condition: 'price', label: '第' + (i + 1) + '档' })).filter(r => r.price > 0);
  }
  function create(s, input, previous) {
    const budget = number(input.budget), prior = number(input.priorSpend ?? previous?.priorSpend);
    const step = number(input.step ?? .05), reserve = number(input.reserve ?? .005), lot = number(input.lot ?? 100);
    if (!(budget > 0) || prior < 0) throw Error('请填写大于0的单只总预算；已有投入不能为负');
    if (!(step > 0 && step <= .2) || !(reserve >= 0 && reserve <= .1) || !(lot >= 1 && Number.isInteger(lot))) throw Error('折扣、费用预留或交易单位不正确');
    const strategy = input.strategy === 'volatility' ? 'volatility' : 'value';
    const rows = levels(s, strategy, step);
    if (rows.length !== (mode(s) === 'confirm' ? 3 : 4)) throw Error('参考价格或波动数据不完整，暂不能生成完整计划');
    const factor = s.kind === 'distress' ? 1 / 3 : s.cyc ? .5 : 1;
    const id = previous?.id || input.id;
    if (!id || !input.account || !s.key) throw Error('请先选账户和股票');
    return { id, version: VERSION, revision: (previous?.revision || 0) + 1, account: input.account, key: s.key, name: s.name,
      created: previous?.created || input.now, updated: input.now, budget: round(budget), priorSpend: round(prior), factor,
      reserve, lot, strategy, step, mode: mode(s), fingerprint: basis(s), report: s.report, fy: s.fy,
      fair: s.fair, dps: s.dps, multiple: s.multiple, line: s.line,
      rows: rows.map(r => ({ ...r, price: Math.round(r.price * 1000) / 1000 })),
      fills: (previous?.fills || []).map(f => ({ ...f })),
      revisions: previous ? [...(previous.revisions || []), { revision: previous.revision, updated: previous.updated, budget: previous.budget, priorSpend: previous.priorSpend, fingerprint: previous.fingerprint, rows: previous.rows }].slice(-20) : [] };
  }
  function state(p, s) {
    if (!p) return { saved: false, ready: false, reasons: ['未设单只预算，当前只展示参考价'], rows: [], next: null, used: 0, remaining: 0 };
    const fills = p.fills || [], recorded = fills.reduce((a, f) => a + number(f.price) * number(f.quantity) + number(f.fee), 0);
    const used = round(p.priorSpend + recorded), cap = round(p.budget * p.factor), remaining = round(Math.max(0, cap - used));
    const reasons = [...(s.blockers || [])];
    if (p.fingerprint !== basis(s)) reasons.push('财报、分红或估值口径已变化，请复核并更新计划');
    if (p.mode !== mode(s)) reasons.push('执行条件已变化，请复核计划');
    if (s.heldCost != null && s.heldCost > used + .01) reasons.push('持仓成本高于计划已记录投入，请先核对成交或已有投入');
    if (!(s.price > 0)) reasons.push('现价缺失');
    if (!remaining) reasons.push(used > cap ? '已超出本计划可用额度，暂停新增投入' : '计划可用额度已用完');
    const usable = Math.max(0, cap - p.priorSpend), current = number(s.price);
    const rows = p.rows.map(r => {
      const own = fills.filter(f => f.stage === r.id), spent = own.reduce((a, f) => a + f.price * f.quantity + f.fee, 0);
      const target = round(usable * r.weight), left = Math.max(0, target - spent);
      const atPrice = r.condition === 'price' ? Math.min(current || r.price, r.price) : current || r.price;
      const unit = atPrice * (1 + p.reserve) * p.lot;
      // Recorded cash, never a historical low, advances a stage. A partial fill stays active if another lot fits.
      const complete = own.length > 0 && left + .001 < r.price * (1 + p.reserve) * p.lot;
      const quantity = unit > 0 ? Math.max(0, Math.floor((Math.min(left, remaining) + 1e-8) / unit) * p.lot) : 0;
      const reached = current > 0 && current <= r.price;
      return { ...r, target, spent: round(spent), left: round(left), complete, quantity, reached, own, estimated: round(quantity * atPrice * (1 + p.reserve)) };
    });
    const index = rows.findIndex(r => !r.complete), next = index < 0 ? null : rows[index];
    let condition = false, conditionText = '';
    if (next) {
      if (next.condition === 'price') { condition = next.reached; conditionText = condition ? '价格已到参考档，尚未代表成交' : '等待价格进入本档'; }
      else {
        const close = s.close, prior = fills.filter(f => p.rows.findIndex(r => r.id === f.stage) < index);
        const lastFill = prior.map(f => f.date).sort().at(-1);
        const crossed = next.condition === 'ma5' ? close?.cross5 : close?.cross10;
        condition = !!(close?.fresh && close.date && close.price <= next.price && crossed && lastFill && close.date > lastFill && current <= next.price);
        conditionText = condition ? '已完成收盘确认' : '等待前档真实成交后，后续交易日收盘重新站回均线';
      }
      if (!next.quantity) conditionText = '本档剩余额度不足一个交易单位，暂不生成买入数量';
    }
    return { saved: true, used, recorded: round(recorded), cap, remaining, rows, next, reasons: [...new Set(reasons)],
      ready: reasons.length === 0 && !!next && next.quantity > 0 && condition, conditionText, overspent: used > cap, dust: !!next && !next.quantity };
  }
  function fill(p, input) {
    const quantity = number(input.quantity), price = number(input.price), fee = number(input.fee);
    if (!(quantity > 0 && Number.isInteger(quantity)) || !(price > 0) || fee < 0) throw Error('请填写实际成交价、正整数股数和非负费用');
    if (!p.rows.some(r => r.id === input.stage)) throw Error('请指定成交所属档位');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date || '') || !Number.isFinite(Date.parse(input.date)) || new Date(input.date).toISOString().slice(0, 10) !== input.date || input.date > input.today) throw Error('成交日期不正确，不能使用未来日期');
    const ref = String(input.reference || '').trim();
    if ((p.fills || []).some(f => (ref && f.reference === ref) || (!ref && !f.reference && f.stage === input.stage && f.date === input.date && f.price === price && f.quantity === quantity && f.fee === fee))) throw Error('这笔成交已记录，请勿重复添加；不同订单可填写不同成交编号');
    // Truthful fills can exceed a plan. Preserve them; state() then blocks all further recommendations.
    return { ...p, fills: [...(p.fills || []), { id: input.id, stage: input.stage, date: input.date, price, quantity, fee, reference: ref, revision: p.revision }] };
  }
  function limits(lim, commitments, key, industry) {
    if (!(lim?.capital > 0)) return [];
    const total = commitments.reduce((a, r) => a + r.cost, 0);
    const own = commitments.filter(r => r.key === key).reduce((a, r) => a + r.cost, 0);
    const group = commitments.filter(r => r.industry === industry).reduce((a, r) => a + r.cost, 0), reasons = [];
    if (total > lim.capital + .01) reasons.push('现有投入与预留计划合计超过账户股票资金预算');
    if (lim.single > 0 && own > lim.capital * lim.single / 100 + .01) reasons.push('该股投入或计划额度超过账户单只投入上限');
    if (lim.industry > 0 && group > lim.capital * lim.industry / 100 + .01) reasons.push('该分类行业投入与预留计划超过行业投入上限');
    return reasons;
  }
  function boardLot(key) {
    const code = String(key || '').split(':')[1] || '';
    return key?.startsWith('A:') && /^(60[0135]|00[0123]|30[01])\d{3}$/.test(code) ? 100 : null;
  }
  return { VERSION, basis, mode, levels, create, state, fill, limits, boardLot };
});

/* Local shared plan UI. Saved plans are frozen; quotes refresh evidence only. */
let entryDraft = null;
const entryRefreshing = new Set();
const entryRefreshNotes = new Map();
function entryAccount() {
  if (S.acc !== 'all') return S.acc;
  if (S.accounts.some(a => a.id === S.entryAccount)) return S.entryAccount;
  return S.accounts.length === 1 ? S.accounts[0].id : '';
}
function entryId(k, account) { return account + '|' + k; }
function entryStored(k, account = entryAccount()) { return S.entryPlans?.[entryId(k, account)] || null; }
function entryHeldCost(k, account) {
  return S.holdings.filter(h => h.acc === account && hkey(h) === k).reduce((a, h) => a + (Number(h.shares) || 0) * (Number(h.cost) || 0), 0);
}
function entryContext(o, account = entryAccount()) {
  const e = o.evidence || {}, blockers = [];
  if (quarterBlocked(o)) blockers.push('经营待复核：' + o.quarter.reasons[0]);
  if (!o.cl?.c || o.cl.c === 'd') blockers.push('关键数据尚未核实');
  if (o.cl?.c === 'r') blockers.push('风险项未解除，暂停新增投入');
  if (o.cl?.c === 'k') blockers.push('困境观察仅展示计划，不自动提示新增投入');
  if (!(o.qual?.s >= 65)) blockers.push('财务评分未达现有门槛或缺失');
  if (o.qual?.low) blockers.push('财务评分缺项，先补齐数据');
  if (!e.report || daysBetween(e.report, TODAY) > 200) blockers.push('财报缺失或过期');
  if (!(o.q?.t > 0) || Date.now() - o.q.t > 7 * 864e5) blockers.push('行情时间缺失或过期');
  if (!o.pullback || o.pullback.stale) blockers.push('已完成日线缺失或过期');
  if (['load', 'low', 'short', 'high', 'hot'].includes(o.sig?.k)) blockers.push(({ load: '估值数据未齐', low: '股债利差不足', short: '历史样本不足', high: '综合位置偏高', hot: '短期涨幅超过现有门槛' })[o.sig.k]);
  const cs = o.pullback?.cs || [], n = cs.length - 1;
  const avg = (end, count) => cs.slice(end - count + 1, end + 1).reduce((a, v) => a + v, 0) / count;
  const cross = count => n >= count && cs[n] >= avg(n, count) && cs[n - 1] < avg(n - 1, count);
  return { key: o.k, name: o.name, price: o.q?.price, fair: o.F, line: o.cl?.c === 'k' ? o.gamb : o.b1, sm: o.sm,
    report: e.report, fy: o.fy, dps: o.dps, earnings: e.earnings, multiple: o.vName, kind: o.cl?.c === 'k' ? 'distress' : 'normal',
    cyc: o.t === 'cyc', confirm: !!o.conf, blockers, heldCost: account ? entryHeldCost(o.k, account) : null,
    close: { fresh: !!o.pullback && !o.pullback.stale, date: o.pullback?.date, price: cs[n], cross5: cross(5), cross10: cross(10) } };
}
function entryLimitReasons(o, account, candidate, override) {
  const lim = override || S.entryLimits?.[account];
  if (!(lim?.capital > 0)) return [];
  const by = new Map();
  for (const h of S.holdings.filter(h => h.acc === account)) {
    const k = hkey(h), cost = (Number(h.cost) || 0) * (Number(h.shares) || 0) * fx(MK[h.mk].cur);
    by.set(k, (by.get(k) || 0) + cost);
  }
  const plans = Object.values(S.entryPlans || {}).filter(p => p.account === account && p.key !== candidate?.key);
  if (candidate) plans.push(candidate);
  for (const p of plans) {
    const used = p.priorSpend + p.fills.reduce((a, f) => a + f.price * f.quantity + f.fee, 0);
    by.set(p.key, Math.max(by.get(p.key) || 0, p.budget * p.factor, used));
  }
  const commitments = [...by].map(([key, cost]) => ({ key, cost, industry: POOL_BY[key]?.sub || key.split(':')[0] }));
  return EntryPlan.limits(lim, commitments, o.k, o.sub);
}
function entryStatus(o, account = entryAccount()) {
  const stock = entryContext(o, account), p = entryStored(o.k, account);
  stock.blockers.push(...entryLimitReasons(o, account));
  if (p && !(p.lotConfirmed || EntryPlan.boardLot(o.k))) stock.blockers.push('该品种交易单位需核实后再计算数量');
  return { ...EntryPlan.state(p, stock), plan: p, account };
}
function entryAction(o, base, account = entryAccount()) {
  if (['r', 'd', 'k'].includes(o.cl?.c) || !o.cl?.c) return o.cl?.c === 'k' ? { a: 'distress', t: '风险未解除 · 先复核业务', d: '保留博弈线作观察，不自动建议新增投入。' } : base;
  const x = entryStatus(o, account);
  if (quarterBlocked(o)) return { a: 'wait', label: '经营待复核', t: o.quarter.reasons[0], d: '暂停新增投入提示。' + o.quarter.reasons.slice(1).join('；') };
  if (!x.saved) {
    const reasons = [...entryContext(o, account).blockers, ...entryLimitReasons(o, account)];
    if (reasons.length) return { a: 'wait', t: reasons[0], d: [...new Set(reasons)].slice(1).join('；') };
    if (['buy', 'probe'].includes(base.a) && o.b1 > 0 && o.q?.price > 0 && o.q.price <= o.b1) return {
      a: 'zone', t: '价格已到参考区 · 未设建仓计划',
      d: '先设单只总预算，再复核分档条件。参考区依据模型测算，不代表价格底部或成交。',
    };
    if (base.a === 'near' && !(o.q?.price > o.b1)) return { a: 'wait', t: base.t, d: base.d };
    return base;
  }
  if (x.reasons.length) return { a: 'wait', t: x.reasons[0], d: x.reasons.slice(1).join('；') };
  if (x.ready) return { a: x.plan.mode === 'confirm' ? 'probe' : 'buy', t: `计划条件满足 · 本档最多 ${x.next.quantity} 股`, d: `含费用预留约 ${money(x.next.estimated)}，剩余可用额度 ${money(x.remaining)}。仍需按实际成交登记，不是自动下单。` };
  return { a: 'wait', t: x.next ? x.conditionText : '本轮档位已完成 · 保留余款', d: `剩余可用额度 ${money(x.remaining)}，不会因继续下跌自动扩大预算。` };
}
function entryPanel(o, actions = true) {
  const x = entryStatus(o), p = x.plan, account = S.accounts.find(a => a.id === x.account), rows = p ? x.rows : EntryPlan.levels(entryContext(o));
  const confirm = EntryPlan.mode(entryContext(o)) === 'confirm';
  let cumulative = 0;
  return `<div class="ep-compact">
    <div class="ep-caption"><b>${p ? '已保存的建仓计划' : confirm ? '确认式分批 · 未保存试算' : '估值折扣分档 · 未保存试算'}</b><span>${esc(account?.name || '先选择账户')}</span></div>
    ${p ? `<div class="ep-totals"><span>总预算 <b>${money(p.budget, 0)}</b></span><span>已登记投入 <b>${money(x.used, 0)}</b></span><span>剩余可用 <b>${money(x.remaining, 0)}</b></span></div>` : '<p class="sm">未设预算，仅显示参考价。</p>'}
    <div class="ep-mini-rows">${rows.map(r => { cumulative += r.weight; return `<div><b>${esc(r.label)} ${planPx(r.price)}</b><span>${p && r.complete ? '已登记本档成交' : p && r.own?.length ? '部分成交' : p && r.reached ? '价格触及 · 未成交' : '参考条件'} · 累计 ${Math.round(cumulative * 100)}%</span></div>`; }).join('')}</div>
    ${p ? `<p class="sm">${esc(x.reasons[0] || x.conditionText || '保留未使用现金')}${p.factor < 1 ? ` 可用上限为总预算的 ${Math.round(p.factor * 100)}%。` : ''}</p>` : ''}
    ${actions ? `<div class="ep-actions"><button class="run sm ghost" type="button" data-entry-open="${o.k}">${p ? '查看计划 / 登记成交' : '设置预算与计划'} →</button></div>` : ''}
  </div>`;
}
function planPx(v) { return v > 0 ? '¥' + Number(v).toFixed(v < 10 ? 3 : 2) : '—'; }
async function entryEnsureStock(k, force = false) {
  if (!k || entryRefreshing.has(k) || typeof poolFin !== 'function') return;
  await pcReady;
  const now = Date.now(), stale = (x, days) => force || !x || now - x.t > days * 864e5;
  if (!stale(C.divs[k],3) && PC.f[k]?.v?.quarterVersion === QuarterFinance.VERSION && !stale(PC.f[k],7) && !stale(PC.k[k],3) && !stale(PC.day[k],1)) return;
  entryRefreshing.add(k); entryRefreshNotes.set(k,'正在优先补齐本股资料，不必等待全池加载完成');
  if (entryDraft?.k === k) entryModalOut();
  let misses = 0;
  const attempt = async fn => { try { await fn(); } catch { misses++; } };
  const [mk, code] = k.split(':');
  await attempt(async () => { if (!C.quotes[k] || force) await fetchQuotes([k]); });
  await attempt(async () => { if (stale(C.divs[k],3)) C.divs[k] = {t:Date.now(),list:await fetchDivs(mk,code)}; });
  await attempt(async () => { if (stale(PC.f[k],7) || PC.f[k]?.v?.quarterVersion !== QuarterFinance.VERSION) { const v=await poolFin(code); if(!v)throw Error(); PC.f[k]={t:Date.now(),v}; } });
  await attempt(async () => { if (stale(PC.k[k],3)) { const d=await poolKline(k,270); if(!d.length)throw Error(); PC.k[k]={t:Date.now(),d}; } });
  await attempt(async () => { if (stale(PC.day[k],1)) { const d=await klDay(k,180); if(d.length<10)throw Error(); PC.day[k]={t:Date.now(),v:3,d:d.slice(-60),swing:d.slice(-160)}; } });
  saveCache(); pcSave(); entryRefreshing.delete(k);
  entryRefreshNotes.set(k,misses ? '部分资料未取得，缺失时不生成可执行提示，可稍后重试' : '本股资料已补齐；账户与市场共同数据仍按原刷新流程更新');
  if (entryDraft?.k === k && !$('#plSimDlg input:focus, #plSimDlg .ep-fill[open]')) entryModalOut();
  if ($('#plBody')) renderPool();
}
function entryDraftRead() {
  if (!entryDraft) return;
  const get = id => document.getElementById(id)?.value;
  entryDraft.account = get('epAccount') ?? entryDraft.account;
  for (const [field, id] of [['budget','epBudget'],['priorSpend','epPrior'],['lot','epLot'],['capital','epCapital'],['single','epSingle'],['industry','epIndustry']]) if (get(id) != null) entryDraft[field] = Number(get(id));
  entryDraft.strategy = get('epStrategy') || entryDraft.strategy;
  entryDraft.step = Number(get('epStep')) / 100;
  entryDraft.reserve = Number(get('epReserve')) / 100;
}
function entryDraftStock() { return entryDraft?.k && POOL_BY[entryDraft.k] ? poolCalc(entryDraft.k) : null; }
function entryCandidate(o) {
  const previous = entryStored(o.k, entryDraft.account);
  return { ...EntryPlan.create(entryContext(o, entryDraft.account), { ...entryDraft, id: uid(), now: new Date().toISOString() }, previous), lotConfirmed: entryDraft.lotConfirmed || !!EntryPlan.boardLot(o.k) };
}
function entryModalFields() {
  const d = entryDraft, left = $('#epFields'), o = entryDraftStock(), old = o && entryStored(o.k, d.account);
  if (!left) return;
  left.innerHTML = `<div class="sec-h">${esc(o?.name || '选择股票')}</div>
    <label for="epSearch">股票</label><input id="epSearch" type="search" placeholder="搜索名称 / 代码" autocomplete="off"><div class="ep-hits" id="epHits"></div>
    ${o ? `<button class="link-btn" type="button" data-entry-refresh>优先更新本股资料</button>` : ''}
    <label for="epAccount">计划所属账户</label><select id="epAccount"><option value="">请选择账户</option>${S.accounts.map(a => `<option value="${esc(a.id)}"${a.id === d.account ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}</select>
    <label for="epBudget">单只总预算（元，包含已有投入）</label><input id="epBudget" type="number" min="0" step="100" value="${d.budget || ''}" placeholder="先确定最多投入多少">
    <label for="epPrior">计划开始前已有投入（元）</label><input id="epPrior" type="number" min="0" step="0.01" value="${d.priorSpend || 0}">
    <p class="sm">首次按该账户现有持仓成本预填，请核对；保存后不自动变动；登记有误可在更新版本时修正。本计划的成交登记独立保存，不自动写入或同步持仓。</p>
    <label for="epStrategy">分档依据</label>${o && EntryPlan.mode(entryContext(o)) === 'confirm' ? `<select id="epStrategy" disabled><option value="${d.strategy}">确认式计划 · 试探1份，再确认加2/3份</option></select><p class="sm">当前确认条件优先，不用纯价格阶梯替代；确认加仓的报价只是价格上限。</p>` : `<select id="epStrategy"><option value="value"${d.strategy === 'value' ? ' selected' : ''}>估值折扣试算 · 累计15/40/70/100%</option><option value="volatility"${d.strategy === 'volatility' ? ' selected' : ''}>原波动分档对照 · 1/1/2/2份</option></select>`}
    <details class="ep-limits"><summary>分档与交易设置</summary><label for="epStep">每档追加参考估值折扣（百分点）</label><input id="epStep" type="number" min="1" max="20" step="1" value="${d.step * 100}">
    <p class="sm">${o?.conf || o?.cl.c === 'k' ? '当前需要收盘确认：统一使用试探1份、后续站回均线加2/3份，不用纯价格梯级替代。' : '估值折扣是试算假设，不是最优参数；历史估值不等于可实现的内在价值。'}</p>
    <div class="row"><div><label for="epReserve">费用预留（%）</label><input id="epReserve" type="number" min="0" max="10" step="0.1" value="${d.reserve * 100}"></div><div><label for="epLot">交易单位（股）</label><input id="epLot" type="number" min="1" step="1" value="${d.lot}"></div></div>
    <p class="sm">${o && !EntryPlan.boardLot(o.k) ? '该品种未自动核实交易单位，请按券商规则填写后保存。' : '按交易单位向下取整，未能投入的零头保留为现金。费用预留不是实际费率。'}</p>
    </details><details class="ep-limits"><summary>账户资金约束（可选）</summary><label for="epCapital">本账户股票资金预算（元）</label><input id="epCapital" type="number" min="0" step="1000" value="${d.capital || ''}"><div class="row"><div><label for="epSingle">单只投入上限（%）</label><input id="epSingle" type="number" min="0" max="100" value="${d.single || ''}"></div><div><label for="epIndustry">同分类行业投入上限（%）</label><input id="epIndustry" type="number" min="0" max="100" value="${d.industry || ''}"></div></div><p class="sm">未填写时只限制单只预算。限额按投入成本和预留资金核对，不是实时市值比例；行业按现有细分类合计，不能代替共同风险研究。</p></details>
    <button class="run ep-save" type="button" data-entry-save>${old ? '复核并更新计划版本' : '保存建仓计划'}</button><p class="sm">行情刷新不改已保存档位；新财报或分红口径变化会暂停提示，等待复核。</p>`;
}
function entryLoadDraft(k, account) {
  const p = entryStored(k, account), lim = S.entryLimits?.[account] || {};
  entryDraft = { k, account, budget: p?.budget || 0, priorSpend: p?.priorSpend ?? entryHeldCost(k, account), strategy: p?.strategy || 'value', step: p?.step ?? .05, reserve: p?.reserve ?? .005,
    lot: p?.lot || EntryPlan.boardLot(k) || 100, lotConfirmed: p?.lotConfirmed || false, capital: lim.capital || 0, single: lim.single || 0, industry: lim.industry || 0 };
}
function entryModalOut() {
  const box = $('#epOutput'), o = entryDraftStock();
  if (!box) return;
  if (!o) { box.innerHTML = '<div class="empty"><b>先选一只股票</b>输入名称或代码，查看参考分档与预算试算。</div>'; return; }
  const p = entryStored(o.k, entryDraft.account), stock = entryContext(o, entryDraft.account);
  let candidate = null, error = '';
  try { candidate = entryCandidate(o); } catch (e) { error = e.message; }
  stock.blockers.push(...entryLimitReasons(o, entryDraft.account, candidate, {capital:entryDraft.capital,single:entryDraft.single,industry:entryDraft.industry}));
  if (candidate && !(candidate.lotConfirmed || EntryPlan.boardLot(o.k))) stock.blockers.push('交易单位尚未核实');
  const x = EntryPlan.state(candidate, stock), saved = entryStatus(o, entryDraft.account);
  const note = p ? `已保存版本 ${p.revision} · ${p.updated.slice(0,10)}` : '尚未保存 · 以下为试算';
  let cumulative = 0;
  box.innerHTML = `<div class="ep-topline"><span class="ep-label">${p ? '本地计划' : '预算试算'}</span><span>${esc(note)}</span></div>
    ${entryRefreshNotes.has(o.k) ? `<p class="sm">${esc(entryRefreshNotes.get(o.k))}</p>` : ''}
    <h3 class="ep-title">${esc(o.name)} <small>${o.code}</small></h3><p class="sm">现价 ${planPx(o.q?.price)} · 财报 ${esc(stock.report || '待补')} · ${esc(o.vName || '估值')}采用已公布年报口径 · 分红 ${esc(o.fy || '滚动')}口径</p>
    <div class="ep-metrics"><div><span>单只总预算</span><b>${money(entryDraft.budget,0)}</b></div><div><span>已登记投入</span><b>${money(x.used,0)}</b></div><div><span>剩余可用</span><b>${money(x.remaining,0)}</b></div></div>
    <p class="ep-status${x.reasons.length || error ? ' is-wait' : ''}">${esc(error || x.reasons[0] || (x.ready ? `条件满足，本档最多 ${x.next.quantity} 股（尚未下单）` : x.conditionText || '本轮计划已完成'))}</p>
    ${candidate?.factor < 1 ? `<p class="sm">该类型可用额度为总预算的 ${Math.round(candidate.factor*100)}%，即 ${money(x.cap,0)}；其余不自动投入。</p>` : ''}
    <div class="ep-stages">${x.rows.map(r => { cumulative += r.weight; return `<article class="ep-stage${r.complete ? ' is-done' : ''}"><div><span>${esc(r.label)}</span><b>${planPx(r.price)}</b><small>${r.condition === 'price' ? '参考限价' : '确认加仓的价格上限'}</small></div><div><span>累计 ${Math.round(cumulative*100)}%</span><b>${money(r.target,0)}</b><small>本档额度</small></div><p>${r.complete ? '本档已登记，余款不足一手' : r.own.length ? '部分成交' : r.reached ? '价格触及，未登记成交' : '等待计划条件'} · 已登记 ${money(r.spent,0)}</p></article>`; }).join('')}</div>
    <p class="sm">试算与已保存计划分开：上方修改需保存后才影响股票池和持仓提醒。只有登记真实成交才扣减额度；出售不会自动恢复本轮买入预算。以上金额含费用预算，不保证收益。</p>
    <div class="ep-source"><b>价格依据</b><p>参考估值 ${planPx(o.F)}，首档 ${planPx(stock.line)}。${EntryPlan.mode(stock) === 'confirm' ? '当前采用真实成交后收盘确认，加仓价不高于参考线上方一个月度波动' : entryDraft.strategy === 'value' ? `其后每档追加参考估值的 ${(entryDraft.step*100).toFixed(0)} 个百分点折扣` : '原分档每次增加半个月度波动折扣'}。假设盈利或分红变化时，需要重新复核；不把历史低分位当作底部。</p><p>财务分只覆盖财报指标；经营竞争、管理层与产品依赖需要独立资料，系统不据此声称已完成研究。</p></div>
    ${p ? `<details class="ep-fill"><summary>登记已发生的真实买入</summary><p class="sm">只记本计划进度，不自动更改持仓，不是下单。超预算成交如实记录，并停止后续新增提示。</p><div class="row"><div><label for="epFillStage">所属档位</label><select id="epFillStage">${p.rows.map(r=>`<option value="${r.id}"${saved.next?.id===r.id?' selected':''}>${esc(r.label)}</option>`).join('')}</select></div><div><label for="epFillDate">实际日期</label><input id="epFillDate" type="date" max="${TODAY}" value="${TODAY}"></div></div><div class="row"><div><label for="epFillPrice">实际成交价</label><input id="epFillPrice" type="number" min="0" step="0.001"></div><div><label for="epFillQty">实际股数</label><input id="epFillQty" type="number" min="1" step="1"></div></div><div class="row"><div><label for="epFillFee">实际费用（元）</label><input id="epFillFee" type="number" min="0" step="0.01" value="0"></div><div><label for="epFillRef">成交编号（可选）</label><input id="epFillRef" placeholder="用于避免重复登记"></div></div><button class="run sm ghost" type="button" data-entry-fill>登记真实成交</button></details>
    <div class="ep-ledger"><b>已登记成交 · ${p.fills.length}笔</b>${p.fills.map(f => `<div><span>${esc(f.date)} · ${esc(f.stage)} · ${f.quantity}股 × ${planPx(f.price)} · 费用${money(f.fee)}</span><button class="link-btn" data-entry-undo="${esc(f.id)}" type="button">撤销登记</button></div>`).join('') || '<p class="sm">尚无真实成交登记，历史价格触及不会计入。</p>'}</div>` : ''}
    <p class="sm">${entryDraft.capital > 0 ? '保存时按账户与同分类行业的持仓成本、计划预留额度核对约束。' : '尚未配置账户资金上限；目前只能检查该股计划额度。'}</p>`;
}
function planOpen(k, account) {
  const d = $('#plSimDlg'); if (!d) return;
  k = k || poolCfg().open || entryDraft?.k || '';
  account = account || entryAccount();
  entryLoadDraft(k, account);
  d.innerHTML = '<div class="dlg-head"><b>建仓计划 · 本地试用</b><button type="button" class="dlg-x" data-entry-close aria-label="关闭">×</button></div><p class="dlg-msg">先定预算，再看价格。计划、参考条件和真实成交各自记录。</p><div class="ep-layout"><div class="box ep-fields" id="epFields"></div><div id="epOutput"></div></div>';
  entryModalFields(); entryModalOut(); planBind(); if (!d.open) d.showModal();
  void entryEnsureStock(k);
}
function planTick() {
  if ($('#plSimDlg')?.open && !$('#plSimDlg input:focus, #plSimDlg select:focus, #plSimDlg .ep-fill[open]')) entryModalOut();
}
function planBind() {
  const d = $('#plSimDlg'); if (!d || d.dataset.entryBound) return;
  d.dataset.entryBound = '1';
  d.addEventListener('input', e => {
    if (e.target.id === 'epSearch') {
      const q = e.target.value.trim().toLowerCase(), names = Object.fromEntries((POOL_SCAN?.list || []).map(x => ['A:'+x.c,x.n]));
      const hits = q ? poolKeys().map(k => ({ k, name: C.quotes[k]?.name || names[k] || '', code: k.split(':')[1], sub: POOL_BY[k]?.sub || '' })).filter(o => poolHit(o,q)).slice(0,8) : [];
      $('#epHits').innerHTML = hits.map(o => `<button type="button" data-entry-pick="${o.k}">${esc(o.name)} <small>${o.code}</small></button>`).join(''); return;
    }
    if (e.target.closest('#epFields') && e.target.id !== 'epAccount') { entryDraftRead(); if (e.target.id === 'epLot') entryDraft.lotConfirmed = true; entryModalOut(); }
  });
  d.addEventListener('change', e => {
    if (e.target.id === 'epAccount') { const k=entryDraft.k; entryLoadDraft(k,e.target.value); entryModalFields(); entryModalOut(); }
  });
  d.addEventListener('click', e => {
    const hit = sel => e.target.closest(sel);
    if (hit('[data-entry-close]')) { d.close(); return; }
    const pick = hit('[data-entry-pick]'); if (pick) { entryLoadDraft(pick.dataset.entryPick, entryDraft.account); entryModalFields(); entryModalOut(); void entryEnsureStock(entryDraft.k); return; }
    if (hit('[data-entry-refresh]')) { void entryEnsureStock(entryDraft.k, true); return; }
    if (hit('[data-entry-save]')) {
      try {
        entryDraftRead(); const o = entryDraftStock(); if (!o) throw Error('请先选择股票');
        if (!S.accounts.some(a=>a.id===entryDraft.account)) throw Error('请先选择计划所属账户');
        for (const v of [entryDraft.single,entryDraft.industry]) if (!(v>=0&&v<=100)) throw Error('账户上限比例应在0至100之间');
        if (!(entryDraft.capital>=0)) throw Error('账户资金预算不能为负');
        const candidate=entryCandidate(o), limits={capital:entryDraft.capital,single:entryDraft.single,industry:entryDraft.industry};
        const reasons=entryLimitReasons(o,entryDraft.account,candidate,limits);
        if(reasons.length)throw Error(reasons.join('；'));
        S.entryLimits ||= {}; S.entryLimits[entryDraft.account]=limits;
        S.entryPlans ||= {}; S.entryPlans[entryId(o.k,entryDraft.account)]=candidate; S.entryAccount=entryDraft.account; save();
        entryLoadDraft(o.k,entryDraft.account); entryModalFields(); renderAll(); if($('#plBody'))renderPool(); entryModalOut(); toast('计划已保存在本机，未下单');
      } catch(err){toast(err.message,false);} return;
    }
    if(hit('[data-entry-fill]')) {
      try {
        const p=entryStored(entryDraft.k,entryDraft.account); if(!p)throw Error('请先保存计划');
        const get=id=>$('#'+id).value;
        const updated=EntryPlan.fill(p,{id:uid(),stage:get('epFillStage'),date:get('epFillDate'),price:+get('epFillPrice'),quantity:+get('epFillQty'),fee:+get('epFillFee'),reference:get('epFillRef'),today:TODAY});
        S.entryPlans[entryId(p.key,p.account)]=updated; save(); renderAll();if($('#plBody'))renderPool();entryModalOut();toast('已登记成交；持仓仍需按真实交易核对');
      }catch(err){toast(err.message,false);}return;
    }
    const undo=hit('[data-entry-undo]');
    if(undo && window.confirm('撤销这笔计划登记会恢复对应预算，但不会撤销券商成交或更改持仓。仅在登记有误时继续。')) {
      const p=entryStored(entryDraft.k,entryDraft.account);p.fills=p.fills.filter(f=>f.id!==undo.dataset.entryUndo);save();renderAll();if($('#plBody'))renderPool();entryModalOut();
    }
  });
}

// Acknowledgement is scoped to an exact report-data snapshot, never to a price or plan edit.
function quarterBlocked(o) {
  const q = o.quarter;
  return !!(q?.reasons.length && (!q.ready || !QuarterFinance.reviewValid(S.quarterReviews?.[o.k], q)));
}
function quarterReviewHtml(o) {
  const q = o.quarter;
  if (!q?.latest) return '<div class="pl-kv"><span>单季口径</span><span class="sm">单季资料待补齐，暂不生成新增投入提示。</span></div>';
  const review = S.quarterReviews?.[o.k], valid = QuarterFinance.reviewValid(review, q);
  return `<div class="pl-kv"><span>经营复核</span><span class="sm">${esc(q.reasons.length ? q.reasons.join('；') : '未触发当前单季异常规则，不代表经营风险已查清')}${q.reasons.length && q.ready ? valid ? `<br>已记录本期复核：${esc(review.note)} <a href="${esc(review.source)}" target="_blank" rel="noopener noreferrer">查看依据 ↗</a> · ${esc(review.date)} <button class="link-btn" type="button" data-quarter-review="${o.k}">重新复核</button>` : `<br><button class="link-btn" type="button" data-quarter-review="${o.k}">记录本期经营复核 →</button>` : ''}</span></div>`;
}
async function quarterReviewOpen(k) {
  const o = poolCalc(k), q = o.quarter;
  if (!q?.ready) return toast('先补齐并核对单季数据，不能用手工确认代替缺失数据');
  const token = q.token;
  const source = await xbAsk({title:'本期经营复核 · 公告依据',msg:q.reasons.join('；') + '。请先阅读原始公告，粘贴本报告期的 HTTPS 公告链接。此记录不改变亏损等独立风险限制。',input:'',placeholder:'https://…',ok:'下一步'});
  if (source == null) return;
  let u; try { u = new URL(source.trim()); } catch { return toast('请输入有效的 HTTPS 公告链接'); }
  if (u.protocol !== 'https:' || u.username || u.password) return toast('请输入有效的 HTTPS 公告链接');
  const note = await xbAsk({title:'本期经营复核 · 结论',msg:'说明单季变化的原因，以及为何仍保留原投资依据。记录后仅解除本期经营观察暂停，预算、财报更新和独立风险仍需通过。不是系统认定可以买。',input:'',placeholder:'填写核实的原因与保留原投资依据的理由',ok:'保存复核记录'});
  if (note == null) return;
  if (note.trim().length < 10) return toast('请填写至少10个字的复核依据');
  const current = poolCalc(k).quarter;
  if (current?.token !== token) return toast('财报数据已变化，请重新复核');
  S.quarterReviews ||= {}; S.quarterReviews[k] = {token,source:u.href,note:note.trim(),date:TODAY};
  save(); renderPool(); renderAll();
}

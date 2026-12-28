import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const Q=createRequire(import.meta.url)('./assets/quarter-finance.js');
const at='2026-12-28';
const load=sec=>({quarterVersion:Q.VERSION,reports:Q.normalize(JSON.parse(readFileSync(new URL(`./test-fixtures/${sec}-quarters.json`,import.meta.url),'utf8'))),qs:[{d:'2026-09-30'}]});
const simple=(rows)=>({quarterVersion:Q.VERSION,reports:rows.map(([d,value])=>({d,n:d,currency:'CNY',rev:value,np:value,kf:value})),qs:[]});
test('吉比特实际累计拆分与公告单季值、接口单季同比一致',()=>{
 const q=Q.analyze(load('603444.SH'),at);assert.equal(q.ready,true);
 assert.ok(Math.abs(q.latest.data.kf.current-479173178.40)<.001);
 assert.equal(q.latest.data.rev.yoy.toFixed(2),'-10.07');assert.equal(q.latest.data.kf.yoy.toFixed(2),'-14.98');
 assert.ok(q.reasons.some(x=>x.includes('累计增长但最新单季转降')));assert.equal(q.trend,'slower');
});
test('圣农归母单季恢复增长，不用累计下降代替单季方向',()=>{
 const q=Q.analyze(load('002299.SZ'),at);assert.equal(q.ready,true);
 assert.equal(q.latest.data.np.yoy.toFixed(2),'22.79');assert.equal(q.latest.data.kf.yoy.toFixed(2),'30.04');
 assert.equal(q.latest.data.np.cumulative.toFixed(2),'-30.29');assert.deepEqual(q.reasons,[]);
});
test('Q1直接取累计；Q4用年报减前三季度，不减相邻的不同年份',()=>{
 const f=simple([['2025-12-31',150],['2025-09-30',100],['2024-12-31',120],['2024-09-30',80],['2025-03-31',30],['2024-03-31',20]]);
 const a=Q.series(f,at);assert.equal(a.find(x=>x.d==='2025-12-31').data.kf.current,50);
 assert.equal(a.find(x=>x.d==='2025-12-31').data.kf.yoy,25);
 assert.equal(a.find(x=>x.d==='2025-03-31').data.kf.yoy,50);
});
test('累计两期都亏损但最新单季盈利，不冒充连续两季亏损',()=>{
 const q=Q.analyze(simple([['2026-09-30',-5],['2026-06-30',-10],['2026-03-31',-3],['2025-09-30',10],['2025-06-30',8],['2025-03-31',3]]),at);
 assert.equal(q.latest.data.kf.current,5);assert.equal(q.twoLoss,false);
});
test('连续独立两季亏损按金额和连续日期识别',()=>{
 const q=Q.analyze(simple([['2026-09-30',-15],['2026-06-30',-10],['2026-03-31',-3],['2025-09-30',10],['2025-06-30',8],['2025-03-31',3]]),at);
 assert.equal(q.twoLoss,true);
});
test('缺半年报或相邻季度时不补0、不把累计增速当作单季',()=>{
 const f=load('603444.SH');f.reports=f.reports.filter(x=>x.d!=='2026-06-30');
 const q=Q.analyze(f,at);assert.equal(q.ready,false);assert.equal(q.latest.data.kf.current,null);assert.equal(q.twoLoss,false);
 assert.ok(q.reasons.length);
});
test('负基数和零基数不包装成普通百分比增长',()=>{
 const q=Q.analyze(simple([['2026-03-31',5],['2025-03-31',-2]]),at);
 assert.equal(q.latest.data.kf.yoy,null);assert.match(Q.metricText('kf',q.latest.data.kf),/扭亏为盈/);
 const z=Q.analyze(simple([['2026-03-31',-2],['2025-03-31',0]]),at);
 assert.match(Q.metricText('kf',z.latest.data.kf),/转亏/);
});
test('接口单季同比与累计金额不一致时阻止确认，也不误判两季亏损',()=>{
 const f=load('603444.SH');f.reports[0].single.kf=50;
 const q=Q.analyze(f,at);assert.equal(q.ready,false);assert.equal(q.latest.data.kf.yoy,null);
 assert.equal(Q.reviewValid({token:q.token,note:'已读报告',source:'https://example.com'},q),false);
});
test('币种变化、历史比较数变化、未来公告和旧缓存均不能静默放行',()=>{
 const f=load('603444.SH');f.reports.find(x=>x.d==='2025-09-30').currency='USD';assert.equal(Q.analyze(f,at).ready,false);
 const g=load('603444.SH');g.reports.find(x=>x.d==='2025-09-30').kf*=2;assert.equal(Q.analyze(g,at).ready,false);
 const h=load('603444.SH');h.reports[0].n='2027-01-01';assert.equal(Q.analyze(h,at).ready,false);assert.ok(Q.analyze(h,at).reasons.some(x=>x.includes('公告日期')));
 const old=load('603444.SH');delete old.quarterVersion;assert.equal(Q.analyze(old,at).ready,false);
});
test('乱序与重复日期不产生伪季度；新报告或金额变化使复核失效，行情不影响复核',()=>{
 const f=load('603444.SH'),q=Q.analyze(f,at),r={token:q.token,note:'已核对公告中的经营变化',source:'https://example.com/report'};
 assert.equal(Q.reviewValid(r,q),true);f.reports.reverse();f.reports.push({...f.reports[0]});assert.equal(Q.analyze(f,at).token,q.token);
 const g=load('603444.SH');g.reports[0].kf-=1;assert.equal(Q.reviewValid(r,Q.analyze(g,at)),false);
});

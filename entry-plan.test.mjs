import { createRequire } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url), E=require('./assets/entry-plan.js');
const stock=extra=>({ key:'A:603444',name:'测试股票',price:10,fair:12,line:10,sm:.08,report:'2026-09-30',fy:'2025',dps:.5,earnings:1,multiple:'市盈率',kind:'normal',confirm:false,blockers:[],...extra });
const input=extra=>({id:'p1',account:'main',budget:100000,priorSpend:0,reserve:0,lot:100,step:.05,now:'2026-12-28T00:00:00Z',...extra});
const make=(s=stock(),i=input())=>E.create(s,i);
const fill=(p,extra)=>E.fill(p,{id:'f1',stage:'r1',date:'2026-12-25',today:'2026-12-28',price:10,quantity:1500,fee:0,...extra});

test('预算驱动四档资金，估值折扣价格独立于历史波动',()=>{
 const p=make(),x=E.state(p,stock());assert.deepEqual(p.rows.map(r=>r.price),[10,9.4,8.8,8.2]);assert.deepEqual(x.rows.map(r=>r.target),[15000,25000,30000,30000]);assert.equal(x.next.quantity,1500);assert.equal(x.ready,true);
 assert.deepEqual(E.levels(stock({sm:.2})).map(r=>r.price),E.levels(stock()).map(r=>r.price));
});
test('原波动方案仍可对照，不能误称为资金等同的股数分配',()=>{
 const p=make(stock(),input({strategy:'volatility'}));assert.deepEqual(p.rows.map(r=>r.weight),[1/6,1/6,2/6,2/6]);assert.ok(p.rows[3].price>make().rows[3].price);
});
test('没有预算或缺估值不能凭默认6000股给出计划',()=>{
 assert.throws(()=>make(stock(),input({budget:0})),/预算/);assert.throws(()=>make(stock({fair:0})),/数据/);assert.equal(E.state(null,stock()).ready,false);
});
test('已有投入计入总预算，不把全部预算再分一次',()=>{
 const p=make(stock(),input({priorSpend:20000})),x=E.state(p,stock());assert.equal(x.used,20000);assert.equal(x.remaining,80000);assert.equal(x.rows.reduce((a,r)=>a+r.target,0),80000);
});
test('行情触及不会伪造成交，刷新不扣减预算',()=>{
 const p=make(),x=E.state(p,stock({price:7}));assert.equal(x.rows[0].reached,true);assert.equal(x.rows[0].complete,false);assert.equal(x.used,0);assert.deepEqual(p.fills,[]);assert.equal(E.state(p,stock({price:7})).remaining,100000);
});
test('只有成交与费用消耗预算，已经完成的档位不因继续下跌重新打开',()=>{
 const p=fill(make(),{price:9.99,fee:5}),x=E.state(p,stock({price:7}));assert.equal(x.used,14990);assert.equal(x.rows[0].complete,true);assert.equal(x.next.id,'r2');
});
test('部分成交只推荐该档剩余额度，按交易单位取整',()=>{
 const p=fill(make(),{quantity:100,fee:5}),x=E.state(p,stock());assert.equal(x.rows[0].complete,false);assert.equal(x.next.quantity,1300);assert.ok(x.next.estimated<=x.rows[0].left);
});
test('真实超预算成交仍如实记账，但不再生成买入建议',()=>{
 const p=fill(make(stock(),input({budget:1000})),{quantity:300}),x=E.state(p,stock());assert.equal(x.used,3000);assert.equal(x.remaining,0);assert.equal(x.overspent,true);assert.equal(x.ready,false);assert.match(x.reasons.join(),/超出/);
});
test('同一成交编号或同一笔无编号成交不能重复登记',()=>{
 const p=fill(make(),{});assert.throws(()=>fill(p,{}),/重复/);
 const q=fill(make(),{reference:'broker-1'});assert.throws(()=>fill(q,{reference:'broker-1',quantity:1}),/重复/);
});
test('非法日期、未来日期及负数费用不接受',()=>{
 for(const extra of [{date:'2026-02-30'},{date:'2026-12-29'},{fee:-1},{quantity:0}])assert.throws(()=>fill(make(),extra));
});
test('新财报或分红变化暂停，价格变化不静默改写计划',()=>{
 const p=make(),before=JSON.stringify(p);assert.equal(E.state(p,stock({report:'2026-12-31'})).ready,false);assert.equal(E.state(p,stock({dps:.3})).ready,false);assert.equal(E.state(p,stock({price:9})).ready,true);assert.equal(JSON.stringify(p),before);
});
test('确认式计划不能用历史站线代替前档成交，不能同日连跳两档',()=>{
 const s=stock({confirm:true,close:{fresh:true,date:'2026-12-28',price:10,cross5:true,cross10:true}}),p=make(s,input({budget:60000}));
 assert.equal(p.mode,'confirm');assert.equal(p.rows.length,3);
 const q=fill(p,{quantity:1000,date:'2026-12-28'});assert.equal(E.state(q,s).ready,false);
 const r=fill(p,{quantity:1000,date:'2026-12-25'});assert.equal(E.state(r,s).ready,true);assert.equal(E.state(r,s).next.id,'r2');assert.equal(E.state(r,{...s,close:{...s.close,cross5:false}}).ready,false);
});
test('数据、风险、持仓不一致优先阻止新增投入',()=>{
 for(const s of [stock({blockers:['行情过期']}),stock({blockers:['风险未解除']}),stock({heldCost:1000})])assert.equal(E.state(make(),s).ready,false);
});
test('确认条件变化时不能静默替换原来的价格计划',()=>assert.equal(E.state(make(),stock({confirm:true})).ready,false));
test('修订计划保留真实成交及旧版本，旧交易不自动释放预算',()=>{
 const p=fill(make(),{}),q=E.create(stock(),input({budget:110000}),p);assert.equal(q.revision,2);assert.equal(q.fills.length,1);assert.equal(q.revisions.length,1);assert.equal(E.state(q,stock()).used,15000);
});
test('周期和困境类型的可用额度上限在所有档位计算中生效',()=>{
 assert.equal(E.state(make(stock({cyc:true})),stock({cyc:true})).cap,50000);
 const s=stock({kind:'distress'});assert.equal(E.state(make(s),s).cap,33333.33);
});
test('小预算不凑出超过预算的一手，其他品种不擅自假定交易单位',()=>{
 const p=make(stock(),input({budget:100}));assert.equal(E.state(p,stock()).next.quantity,0);assert.equal(E.state(p,stock()).ready,false);assert.equal(E.boardLot('A:603444'),100);assert.equal(E.boardLot('A:688001'),null);assert.equal(E.boardLot('HK:00700'),null);
});

test('账户总投入、单只和行业约束分别生效，缺预算时不冒充已完成检查',()=>{
 const rows=[{key:'a',industry:'电力',cost:30000},{key:'b',industry:'电力',cost:25000},{key:'c',industry:'其他',cost:5000}];
 assert.equal(E.limits({capital:100000,single:20,industry:40},rows,'a','电力').length,2);
 assert.match(E.limits({capital:50000},rows,'a','电力').join(),/账户股票资金预算/);
 assert.deepEqual(E.limits({},rows,'a','电力'),[]);
});
test('修正已有投入快照必须显式更新版本，不能丢失真实成交',()=>{
 const p=fill(make(),{}),q=E.create(stock(),input({priorSpend:1000}),p);assert.equal(q.priorSpend,1000);assert.equal(q.revisions[0].priorSpend,0);assert.equal(q.fills.length,1);
});

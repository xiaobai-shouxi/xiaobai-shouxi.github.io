import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const QuarterFinance=createRequire(import.meta.url)('./assets/quarter-finance.js');
const E=createRequire(import.meta.url)('./assets/entry-plan.js');
const today=new Date().toISOString().slice(0,10);
function fixture(){
 const env={QuarterFinance,EntryPlan:E,S:{acc:'main',accounts:[{id:'main',name:'主账户'},{id:'other',name:'另一账户'}],holdings:[],entryPlans:{}},POOL_BY:{'A:603444':{sub:'传媒'}},MK:{A:{cur:'CNY'}},fx:()=>1,hkey:h=>h.mk+':'+h.code,TODAY:today,daysBetween:(a,b)=>(Date.parse(b)-Date.parse(a))/864e5,Date,money:n=>'¥'+n};
 vm.createContext(env);vm.runInContext(readFileSync(new URL('./assets/entry-ui.js',import.meta.url),'utf8'),env);
 const o={k:'A:603444',name:'测试',sub:'传媒',t:'oth',q:{price:10,t:Date.now()},F:12,b1:10,sm:.08,evidence:{report:today,earnings:1},fy:'2025',dps:.5,vName:'市盈率',qual:{s:90},cl:{c:'g'},sig:{k:'buy1'},pullback:{stale:false,date:today,cs:Array(20).fill(10)}};
 const create=account=>E.create(env.entryContext(o,account),{id:'p-'+account,account,budget:100000,priorSpend:0,lot:100,reserve:0,step:.05,now:today});
 return {env,o,create};
}
test('最终结论无预算时不能继续显示可以买，有计划时用同一引擎的数量',()=>{
 const {env,o,create}=fixture();assert.equal(env.entryAction(o,{a:'buy'}).a,'zone');env.S.entryPlans['main|A:603444']=create('main');const x=env.entryStatus(o,'main');assert.equal(env.entryAction(o,{a:'buy'}).t,`计划条件满足 · 本档最多 ${x.next.quantity} 股`);
});
test('预算与计划以账户隔离，不能从主账户借用到另一账户',()=>{
 const {env,o,create}=fixture();env.S.entryPlans['main|A:603444']=create('main');assert.equal(env.entryStatus(o,'other').saved,false);env.S.acc='all';assert.equal(env.entryAccount(),'');
});
test('风险或过期财报在最终决策入口优先',()=>{
 const {env,o,create}=fixture();env.S.entryPlans['main|A:603444']=create('main');o.evidence.report='2000-01-01';assert.equal(env.entryAction(o,{a:'buy'}).a,'wait');o.cl={c:'k'};assert.equal(env.entryAction(o,{a:'buy'}).a,'distress');
});
test('真实持仓成本高于登记投入时暂停，不再机械按现有持股三分之一加仓',()=>{
 const {env,o,create}=fixture();env.S.entryPlans['main|A:603444']=create('main');env.S.holdings=[{acc:'main',mk:'A',code:'603444',shares:100,cost:10}];const x=env.entryStatus(o,'main');assert.equal(x.ready,false);assert.match(x.reasons.join(),/持仓成本/);
});
test('账户预留额度超限时，不同入口共用暂停原因',()=>{
 const {env,o,create}=fixture();env.S.entryPlans['main|A:603444']=create('main');env.S.entryLimits={main:{capital:50000}};assert.equal(env.entryStatus(o,'main').ready,false);assert.match(env.entryAction(o,{a:'buy'}).t,/账户股票资金预算/);
});

test('已到参考区与接近参考线分开，触线等于到达而非接近',()=>{
 const {env,o}=fixture();
 o.q.price=9.8;assert.equal(env.entryAction(o,{a:'buy'}).a,'zone');
 o.q.price=10;assert.equal(env.entryAction(o,{a:'probe'}).a,'zone');
 o.q.price=10.2;assert.equal(env.entryAction(o,{a:'near',t:'差2%'}).a,'near');
 assert.notEqual(env.entryAction(o,{a:'buy'}).a,'zone');
 o.q.price=9.8;assert.equal(env.entryAction(o,{a:'near',t:'等止跌'}).a,'wait');
});
test('未设预算也必须先核对数据和风险，不能直接宣称已到参考区',()=>{
 for(const change of [o=>o.evidence.report='2000-01-01',o=>o.qual.low=true,o=>o.pullback.stale=true,o=>o.sig.k='hot',o=>o.qual.s=60]){
  const {env,o}=fixture();change(o);const a=env.entryAction(o,{a:'buy'});assert.equal(a.a,'wait');assert.ok(a.t);
 }
 const {env,o}=fixture();o.cl={c:'k'};assert.equal(env.entryAction(o,{a:'buy'}).a,'distress');
 o.cl={c:'r'};assert.equal(env.entryAction(o,{a:'no',t:'风险'}).a,'no');
});
test('持仓提醒按该持仓账户核对计划，不借用当前选中账户',()=>{
 const {env,o,create}=fixture();env.S.entryPlans['main|A:603444']=create('main');
 assert.equal(env.entryAction(o,{a:'buy'},'main').a,'buy');
 assert.equal(env.entryAction(o,{a:'buy'},'other').a,'zone');
});
test('单季异常在未设预算、有计划和持仓入口均暂停；只解除本期经营观察',()=>{
 const {env,o,create}=fixture();
 const rows=JSON.parse(readFileSync(new URL('./test-fixtures/603444.SH-quarters.json',import.meta.url),'utf8'));
 o.quarter=QuarterFinance.analyze({quarterVersion:1,reports:QuarterFinance.normalize(rows),qs:[{d:'2026-09-30'}]},'2026-12-28');
 assert.equal(env.entryAction(o,{a:'buy'}).a,'wait');
 env.S.entryPlans['main|A:603444']=create('main');assert.equal(env.entryStatus(o).ready,false);
 env.S.quarterReviews={[o.k]:{token:o.quarter.token,note:'已核对公告的产品及基数影响',source:'https://example.com/report'}};
 assert.equal(env.entryStatus(o).ready,true);
 o.qual.s=50;assert.equal(env.entryStatus(o).ready,false);
 o.qual.s=90;o.quarter={...o.quarter,token:'new-report'};assert.equal(env.entryStatus(o).ready,false);
});
test('资料缺失不能手工复核放行，复核文案不会抹去单季承压事实',()=>{
 const {env,o}=fixture();o.quarter={ready:false,reasons:['单季数据不足'],token:'missing',latest:null};
 env.S.quarterReviews={[o.k]:{token:'missing',note:'已阅读',source:'https://example.com'}};
 assert.equal(env.quarterBlocked(o),true);assert.equal(env.entryAction(o,{a:'buy'}).a,'wait');
});

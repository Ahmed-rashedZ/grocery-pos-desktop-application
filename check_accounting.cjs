// Run with node check_accounting.cjs. Load pure TypeScript utilities without a browser or database.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const path = require('node:path')
const cache = new Map()
function load(name) {
  if(name==='jsbarcode')return require('jsbarcode')
  const file = path.join(__dirname, 'src/utils', name + '.ts')
  if (cache.has(file)) return cache.get(file)
  const exports = {}
  cache.set(file, exports)
  const {outputText} = ts.transpileModule(fs.readFileSync(file,'utf8'), {
    compilerOptions:{esModuleInterop:true,module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022}
  })
  new Function('exports','require',outputText)(exports,load)
  return exports
}
const {buildPurchaseItem,summarizePurchasesInRange} = load('purchases')
const {validateImportRows} = load('importData')
const {calcShiftMetrics} = load('shifts')
const {itemCents} = load('weight')
const {applyReturnToStore} = load('sales')
const {calcNetProfitSummary} = load('expenses')
const p={id:1,name:'milk',price:3,cost:2,code:'001',stock:100,boxSize:12,boxPrice:30}
const kg=buildPurchaseItem({...p,unit:'weight'},'weight',0.125,5)
assert.equal(kg.unitCost,5)
assert.equal(kg.lineTotal,0.63)
const box=buildPurchaseItem(p,'box',1,10)
assert.equal(Math.round(box.unitCost*1200),1000)
assert.equal(itemCents({...p,qty:13,boxQty:1}),3300)
const supplier=[{date:'2026-04-12',total:100,paid:100,payments:[{date:'2026-05-01',amount:100}]}]
assert.equal(summarizePurchasesInRange(supplier,{from:'2026-05-01'}).totalPaid,100)
assert.equal(summarizePurchasesInRange(supplier,{to:'2026-04-30'}).totalPaid,0)
const columns={name:'n',code:'c',price:'p',cost:'cost',stock:'stock',unit:'unit'}
const row={n:'milk',c:'001',p:'4'}
const imported=validateImportRows([row,{...row,stock:'0'},{...row,unit:'kg',stock:'1.25'}],columns,'products',[p],[])
assert.deepEqual(imported.validProducts.map(i=>[i.price,i.cost,i.stock]),[[4,2,100],[4,2,0]])
assert.equal(imported.errors.length,1)
const sale={id:1,method:'آجل',total:6,paid:5,creditPaid:5,items:[{...p,qty:2}],shiftId:1,date:'2026-05-01T23:30:00'}
const payment={id:1,shiftId:1,amount:5,method:'cash',allocations:[{saleId:1,amount:5}]}
const sh={id:2,status:'open',openingCash:50,openedAt:'2026-05-02T00:01:00'}
const result=applyReturnToStore({sales:[sale],products:[p],debtPayments:[payment],shifts:[sh],moves:[]},
  {saleId:1,productId:1,qty:1,user:'Ali',now:new Date('2026-05-02T01:00:00')})
assert.equal(result.refundCash,2)
const db=result.store
assert.equal(calcShiftMetrics(db.shifts[0],db.sales,[],db.debtPayments).expectedCash,48)
assert.equal(calcNetProfitSummary(db.sales,[],{to:'2026-05-01'}).grossProfit,2)
assert.equal(calcNetProfitSummary(db.sales,[],{from:'2026-05-02'}).grossProfit,-1)
console.log('Purchase cost, box sale, payment dates, import, return, drawer and daily profit passed')

const {autoDetectMapping,parseCsvText} = load('importData')
const {calcSalesAverages} = load('analytics')
const {getOpenShift} = load('shifts')
const headers=['name','barcode','Cost Price','Selling Price','Stock']
const mapping=autoDetectMapping(headers,'products')
assert.equal(mapping.price,'Selling Price')
assert.equal(mapping.cost,'Cost Price')
assert.equal(autoDetectMapping(['Cost Price'],'products').price,undefined)
const input={name:'milk',barcode:'001','Cost Price':'٦','Selling Price':'10,50',Stock:'1,000'}
const check=(overrides={},map=mapping)=>validateImportRows([{...input,...overrides}],map,'products',[p],[])
assert.deepEqual(check().validProducts.map(i=>[i.cost,i.price,i.stock]),[[6,10.5,1000]])
assert.equal(check({}, {...mapping,price:'Cost Price'}).validProducts.length,0)
for (const Stock of ['15kg','1,5','1,,000','-2']) assert.equal(check({Stock}).errors.length,1)
assert.equal(check({'Selling Price':'1,000'}).errors.length,1)
assert.equal(parseCsvText('name;price;stock\nmilk;5,5;1,000').rows[0].stock,'1,000')
assert.throws(()=>parseCsvText('name,price,stock\nmilk,5,1,000'))
const own={...sh,user:'كاشير',cashierName:'Ali',cashierId:1}
assert.equal(getOpenShift([own],own.user,'Renamed',1),own)
assert.equal(getOpenShift([own],own.user,'Ali',2),null)
const avg=calcSalesAverages([{...sale,total:20,items:[{...p,qty:2,cost:6}]}],[],
  {now:new Date('2026-05-02T10:00:00'),waste:[{date:'2026-05-02',loss:6}]})
assert.equal(avg.monthlyAvgNetProfit,2)
assert.equal(avg.monthlyAvgProfit,8)
assert.equal(calcSalesAverages(db.sales,[],{now:new Date('2026-05-02T10:00:00'),windowDays:1}).totalGrossProfit,-1)
const history=calcSalesAverages([],[],{snapshot:{firstDay:'2026-01-01',start:'2026-02-01',end:'2026-03-02',
  window:{salesCount:0,revenue:0,cost:0,grossProfit:0},history:{revenue:4000,grossProfit:1600},activeDays:0}})
assert.equal(history.spanDailyAvgRevenue,65.57)
console.log('Drawer identity, ambiguous imports, waste and history averages passed')

const {fillMissing,invoiceLabels,encode,codeCounts,pageLayout}=load('labels')
const missing=Array.from({length:6000},(_,i)=>({...p,id:i+10,code:''}))
const store={products:[p,{...p,id:2,hidden:true,code:'7012345678'},...missing],
  scaleConfig:{enabled:true,prefix:'9، 30; 81,712'},sales:[sale],moves:[]}
const ids=new Set(missing.map(row=>row.id))
const generated=fillMissing(store,ids)
assert.equal(fillMissing(store,new Set([1])),null)
assert.equal(fillMissing(store,new Set([2])),null)
assert.equal(generated.products[0],p)
assert.equal(generated.products[1],store.products[1])
assert.equal(generated.sales,store.sales)
assert.equal(generated.moves,store.moves)
assert.equal(new Set(generated.products.map(row=>row.code)).size,6002)
for(const [i,row] of generated.products.slice(2).entries()){
  assert.match(row.code,/^[1-9][0-9]{9}$/)
  assert.doesNotMatch(row.code,/^(9|30|81|712|20|21)/)
  assert.deepEqual({...row,code:''},missing[i])
}
assert.equal(fillMissing({...store,scaleConfig:{prefix:'1,2,3,4,5,6,7,8,9'}},ids),null)
assert.equal(encode(''),null)
assert.equal(encode('منتج'),null)
assert.ok(encode('1234567890').modules<=140)
assert.ok(encode('ABC-123').path.length>0)
assert.equal(codeCounts([p,p]).get(p.code),2)
assert.deepEqual(Array.from(invoiceLabels({items:[{productId:1,mode:'box',qtyEntered:2,totalUnits:24},
 {productId:1,totalUnits:3,mode:'piece'},{productId:2,mode:'weight',totalUnits:3.75}]})),[[1,27],[2,1]])
assert.equal(pageLayout(50,30,true,0).perPage,36)
console.log('6000 internal codes, hidden products, scale prefixes, invoice units and A4 layout passed')

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const vm=require('node:vm');

// Запускаем сам скрипт приложения. Внешние запросы и таймеры заменены локальными функциями.
const html=readFileSync(join(__dirname,'../index.html'),'utf8');
const source=html.split('<script>')[1].split('</script>')[0];
const empty=()=>({v:1,meta:{},projects:{},items:{},debts:{}});
function app({date='2027-01-11',data=empty(),fetch=()=>{throw Error('Неожиданный сетевой запрос')}}={}){
  const noop=()=>{},nodes={},storage={'tempo-data':JSON.stringify(data)};
  function querySelector(key){
    return nodes[key]??={value:'',textContent:'',style:{},events:{},querySelector,
      classList:{contains:()=>false,add:noop,remove:noop,toggle:noop},setAttribute:noop,
      addEventListener(name,fn){this.events[name]=fn}}
  }
  class Clock extends Date{
    constructor(...args){super(...(args.length?args:[date+'T12:00:00']))}
    static now(){return +new Clock()}
  }
  const context={window:{addEventListener:noop},location:{hash:''},navigator:{},history:{},scrollY:0,
    document:{querySelector,querySelectorAll:()=>[],addEventListener:noop,documentElement:querySelector('html'),body:querySelector('body')},
    MutationObserver:class{observe(){}},Date:Clock,setTimeout:noop,setInterval:noop,clearTimeout:noop,
    localStorage:{getItem:k=>storage[k]??null,setItem:(k,v)=>storage[k]=v},fetch,TextEncoder,TextDecoder,atob,btoa};
  const expose='globalThis.tempo={parse,sync,put,delItem,putB,mSave,openS,head,render,backupData,restorePlan,agCtx,agPlan,agApply,agShow,'
    +'get state(){return {D,P,I,B,dirty,busy,M,cfg}},undo:()=>undo()}';
  vm.runInNewContext(source.slice(0,source.lastIndexOf('}'))+expose+'}',context);
  return {...context.tempo,$:querySelector,storage,get state(){return context.tempo.state}}
}
const response=(data,sha='abc')=>({ok:true,json:async()=>({sha,content:Buffer.from(JSON.stringify(data)).toString('base64')})});
const unpack=req=>JSON.parse(Buffer.from(JSON.parse(req.body).content,'base64'));
function gate(){
  let resolve;
  const wait=new Promise(r=>resolve=r);
  return {resolve,wait}
}
test('Запись во время PUT сохраняется локально и уходит повторным PUT с новым SHA',async()=>{
  let remote=empty(),writes=0;
  const started=gate(),resume=gate();
  const a=app({fetch:async(url,req)=>{
    if(req.method==='GET')return response(remote,'sha'+writes);
    assert.equal(JSON.parse(req.body).sha,'sha'+writes);
    if(!writes++){started.resolve();await resume.wait}
    remote=unpack(req);return response(remote)
  }});
  a.state.cfg.token='mock';a.put('a',{t:'смета'});
  const uploading=a.sync(true);await started.wait;
  a.put('b',{t:'монтаж'});a.delItem('a');
  await a.sync(true);resume.resolve();await uploading;
  assert.equal(writes,2);assert.equal(remote.items.b.t,'монтаж');assert.equal(remote.items.a.del,true);
  assert.deepEqual(JSON.parse(a.storage['tempo-data']),remote);assert.equal(a.state.dirty,0)
});
test('Ошибка повторной отправки оставляет новые данные для следующей попытки',async()=>{
  let writes=0,remote=empty();
  const a=app({fetch:async(url,req)=>{
    if(req.method==='GET')return response(remote);
    if(++writes===1)a.put('b',{t:'ещё задача'});
    if(writes===2)throw Error('offline');
    remote=unpack(req);return response(remote)
  }});
  a.state.cfg.token='mock';a.put('a',{t:'задача'});await a.sync(true);
  assert.ok(a.state.dirty);assert.equal(a.state.busy,false);
  assert.equal(JSON.parse(a.storage['tempo-data']).items.b.t,'ещё задача');
  await a.sync(true);assert.equal(a.state.dirty,0);assert.ok(remote.items.b)
});
test('При конфликте 409 сохраняются правки с обоих устройств',async()=>{
  let remote=empty(),writes=0;
  const a=app({fetch:async(url,req)=>{
    if(req.method==='GET')return response(remote);
    if(!writes++){remote.items.phone={t:'phone'};return {ok:false,status:409}}
    remote=unpack(req);return response(remote)
  }});
  a.state.cfg.token='mock';a.put('local',{t:'local'});await a.sync(true);
  assert.deepEqual(Object.keys(remote.items).sort(),['local','phone'])
});
test('Проверка подключения не меняет адрес и ключ автосинхронизации',async()=>{
  const requests=[],resume=gate();
  const a=app({fetch:async(url,req)=>{
    requests.push([url.split('/')[5],req.method,req.headers.Authorization]);
    if(requests.length===1)await resume.wait;
    return response(empty())
  }});
  a.state.cfg.token='mock';a.openS();a.$('#sr').value='trial';a.$('#sk').value='trial-token';
  const check=a.$('#stest').events.click();a.put('a',{t:'тест'});await a.sync(true);
  resume.resolve();await check;
  assert.deepEqual(requests,[['trial','GET','Bearer trial-token'],['tempo-data','GET','Bearer mock'],['tempo-data','PUT','Bearer mock']])
});
test('Загрузка после старого отпуска включает 7 дней, настройки меняют период на 14',()=>{
  const a=app();
  a.put('a',{t:'в плане',d:'2027-01-11',h:4});a.put('b',{t:'позже',d:'2027-01-18',h:2});a.head();
  assert.match(a.$('#ldt').textContent,/^4 ч .*30 ч/);
  a.openS();a.$('#shorizon').value='14';a.$('#sfm').events.submit({preventDefault(){}});
  assert.equal(a.state.D.meta.horizon,14);assert.match(a.$('#ldt').textContent,/^6 ч .*60 ч/)
});
test('Отпуск ограничивает период, можно изменить или очистить обе даты',()=>{
  const a=app({date:'2026-12-23'});
  a.head();assert.match(a.$('#pct').textContent,/до отпуска/);assert.match(a.$('#ldt').textContent,/12 ч/);
  a.openS();a.$('#svfrom').value='2026-12-23';a.$('#sfm').events.submit({preventDefault(){}});
  assert.ok(a.$('#meter').hidden);
  a.openS();a.$('#svclear').events.click();a.$('#sfm').events.submit({preventDefault(){}});
  assert.equal(a.$('#meter').hidden,false);assert.equal(a.state.M.vacFrom,'')
});
test('Возврат последнего долга выводит проект из архива, отмена возвращает оплату',()=>{
  const data=empty();data.projects.p={st:'done',name:'проект',money:'unpaid'};
  data.debts.d={p:'p',dir:'in',paid:0,sum:100,done:false,t:'заказчик',cur:'BYN'};
  const a=app({data}),toggle=done=>a.mSave('d',{...a.state.B.d,done},'');
  toggle(true);assert.equal(a.state.P.p.st,'arch');
  toggle(false);assert.equal(a.state.P.p.money,'unpaid');assert.equal(a.state.P.p.st,'done');assert.equal(a.state.P.p.ar,'');
  a.undo();assert.equal(a.state.P.p.money,'paid');assert.equal(a.state.P.p.st,'arch');assert.ok(a.state.B.d.done);
  a.mSave('d',{...a.state.B.d,done:false,paid:50},'');assert.equal(a.state.P.p.money,'half')
});
test('Старый оплаченный проект с возвращённым долгом восстановлен до очистки архива',async()=>{
  const data=empty();
  data.projects.p={st:'arch',ar:'2026-10-10',name:'проект',money:'paid'};
  data.debts.d={p:'p',dir:'in',paid:0,sum:100,done:false,t:'заказчик',cur:'BYN'};
  const a=app({fetch:async()=>response(data)});
  a.state.cfg.token='mock';await a.sync(true);
  assert.equal(a.state.P.p.st,'done');assert.equal(a.state.P.p.money,'unpaid');assert.ok(a.state.dirty)
});
test('Нет смешения дат и длительностей, включая ч и дроби',()=>{
  const a=app({date:'2026-12-23'});
  for(const [text,h,d='2026-12-24'] of [
    ['завтра монтаж 1.5 часа',1.5],['завтра монтаж 1,5 часа',1.5],['завтра монтаж 2 ч',2],
    ['завтра 2ч.',2],['завтра 3 часа',3],['завтра 5 часов',5],['завтра полчаса',.5],
    ['завтра монтаж 2 ч 31.02',2],['монтаж 1.5 ч 25.12',1.5,'2026-12-25'],
    ['монтаж 15 января 2 часа',2,'2027-01-15'],['монтаж 1.5',0,'2027-05-01']
  ]){const task=a.parse(text);assert.equal(task.d,d,text);assert.equal(task.h,h,text)}
});
test('Резервная копия без ключа, восстановление не перезаписывает живые записи',()=>{
  const a=app();a.state.cfg.token='sensitive';a.put('a',{t:'old'});a.put('b',{t:'removed'});
  const copy=a.backupData();assert.ok(!copy.includes('sensitive'));a.put('a',{t:'new'});a.delItem('b');
  const {next}=a.restorePlan(JSON.parse(copy));assert.equal(next.items.a.t,'new');assert.equal(next.items.b.t,'removed');
  assert.throws(()=>a.restorePlan({...empty(),items:{bad:{t:'bad',tm:'30:90'}}}))
});
test('Правки агента применяются только после подтверждения и поддерживают отмену',()=>{
  const a=app();a.put('a',{t:'монтаж',n:'private-note',d:'2027-01-11'});
  const ctx=a.agCtx();assert.ok(!ctx.text.includes('private-note'));
  const plan=a.agPlan({ops:[{op:'update',ref:'t1',day:'2027-01-12'}]},ctx);
  a.agShow('перенеси монтаж на завтра',plan);assert.equal(a.state.I.a.d,'2027-01-11');
  a.agApply();assert.equal(a.state.I.a.d,'2027-01-12');a.undo();assert.equal(a.state.I.a.d,'2027-01-11')
});

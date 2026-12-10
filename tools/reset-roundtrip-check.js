'use strict';
/**
 * 「恢复默认」往返验证（会真实写配置文件，但结束时复原）。
 *
 * 用法：node tools/reset-roundtrip-check.js [baseUrl]
 * 默认 http://171.12.200.244:8080
 */
const http=require('http');
const BASE = process.argv[2] || 'http://171.12.200.244:8080';
const U = new URL(BASE);
function req(method,path,body){return new Promise(r=>{const p=body?Buffer.from(JSON.stringify(body)):null;const h={};if(p){h['Content-Type']='application/json';h['Content-Length']=p.length;}
http.request({method,host:U.hostname,port:U.port||80,path,headers:h,timeout:30000},res=>{let d='';res.on('data',c=>d+=c);res.on('end',()=>{let j=null;try{j=JSON.parse(d)}catch(_){} r({s:res.statusCode,j,t:d});});}).on('error',e=>r({s:0,j:null,t:e.message})).end(p||undefined);});}
const flat=j=>j.groups.flatMap(g=>g.params);
(async()=>{
  let fails=0; const ck=(n,ok,i)=>{if(!ok)fails++;console.log(`  ${ok?'✓':'✗'} ${n}  (${i})`);};
  console.log('\n【恢复默认：环境变量控制的参数】');
  // StartPollers 是 ${ZBX_STARTPOLLERS}（环境变量控制）
  const b=await req('GET','/api/zabbix-params/server');
  const p0=flat(b.j).find(p=>p.key==='StartPollers');
  console.log(`  起点 StartPollers: current=${p0.current} envVar=${p0.envVar} effective=${p0.effective}`);
  ck('起点确为环境变量控制', p0.current===null && p0.envVar==='ZBX_STARTPOLLERS', `envVar=${p0.envVar}`);

  const w=await req('POST','/api/zabbix-params/server',{params:{StartPollers:'9'}});
  ck('写入字面值 9 成功', w.s===200&&w.j.changed.length===1, `changed=${w.j.changed&&w.j.changed.length}`);
  const a=await req('GET','/api/zabbix-params/server');
  const p1=flat(a.j).find(p=>p.key==='StartPollers');
  ck('读回为字面值 9', p1.current==='9', `current=${p1.current}`);

  const r=await req('POST','/api/zabbix-params/server',{reset:'StartPollers'});
  ck('恢复默认成功', r.s===200&&r.j.reset===true, `restored=${r.j.restored}`);
  const a2=await req('GET','/api/zabbix-params/server');
  const p2=flat(a2.j).find(p=>p.key==='StartPollers');
  ck('恢复后回到环境变量控制', p2.current===null && p2.envVar==='ZBX_STARTPOLLERS', `current=${p2.current} envVar=${p2.envVar}`);
  // 生产未设置 ZBX_STARTPOLLERS 环境变量 → effective 为 null（平台不臆测），Zabbix 用内置默认值
  ck('恢复后不再有字面值覆盖', p2.current===null, `current=${p2.current}`);
  ck('effective 与环境变量是否设置一致（未设置则为 null）', p2.effective===null || p2.effective==='5', `effective=${p2.effective}`);

  console.log('\n【恢复默认：字面值控制的参数应还原为原字面值】');
  const b2=await req('GET','/api/zabbix-params/server');
  const q0=flat(b2.j).find(p=>p.key==='StartPollersUnreachable');
  console.log(`  起点 StartPollersUnreachable: current=${q0.current} envVar=${q0.envVar}`);
  await req('POST','/api/zabbix-params/server',{params:{StartPollersUnreachable:'6'}});
  const r2=await req('POST','/api/zabbix-params/server',{reset:'StartPollersUnreachable'});
  const b3=await req('GET','/api/zabbix-params/server');
  const q1=flat(b3.j).find(p=>p.key==='StartPollersUnreachable');
  ck('字面值参数恢复为原值', q1.current===q0.current, `before=${q0.current} after=${q1.current}`);

  console.log(`\n恢复默认验证：${fails} 项失败`);
  process.exit(fails?1:0);
})();

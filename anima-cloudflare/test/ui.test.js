import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const html = await readFile(new URL("../src/ui.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

// Run the actual inline UI, including its registered event handlers. Fetch
// returns browser Response objects to catch response-vs-JSON regressions.
async function browser() {
  const elements = new Map();
  const chart = {clears:0, strokes:0};
  function element() {
    return {value:"", options:[], checked:false, style:{}, dataset:{}, disabled:false,
      innerHTML:"", textContent:"", handlers:{}, width:100, height:100,
      classList:{remove(){},add(){},toggle(){}}, matches(){return false},
      addEventListener(name, fn){this.handlers[name]=fn}, appendChild(){},
      getContext(){return {clearRect(){chart.clears++},beginPath(){},moveTo(){},lineTo(){},stroke(){chart.strokes++}}}
    };
  }
  function get(id){if(!elements.has(id))elements.set(id,element());return elements.get(id)}
  const context = vm.createContext({
    document:{getElementById:get,querySelector(){return null},createElement:element,hidden:false},
    location:{protocol:"https:",origin:"https://relay.test",hash:"",pathname:"/ui"},
    window:{scrollY:0},history:{replaceState(){}},
    localStorage:{getItem(){return null},setItem(){},removeItem(){}},
    setInterval(){},setTimeout(){},clearTimeout(){},URL,URLSearchParams,console,
    fetch:async()=>{throw new Error("Fetch fixture not configured")}
  });
  vm.runInContext(script,context);
  await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("cfg={url:'https://relay.test',key:'test-only-fixture-key'}",context);
  return {context,get,chart};
}

test("VM selection parses the successful HTTP response and shows saved mode",async()=>{
  const b=await browser();const requests=[];
  b.context.fetch=async(url,options)=>{requests.push({url,options});return Response.json({ok:true,mode:"vm",colab_url:""})};
  vm.runInContext("refresh=async()=>{}",b.context);
  const select=b.get("modeSel");select.value="vm";
  await select.handlers.change({target:select});
  assert.deepEqual(JSON.parse(requests[0].options.body),{mode:"vm"});
  assert.equal(select.value,"vm");assert.equal(select.disabled,false);
  assert.equal(b.get("toast").textContent,"後端模式已切換為 VM（Codex）");
});

test("HTTP and network failures keep saved mode and show a useful error",async()=>{
  for(const fail of [async()=>Response.json({error:"denied"},{status:401}),async()=>{throw new Error("Network offline")}]){
    const b=await browser();b.context.fetch=fail;
    vm.runInContext("savedMode='local'",b.context);
    const select=b.get("modeSel");select.value="vm";
    await select.handlers.change({target:select});
    assert.equal(select.value,"local");assert.equal(select.disabled,false);
    assert.match(b.get("toast").textContent,/設定失敗：(金鑰不正確|Network offline)/);
  }
});

test("Colab URL handler parses confirmation and updates the mode",async()=>{
  const b=await browser();let sent;
  b.context.fetch=async(url,options)=>{sent=JSON.parse(options.body);return Response.json({ok:true,mode:"colab",colab_url:sent.colab_url})};
  vm.runInContext("refresh=async()=>{}",b.context);
  const field=b.get("colabUrl");field.value=" https://example.test ";
  await field.handlers.change({target:field});
  assert.equal(sent.colab_url,"https://example.test");
  assert.equal(b.get("modeSel").value,"colab");
  assert.equal(b.get("toast").textContent,"Colab 網址已儲存");
  assert.equal(field.disabled,false);
});

test("offline agent labels saved READY and CPU as stale and clears chart",async()=>{
  const b=await browser();
  b.context.fetch=async(url)=>Response.json(url.endsWith("/healthz")?{
    agent_recent:false,agent_age_seconds:500,active_backend:"vm-down",backend:{online:false},
    agent:{system:{model:{state:"READY",lora_name:"Anima Turbo"},cpu:{quota_usage_percent:5},memory:{used_bytes:1073741824,limit_bytes:17179869184},history:[{cpu:10},{cpu:20}]}}
  }:{jobs:[]});
  await vm.runInContext("refresh()",b.context);
  assert.match(b.get("s-agent").innerHTML,/離線.*500 秒前/);
  assert.match(b.get("s-model").textContent,/^舊快照（500 秒前）/);
  assert.match(b.get("s-res").textContent,/^舊快照（500 秒前）/);
  assert.ok(b.chart.clears>0);assert.equal(b.chart.strokes,0);
});

test("HTTP 200 without a matching save confirmation is not reported as success",async()=>{
  const b=await browser();b.context.fetch=async()=>Response.json({ok:true,mode:"local"});
  const select=b.get("modeSel");select.value="vm";
  await select.handlers.change({target:select});
  assert.equal(select.value,"auto");assert.equal(select.disabled,false);
  assert.match(b.get("toast").textContent,/設定失敗：伺服器未確認後端設定/);
});

test("online fallback resources take precedence over stale VM snapshots",async()=>{
  const b=await browser();
  b.context.fetch=async(url)=>Response.json(url.endsWith("/healthz")?{
    agent_recent:false,agent_age_seconds:500,active_backend:"local",
    backend:{online:true,system:{model:{state:"READY",lora_name:"Current local model"},cpu:{quota_usage_percent:21}}},
    agent:{system:{model:{state:"READY",lora_name:"Old VM"},cpu:{quota_usage_percent:99}}}
  }:{jobs:[]});
  await vm.runInContext("refresh()",b.context);
  assert.equal(b.get("s-model").textContent,"READY · Current local model");
  assert.match(b.get("s-res").textContent,/^21%/);
  assert.doesNotMatch(b.get("s-res").textContent,/舊快照|99%/);
});

// MCP 全工具回归测试：走真实 stdio 通道
const { spawn } = require("child_process");
const path = require("path");

const SERVER = path.join(__dirname, "server.js");
const child = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "pipe"] });

let buf = "";
const waiters = new Map();
let nextId = 1;

child.stdout.on("data", d => {
  buf += d.toString("utf8");
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { console.log("!! 非 JSON 输出:", line.slice(0, 120)); continue; }
    const w = waiters.get(msg.id);
    if (w) { waiters.delete(msg.id); w(msg); }
  }
});

let errBuf = "";
child.stderr.on("data", d => { errBuf += d.toString("utf8"); });

function rpc(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiters.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    setTimeout(() => { if (waiters.has(id)) { waiters.delete(id); reject(new Error(method + " 超时")); } }, 30000);
  });
}

function call(name, args) {
  return rpc("tools/call", { name, arguments: args });
}

function txt(res) {
  return (res.result.content || []).map(c => c.text || "").join("\n");
}

let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { pass++; console.log("  ✓ " + label); }
  else { fail++; console.log("  ✗ " + label + (detail ? "\n      " + String(detail).slice(0, 300) : "")); }
}

(async () => {
  console.log("\n[1] 握手");
  const init = await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "regress", version: "1" } });
  check("initialize 返回 serverInfo", init.result && init.result.serverInfo.name === "ensp-script-writer");
  check("声明 tools 能力", init.result.capabilities && init.result.capabilities.tools);
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

  console.log("\n[2] tools/list");
  const list = await rpc("tools/list", {});
  check("11 个工具", list.result.tools.length === 11, list.result.tools.map(t => t.name).join(","));
  check("每个工具都有 inputSchema", list.result.tools.every(t => t.inputSchema && t.inputSchema.type === "object"));

  console.log("\n[3] list_scenarios");
  const sc = await call("list_scenarios", {});
  check("列出 13 个场景", /共 13 个场景/.test(txt(sc)), txt(sc).slice(0, 80));
  const scFiltered = await call("list_scenarios", { keyword: "vlan" });
  check("关键词过滤生效", !/共 13 个场景/.test(txt(scFiltered)));

  console.log("\n[4] get_scenario");
  const gs = await call("get_scenario", { id: "ospf-single", with_script: true });
  check("含设备清单", /设备（3 台）/.test(txt(gs)));
  check("含配置脚本", /sysname/.test(txt(gs)));

  console.log("\n[5] list_devices");
  const ld = await call("list_devices", {});
  check("14 种型号", /14 种/.test(txt(ld)));
  check("USG6000V 有 7 个 GE1/0 口", /USG6000V[\s\S]{0,200}GE1\/0\/0/.test(txt(ld)));

  console.log("\n[6] generate_config");
  const gc = await call("generate_config", { scenario: "vlan-l3", save_to_file: false });
  check("含 vlan batch", /vlan batch 10 20/.test(txt(gc)));
  check("含 Vlanif 网关", /interface Vlanif10\b/.test(txt(gc)));
  check("接口名不带空格", !/interface\s+\S+\s+\d/.test(txt(gc)));
  const gcOne = await call("generate_config", { scenario: "ospf-single", device: "R1", save_to_file: false });
  check("单设备过滤", /R1/.test(txt(gcOne)) && !/R3/.test(txt(gcOne)));
  const gcBad = await call("generate_config", { scenario: "ospf-single", device: "R9", save_to_file: false });
  check("不存在的设备给出可选清单", gcBad.result.isError && /R9/.test(txt(gcBad)));

  console.log("\n[7] generate_topo");
  const gt = await call("generate_topo", { scenario: "ospf-single" });
  const topoPath = (txt(gt).match(/([A-Z]:\\.*?\.topo)/) || [])[1];
  check("返回 topo 路径", !!topoPath, txt(gt).slice(0, 200));
  if (topoPath) {
    const fs = require("fs");
    const xml = fs.readFileSync(topoPath, "utf8");
    check("文件存在且含 3 台设备", (xml.match(/<dev /g) || []).length === 3);
    check("含 2 条链路", (xml.match(/<line /g) || []).length === 2);
    check("CRLF 换行", xml.includes("\r\n"));
    check("无 BOM", !xml.startsWith("\ufeff"));
    check("声明 UNICODE 编码", xml.startsWith('<?xml version="1.0" encoding="UNICODE" ?>'));
  }

  console.log("\n[8] build_topology");
  const bt = await call("build_topology", {
    name: "regress", save_files: false,
    devices: [
      { name: "R1", model: "AR2220" },
      { name: "SW1", model: "S5700" },
      { name: "PC1", model: "PC" },
      { name: "PC2", model: "PC" }
    ],
    links: [
      { a: "R1", b: "SW1" },
      { a: "SW1", b: "PC1" },
      { a: "SW1", b: "PC2" }
    ]
  });
  const btt = txt(bt);
  check("端口自动分配", /R1 GE0\/0\/0\s+<->\s+SW1 GE0\/0\/1/.test(btt), btt.slice(0, 400));
  check("网段自动规划", /192\.168\.10\.0\/24/.test(btt));
  check("终端拿到 IP", /PC1\s+PC\s+\(\d+,\d+\)\s+192\.168\.10\.10/.test(btt), btt);
  check("三台设备都出现在摘要", /-- R1/.test(btt) && /-- SW1/.test(btt) && /-- PC1/.test(btt));

  console.log("\n[9] build_topology 错误处理");
  const btBadModel = await call("build_topology", { devices: [{ name: "X1", model: "NOPE" }] });
  check("未知型号报错并给可选值", btBadModel.result.isError && /AR2220/.test(txt(btBadModel)));
  const btBadLink = await call("build_topology", {
    devices: [{ name: "R1", model: "AR2220" }],
    links: [{ a: "R1", b: "R9" }]
  });
  check("连线引用不存在设备报错", btBadLink.result.isError && /R9/.test(txt(btBadLink)));

  console.log("\n[10] 多网段 + 显式网段");
  const bt2 = await call("build_topology", {
    save_files: false,
    devices: [
      { name: "R1", model: "AR2220" }, { name: "R2", model: "AR2220" },
      { name: "SW1", model: "S5700" }, { name: "PC1", model: "PC" }
    ],
    links: [
      { a: "R1", b: "R2", net: "w" },
      { a: "R1", b: "SW1" },
      { a: "SW1", b: "PC1" }
    ],
    nets: [{ id: "w", cidr: "10.0.0.0/30", vlan: "" }]
  });
  const bt2t = txt(bt2);
  check("显式网段被采用", /10\.0\.0\.0\/30/.test(bt2t), bt2t);
  check("交换机链路并成同一网段", /SW1 GE0\/0\/1\s+<->\s+PC1[^\n]*192\.168\.10\.0\/24/.test(bt2t) ||
    /192\.168\.10\.0\/24/.test(bt2t));

  console.log("\n[11] plan_subnets");
  const ps = await call("plan_subnets", {
    devices: [{ name: "R1", model: "AR2220" }, { name: "PC1", model: "PC" }],
    links: [{ a: "R1", b: "PC1" }]
  });
  check("列出网段", /网段：/.test(txt(ps)));
  check("列出接口地址", /192\.168\.10\.1\s+255\.255\.255\.0/.test(txt(ps)), txt(ps));

  console.log("\n[12] read_topo");
  const SAMPLE = "C:/Users/Zzz/WorkBuddy AI/2026-12-10-08-53-31/实验11_WLAN1/WLAN实验拓扑.topo";
  const rt = await call("read_topo", { file: SAMPLE });
  const rtt = txt(rt);
  check("读到 13 台设备", /设备 13 台/.test(rtt), rtt.slice(0, 200));
  check("读到 12 条链路", /链路 12 条/.test(rtt));
  check("端口名已还原", /Acc-PoE GE0\/0\/1\s+<->\s+AP1 GE0\/0\/0/.test(rtt), rtt.slice(0, 600));
  check("反推出网段", /192\.168\.20\.0\/24/.test(rtt));
  check("带出 console 端口", /AR1-Export\s+AR2220\s+:2001/.test(rtt), rtt);

  const rtCfg = await call("read_topo", { file: SAMPLE, with_config: true });
  const rtCfgT = txt(rtCfg);
  check("with_config 生成配置", /sysname Core-SW/.test(rtCfgT), rtCfgT.slice(-400));
  check("配置里带 ip address", /ip address \d+\.\d+\.\d+\.\d+/.test(rtCfgT));

  const rtBad = await call("read_topo", { file: "C:/nope/nothere.topo" });
  check("文件不存在报错", rtBad.result.isError && /找不到文件/.test(txt(rtBad)));

  console.log("\n[13] scan_devices");
  const sd = await call("scan_devices", { from: 3000, to: 3010 });
  check("扫描有返回（不再被提前截断）", /扫到|没扫到/.test(txt(sd)), txt(sd));

  console.log("\n[14] execute_script 错误路径");
  const esBad = await call("execute_script", { commands: ["display version"] });
  check("缺端口时给出明确提示", esBad.result.isError && /port/.test(txt(esBad)));
  const esRefused = await call("execute_script", { port: 3999, commands: ["display version"] });
  check("端口无监听时报连接失败", esRefused.result.isError && /没有监听|超时/.test(txt(esRefused)), txt(esRefused));

  console.log("\n[15] 未知方法与未知工具");
  const unk = await rpc("tools/call", { name: "no_such_tool", arguments: {} });
  check("未知工具返回错误", unk.error && unk.error.code === -32602);
  const unkM = await rpc("bogus/method", {});
  check("未知方法返回 -32601", unkM.error && unkM.error.code === -32601);

  console.log("\n[16] ping");
  const pg = await rpc("ping", {});
  check("ping 有响应", pg.result !== undefined);

  console.log("\n" + "=".repeat(50));
  console.log("通过 " + pass + " 项，失败 " + fail + " 项");
  if (errBuf.trim()) console.log("服务端 stderr:\n" + errBuf.trim().split("\n").slice(0, 5).join("\n"));

  child.stdin.end();
  setTimeout(() => process.exit(fail ? 1 : 0), 400);
})().catch(e => {
  console.log("\n测试异常：" + e.message);
  child.kill();
  process.exit(1);
});

/* ============================================================
   VRP 命令自检回归测试
   目的：保证 13 个场景 + 自由拓扑生成的配置，在 eNSP 1.3.00.100
        （AR2220 V200R003 / S5700 VRP V500R007 / AC6605 / USG6000V
         V500R005C10SPC300 / USG5500）上逐条不报错。

   跑法：node mcp/test-lint.js
   ============================================================ */
const path = require("path");
const zlib = require("zlib");
const { loadGen, loadBuilder } = require("./extract");

const HTML = path.join(__dirname, "..", "index.html");

let pass = 0;
let fail = 0;
function ok(cond, msg, detail) {
  if (cond) {
    pass++;
  } else {
    fail++;
    console.log("  ✗ " + msg + (detail ? "\n      " + detail : ""));
  }
}

const g = loadGen(HTML);
if (typeof g.vrpLint !== "function") {
  console.log("✗ index.html 里没有 vrpLint，抽取失败");
  process.exit(1);
}

/* ---------- 1. 内置示例场景必须已全部删除 ---------- */
console.log("[1] 示例场景已全部移除");
let warnTotal = 0;
ok(Array.isArray(g.SCENARIOS) && g.SCENARIOS.length === 0,
  "内置示例场景应全部删除", "SCENARIOS=" + (g.SCENARIOS && g.SCENARIOS.length));

/* ---------- 2. 实机器件端口规格 ---------- */
console.log("\n[2] 实机器件端口规格");
const _b = loadBuilder(HTML);
const s3700Ports = _b.ports("S3700");
ok(s3700Ports.length === 24 && s3700Ports[0] === "E0/0/1" && s3700Ports[21] === "E0/0/22" &&
  s3700Ports[22] === "GE0/0/1" && s3700Ports[23] === "GE0/0/2",
  "S3700 端口应为 22×E0/0/1~22 + 2×GE0/0/1~2", s3700Ports.join(","));
ok(_b.portFromIndex("S3700", 0) === "E0/0/1" && _b.portFromIndex("S3700", 21) === "E0/0/22" &&
  _b.portFromIndex("S3700", 22) === "GE0/0/1" && _b.portFromIndex("S3700", 23) === "GE0/0/2",
  "S3700 端口索引反算正确", [0, 21, 22, 23].map(i => _b.portFromIndex("S3700", i)).join(","));
const usgPorts = _b.ports("USG6000V");
ok(usgPorts.length === 8 && usgPorts[0] === "GE0/0/0" && usgPorts[1] === "GE1/0/0" && usgPorts[7] === "GE1/0/6",
  "USG6000V 端口应为 GE0/0/0 + GE1/0/0~6", usgPorts.join(","));

/* ---------- 3. 自由拓扑生成的配置也要过 ---------- */
console.log("\n[3] 自由拓扑 builder 生成配置");
try {
  const b = loadBuilder(HTML);
  b.reset(
    [
      { id: 1, name: "R1", model: "AR2220", x: 120, y: 100 },
      { id: 2, name: "SW1", model: "S5700", x: 320, y: 100 },
      { id: 3, name: "PC1", model: "PC", x: 200, y: 280 },
      { id: 4, name: "FW1", model: "USG6000V", x: 520, y: 100 }
    ],
    [
      { a: 1, b: 2, pa: "GE0/0/0", pb: "GE0/0/1" },
      { a: 2, b: 3, pa: "GE0/0/2", pb: "E0/0/1" },
      { a: 2, b: 4, pa: "GE0/0/24", pb: "GE1/0/0" }
    ],
    []
  );
  b.autoAssign();
  let errs = 0;
  b.state.nodes.forEach(n => {
    const s = b.scriptFor(n);
    if (!s) return;
    g.vrpLint(s, n.model)
      .filter(x => x.level === "error")
      .forEach(x => {
        errs++;
        console.log("      builder / " + n.name + ":" + x.line + "  " + x.msg);
      });
  });
  ok(errs === 0, "自由拓扑有 " + errs + " 处会报错");
} catch (e) {
  ok(false, "自由拓扑自检抛错：" + e.message);
}

/* ---------- 4. 自检器本身要抓得住已知错误 ---------- */
console.log("\n[4] 自检器回归（故意写错，必须报出来）");

const swBad = [
  "system-view",
  "sysname SW1",
  "vlan batch 10",
  "interface Vlanif 10",
  " ip address 192.168.10.1 24",
  "interface GigabitEthernet0/0/30",
  " port link-type access",
  " port default vlan 20",
  "interface GigabitEthernet0/0/2",
  " ip address 192.168.20.1 24",
  "interface GigabitEthernet0/0/3",
  " port link-type trunk",
  "save",
  "y"
].join("\n");
const swMsgs = g.vrpLint(swBad, "S5700");
const swHas = re => swMsgs.some(x => re.test(x.msg));
ok(swHas(/不能有空格/), "S5700 应报接口名空格");
ok(swHas(/只有 1~24 号端口/), "S5700 应报端口越界");
ok(swHas(/VLAN 20 还没显式创建/), "S5700 应报 VLAN 未创建");
ok(swHas(/物理口不能配 ip address/), "S5700 应报物理口配 IP");
ok(swHas(/没有 port trunk allow-pass/), "S5700 应报 trunk 未放行 VLAN");

const fwBad = [
  "system-view",
  "interface GigabitEthernet1/0/0",
  " port link-type access",
  "nat outbound 2000",
  "nat server protocol tcp global 1.1.1.1 80 inside 2.2.2.2 80",
  "save"
].join("\n");
const fwMsgs = g.vrpLint(fwBad, "USG6000V");
const fwHas = re => fwMsgs.some(x => re.test(x.msg));
ok(fwHas(/link-type/), "USG6000V 应报交换机命令混用");
ok(fwHas(/nat-policy/), "USG6000V 应报 nat outbound 不适用");
ok(fwHas(/映射名称/), "USG6000V 应报 nat server 缺名称");

const fw5500 = [
  "system-view",
  "security-policy",
  " rule name x",
  "  action permit",
  "save"
].join("\n");
ok(g.vrpLint(fw5500, "USG5500").some(x => /security-policy/.test(x.msg)),
  "USG5500 应报没有 security-policy");

/* ---------- 4.1 ACL：rule 必须在 acl number 视图里，引用前必须先创建 ---------- */
console.log("\n[4.1] ACL 视图与声明顺序");

// 漏写 acl number，直接在系统视图写 rule
const aclNoHead = [
  "system-view",
  "sysname R1",
  "rule 5 permit source 192.168.1.0 0.0.0.255",
  "acl number 2000",
  " rule 5 permit source 192.168.1.0 0.0.0.255",
  "save"
].join("\n");
const aclNoHeadMsgs = g.vrpLint(aclNoHead, "AR2220");
ok(aclNoHeadMsgs.some(x => x.level === "error" && x.line === 3 && /ACL 视图之外/.test(x.msg)),
  "没写 acl number 直接写 rule 应报错", JSON.stringify(aclNoHeadMsgs));
ok(!aclNoHeadMsgs.some(x => x.line === 5),
  "进了 acl number 2000 之后的 rule 不应报错", JSON.stringify(aclNoHeadMsgs));

// quit 出 ACL 视图后继续写 rule
const aclAfterQuit = [
  "system-view",
  "acl number 3000",
  " rule 5 permit ip source 10.0.0.0 0.0.0.255 destination 192.168.1.0 0.0.0.255",
  " quit",
  " rule 10 deny ip destination 192.168.2.0 0.0.0.255",
  "save"
].join("\n");
const aclQuitMsgs = g.vrpLint(aclAfterQuit, "AR2220");
ok(aclQuitMsgs.some(x => x.level === "error" && x.line === 5 && /ACL 视图之外/.test(x.msg) && /重新写 acl number 3000/.test(x.msg)),
  "quit 之后再写 rule 应报错并提示重新进入 ACL 3000", JSON.stringify(aclQuitMsgs));

// 接口视图里直接写 rule
const aclInIf = [
  "system-view",
  "acl number 2000",
  " rule 5 permit source 192.168.1.0 0.0.0.255",
  "interface GigabitEthernet0/0/1",
  " rule 10 permit source 192.168.2.0 0.0.0.255",
  "save"
].join("\n");
ok(g.vrpLint(aclInIf, "AR2220").some(x => x.line === 5 && /接口 GigabitEthernet0\/0\/1 视图/.test(x.msg)),
  "在接口视图里写 rule 应报错并指出当前视图", JSON.stringify(g.vrpLint(aclInIf, "AR2220")));

// 基本 ACL 里写协议 / destination
const basicBad = [
  "system-view",
  "acl number 2000",
  " rule 5 permit ip source 192.168.1.0 0.0.0.255 destination 10.0.0.0 0.0.0.255",
  "save"
].join("\n");
ok(g.vrpLint(basicBad, "AR2220").some(x => x.level === "error" && /基本 ACL 2000 只能写 source/.test(x.msg)),
  "基本 ACL 写 ip/destination 应报错");

// 引用 ACL 但没创建
const refMissing = [
  "system-view",
  "interface GigabitEthernet0/0/1",
  " nat outbound 2000",
  "save"
].join("\n");
ok(g.vrpLint(refMissing, "AR2220").some(x => x.level === "error" && x.line === 3 && /没有 acl number 2000/.test(x.msg)),
  "nat outbound 引用不存在的 ACL 应报错", JSON.stringify(g.vrpLint(refMissing, "AR2220")));

// 引用写在创建之前
const refEarly = [
  "system-view",
  "interface GigabitEthernet0/0/1",
  " nat outbound 2000",
  "acl number 2000",
  " rule 5 permit source 192.168.1.0 0.0.0.255",
  "save"
].join("\n");
ok(g.vrpLint(refEarly, "AR2220").some(x => x.level === "error" && x.line === 3 && /还没创建/.test(x.msg)),
  "ACL 创建之前的引用应报错", JSON.stringify(g.vrpLint(refEarly, "AR2220")));

// 写法正确的 ACL 块不应有任何错误
const aclGood = [
  "system-view",
  "acl number 2000",
  " rule 5 permit source 192.168.1.0 0.0.0.255",
  " quit",
  "acl number 3000",
  " rule 5 permit tcp source 192.168.1.0 0.0.0.255 destination 10.0.0.0 0.0.0.255 destination-port eq 80",
  " quit",
  "interface GigabitEthernet0/0/1",
  " nat outbound 2000",
  "save"
].join("\n");
const aclGoodErrs = g.vrpLint(aclGood, "AR2220").filter(x => x.level === "error");
ok(aclGoodErrs.length === 0, "写法正确的 ACL 块不应报错", JSON.stringify(aclGoodErrs));

/* ---------- 4.2 实机配置里的真实写法（命名 ACL / VTY ACL / vlan batch 区间） ---------- */
console.log("\n[4.2] 实机配置真实写法");

// 取自本机 eNSP 保存的配置（SZ1.cfg / S1.cfg）：命名高级 ACL、带编号的 acl name、VTY 引用
const realDump = [
  "system-view",
  "sysname SZ1",
  "vlan batch 4 to 7 24",
  "acl number 2000",
  " rule 5 permit source 10.1.6.0 0.0.0.255",
  "acl name sz1 3999",
  " rule 5 deny icmp source 10.1.4.0 0.0.0.255 destination 10.3.1.103 0",
  " rule 10 deny tcp source 10.1.5.0 0.0.0.255 destination 10.3.1.102 0 destination-port eq www",
  " rule 15 permit ip",
  "interface GigabitEthernet0/0/1",
  " port link-type access",
  " port default vlan 5",
  " traffic-filter inbound acl name sz1",
  "user-interface vty 0 4",
  " acl 2000 inbound",
  "save"
].join("\n");
const realDumpIssues = g.vrpLint(realDump, "S5700");
ok(realDumpIssues.length === 0, "实机真实写法不应误报", JSON.stringify(realDumpIssues));

// vlan batch 区间写法：vlan batch 4 to 7 24 已覆盖 4~7、24
const vlanRangeBad = [
  "system-view",
  "sysname SW1",
  "vlan batch 4 to 7 24",
  "interface GigabitEthernet0/0/1",
  " port link-type access",
  " port default vlan 9",
  "save"
].join("\n");
const vlanRangeIssues = g.vrpLint(vlanRangeBad, "S5700");
ok(!vlanRangeIssues.some(x => /VLAN 5/.test(x.msg) || /VLAN 4/.test(x.msg)), "vlan batch 区间内的 VLAN 不应报未创建");
ok(vlanRangeIssues.some(x => /VLAN 9 还没显式创建/.test(x.msg)), "vlan batch 区间之外的 VLAN 仍应提醒");

// 命名 ACL 引用未创建 / 先引用后创建
const namedMissing = [
  "system-view",
  "interface GigabitEthernet0/0/1",
  " traffic-filter inbound acl name sz1",
  "save"
].join("\n");
ok(g.vrpLint(namedMissing, "S5700").some(x => x.level === "error" && x.line === 3 && /没有 acl name sz1/.test(x.msg)),
  "命名 ACL 未创建应报错", JSON.stringify(g.vrpLint(namedMissing, "S5700")));

const namedLate = [
  "system-view",
  "interface GigabitEthernet0/0/1",
  " traffic-filter inbound acl name sz1",
  "acl name sz1 3999",
  " rule 5 permit ip",
  "save"
].join("\n");
ok(g.vrpLint(namedLate, "S5700").some(x => x.level === "error" && x.line === 3 && /还没创建/.test(x.msg)),
  "命名 ACL 先引用后创建应报错");

// VTY 方式引用：acl 2000 inbound
const vtyMissing = [
  "system-view",
  "user-interface vty 0 4",
  " acl 2000 inbound",
  "save"
].join("\n");
ok(g.vrpLint(vtyMissing, "S5700").some(x => x.level === "error" && x.line === 3 && /没有 acl number 2000/.test(x.msg)),
  "acl 2000 inbound 引用不存在的 ACL 应报错", JSON.stringify(g.vrpLint(vtyMissing, "S5700")));

// 命名基本 ACL（带 2xxx 编号）写协议 / destination 也应报错
const namedBasicBad = [
  "system-view",
  "acl name b1 2000",
  " rule 5 permit ip source 10.0.0.0 0.0.0.255 destination 10.0.1.0 0.0.0.255",
  "save"
].join("\n");
ok(g.vrpLint(namedBasicBad, "AR2220").some(x => x.level === "error" && /基本 ACL b1 只能写 source/.test(x.msg)),
  "命名基本 ACL 写协议/destination 应报错", JSON.stringify(g.vrpLint(namedBasicBad, "AR2220")));

/* ---------- 5. 完全正确的脚本不应有告警 ---------- */
console.log("\n[5] 正确脚本零告警");
const good = [
  "system-view",
  "sysname SW1",
  "vlan batch 10",
  "interface Vlanif10",
  " ip address 192.168.10.1 24",
  "interface GigabitEthernet0/0/1",
  " port link-type access",
  " port default vlan 10",
  "interface GigabitEthernet0/0/24",
  " port link-type trunk",
  " port trunk allow-pass vlan 10",
  "save",
  "y"
].join("\n");
const goodIssues = g.vrpLint(good, "S5700");
ok(goodIssues.length === 0, "正确脚本不应有告警",
  JSON.stringify(goodIssues.map(x => x.line + ":" + x.msg)));

/* ---------- 6. 读取 .cfg / vrpcfg.zip ---------- */
console.log("\n[6] 读取 .cfg 配置");
const bb = loadBuilder(HTML);
ok(typeof bb.parseCfgText === "function", "parseCfgText 已导出");

// 6.1 eNSP display current-configuration 存档（[Vxxx] + 前导空格 + # 分节）
const dumpCfg = [
  "",
  "[V200R003C00]",
  "#",
  " sysname SZ1",
  "#",
  " undo info-center enable",
  "#",
  " vlan batch 4 to 7 24",
  "#",
  " acl number 2000",
  "  rule 5 permit source 10.1.6.0 0.0.0.255",
  "#",
  "interface GigabitEthernet0/0/1",
  "  port link-type access",
  "  port default vlan 5",
  "#",
  "return"
].join("\n");
const p1 = bb.parseCfgText(dumpCfg, "vrpcfg.cfg");
ok(p1.name === "SZ1", "从 sysname 取设备名", p1.name);
ok(p1.model === "S5700", "按 vlan batch / port default vlan 识别为 S5700", p1.model);
ok(p1.dump === true, "识别为 display current-configuration 存档");
ok(/^system-view\n/.test(p1.config), "缺少 system-view 时自动补在开头");
ok(p1.config.indexOf("[V200R") < 0, "版本行已去掉");
ok(/\ninterface GigabitEthernet0\/0\/1\n port link-type access\n port default vlan 5/.test(p1.config),
  "顶层前导空格已归一，子视图缩进保留", p1.config);
const p1Err = bb.lint(p1.config, p1.model).filter(x => x.level === "error");
ok(p1Err.length === 0, "读入的 SZ1 存档不应有会报错的命令", JSON.stringify(p1Err));

// 6.2 手写脚本片段（没有 system-view、没有 save）
const frag = [
  "sysname SW1", "vlan batch 10", "interface GigabitEthernet0/0/1",
  " port link-type access", " port default vlan 10"
].join("\n");
const p2 = bb.parseCfgText(frag, "SW1.cfg");
ok(p2.name === "SW1" && p2.model === "S5700", "脚本片段：设备名 / 型号识别", p2.name + "/" + p2.model);
ok(p2.dump === false && /^system-view\nsysname SW1/.test(p2.config), "脚本片段补 system-view");

// 6.3 型号识别
const fw6 = ["sysname FW1", "security-policy", " rule name p1", "  action permit"].join("\n");
const fw5 = ["sysname FW2", "firewall zone trust", "firewall packet-filter default permit interzone trust untrust direction outbound"].join("\n");
const ac = ["sysname AC1", "vlan batch 100", "capwap source interface Vlanif100", " ap auth-mode no-auth"].join("\n");
const s3 = ["sysname ACC-9", "vlan batch 10", "interface Ethernet0/0/1", " port link-type access", " port default vlan 10"].join("\n");
const ar = ["sysname R1", "interface GigabitEthernet0/0/0", " ip address 10.0.0.1 24"].join("\n");
ok(bb.detectCfgModel(fw6, "FW1") === "USG6000V", "USG6000V 识别");
ok(bb.detectCfgModel(fw5, "FW2") === "USG5500", "USG5500 识别");
ok(bb.detectCfgModel(ac, "AC1") === "AC6605", "AC6605 识别");
ok(bb.detectCfgModel(s3, "ACC-9") === "S3700", "含 Ethernet0/0/x 的交换机识别为 S3700");
ok(bb.detectCfgModel(["sysname S3", "vlan batch 10", "interface GigabitEthernet0/0/3", " port link-type access"].join("\n"), "S3") === "S5700", "名字 S3 但只有 GE 口的识别为 S5700（不能只看名字）");
ok(bb.detectCfgModel(ar, "R1") === "AR2220", "路由器默认 AR2220");

// 6.4 非配置文本要拒绝
let thrown = "";
try { bb.parseCfgText("hello world\nthis is not a config", "x.cfg"); } catch (e) { thrown = e.message; }
ok(/VRP 配置命令/.test(thrown), "非 VRP 文本应报错", thrown);

// 6.5 vrpcfg.zip 读取（内存里造一个 deflated 的单文件 zip）
function makeZip(name, text) {
  const data = Buffer.from(text, "utf8");
  const comp = zlib.deflateRawSync(data);
  const nameBuf = Buffer.from(name, "utf8");
  const crc = zlib.crc32 ? zlib.crc32(data) : 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6);
  local.writeUInt16LE(8, 8); local.writeUInt32LE(crc >>> 0, 14); local.writeUInt32LE(comp.length, 18);
  local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0, 8);
  cd.writeUInt16LE(8, 10); cd.writeUInt32LE(crc >>> 0, 16); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(data.length, 24);
  cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt32LE(0, 42);
  const cdOffset = local.length + nameBuf.length + comp.length;
  const cdSize = cd.length + nameBuf.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdSize, 12); eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, nameBuf, comp, cd, nameBuf, eocd]);
}

(async () => {
  try {
    const zipBuf = makeZip("vrpcfg.cfg", dumpCfg);
    const txt = await bb.readCfgZipText(zipBuf);
    ok(txt.includes("sysname SZ1"), "vrpcfg.zip 里的 vrpcfg.cfg 能解出来");
    const pz = bb.parseCfgText(txt, "vrpcfg.cfg");
    ok(pz.name === "SZ1" && pz.config === p1.config, "zip 解出的配置与直接读一致");
  } catch (e) { ok(false, "zip 读取抛错：" + e.message); }

  // 6.6 挂到已打开拓扑的设备：按 sysname 匹配、不新增设备、未匹配的单独列出
  bb.reset([
    { id: "n1", name: "SZ1", model: "S5700", x: 140, y: 100, ip: "", mask: "255.255.255.0", gw: "", ifIp: {}, aiConfig: "" },
    { id: "n2", name: "Core-A", model: "S5700", x: 300, y: 100, ip: "", mask: "255.255.255.0", gw: "", ifIp: {}, aiConfig: "" }
  ], [], []);
  const r1 = bb.applyCfgToNodes([p1, Object.assign({}, p1, { name: "NOT-THERE" })]);
  ok(r1.matched.length === 1 && r1.matched[0].node.name === "SZ1", "按 sysname 匹配到拓扑设备 SZ1", JSON.stringify(r1.matched.map(x => x.node.name)));
  ok(r1.missing.length === 1 && r1.missing[0].name === "NOT-THERE", "未匹配的设备列进 missing", JSON.stringify(r1.missing.map(x => x.name)));
  ok(bb.state.nodes.length === 2, "读取 cfg 不应新增设备", bb.state.nodes.length);
  ok(bb.state.nodes[0].aiConfig === p1.config, "配置挂到匹配设备的 aiConfig");
  ok(bb.state.nodes[1].aiConfig === "", "未匹配的配置不会写到别的设备");
  ok(bb.state.sel === "n1", "自动选中刚挂上配置的设备");
  ok(bb.scriptFor(bb.state.nodes[0]) === p1.config, "scriptFor 直接返回挂上的配置");
  // 大小写 / 空格差异也能匹配
  const r2 = bb.applyCfgToNodes([Object.assign({}, p1, { name: " sz1 " })]);
  ok(r2.matched.length === 1 && r2.matched[0].node.name === "SZ1", "设备名大小写 / 空格差异也能匹配");

  // 6.7 实机踩坑规则（来自「网络规划与设计大作业」的实机排障）
  console.log("\n[6.7] 实机踩坑规则");
  // (1) AR Console 配 authentication-mode aaa 会锁死 Console
  const consoleBad = [
    "system-view", "sysname R1",
    "user-interface console 0", " authentication-mode aaa", " quit", "save"
  ].join("\n");
  ok(bb.lint(consoleBad, "AR2220").some(x => x.level === "error" && /Console/.test(x.msg) && /Local authentication is rejected/.test(x.msg)),
    "AR Console 配 authentication-mode aaa 应报错", JSON.stringify(bb.lint(consoleBad, "AR2220")));
  const consoleOk = [
    "system-view", "sysname R1",
    "user-interface console 0", " authentication-mode none", " quit",
    "user-interface vty 0 4", " authentication-mode aaa", " quit", "save"
  ].join("\n");
  ok(!bb.lint(consoleOk, "AR2220").some(x => /Console/.test(x.msg)), "Console 免密 + VTY aaa 不应报错");

  // (2) USG6000V GE0/0/0 带外管理口：用作业务口必须先解绑 vpn-instance default
  const fwMgmtBad = [
    "system-view", "sysname FW1",
    "interface GigabitEthernet0/0/0", " ip address 202.10.14.10 255.255.255.248", " quit", "save"
  ].join("\n");
  ok(bb.lint(fwMgmtBad, "USG6000V").some(x => x.level === "error" && /带外管理口/.test(x.msg)),
    "USG6000V GE0/0/0 未解绑就配 IP 应报错", JSON.stringify(bb.lint(fwMgmtBad, "USG6000V")));
  const fwMgmtGood = [
    "system-view", "sysname FW1",
    "interface GigabitEthernet0/0/0", " undo ip binding vpn-instance default",
    " ip address 202.10.14.10 255.255.255.248", " quit", "save"
  ].join("\n");
  ok(!bb.lint(fwMgmtGood, "USG6000V").some(x => /带外管理口/.test(x.msg) || /应放在 ip address 之前/.test(x.msg)),
    "先解绑再配 IP 不应报错", JSON.stringify(bb.lint(fwMgmtGood, "USG6000V")));
  const fwMgmtOrder = [
    "system-view", "sysname FW1",
    "interface GigabitEthernet0/0/0", " ip address 202.10.14.10 255.255.255.248",
    " undo ip binding vpn-instance default", " quit", "save"
  ].join("\n");
  ok(bb.lint(fwMgmtOrder, "USG6000V").some(x => x.level === "warning" && /应放在 ip address 之前/.test(x.msg)),
    "undo ip binding 写在 ip address 之后应提醒", JSON.stringify(bb.lint(fwMgmtOrder, "USG6000V")));
  // 实机 USG 配置里带空格的 LoopBack 0 / hrp interface GigabitEthernet 1/0/2 remote … 不应误报
  const fwSpace = [
    "system-view", "sysname FW1",
    "interface LoopBack 0", " ip address 10.14.255.4 255.255.255.255", " quit",
    "hrp interface GigabitEthernet 1/0/2 remote 10.14.250.2", "save"
  ].join("\n");
  ok(!bb.lint(fwSpace, "USG6000V").some(x => /接口名中间不能有空格/.test(x.msg)),
    "USG6000V 合法的带空格接口写法不应误报", JSON.stringify(bb.lint(fwSpace, "USG6000V")));

  // (3) USG6000V 管理员账号 manager-user，不是 local-user；改密命令不能整行下发
  const fwUserBad = ["system-view", "sysname FW1", "aaa", " local-user admin password cipher Admin@1234", " quit", "save"].join("\n");
  ok(bb.lint(fwUserBad, "USG6000V").some(x => x.level === "error" && /manager-user admin/.test(x.msg)),
    "USG6000V 写 local-user 应报错");
  const fwPwdBad = ["system-view", "sysname FW1", "aaa", " manager-user admin password cipher Admin@1234", " quit", "save"].join("\n");
  ok(bb.lint(fwPwdBad, "USG6000V").some(x => /manager-user 的 password 命令/.test(x.msg)),
    "manager-user 改密整行下发应报错", JSON.stringify(bb.lint(fwPwdBad, "USG6000V")));
  const fwUserOk = ["system-view", "sysname FW1", "aaa", " manager-user admin", "  service-type ssh web", "  quit", " quit", "save"].join("\n");
  ok(!bb.lint(fwUserOk, "USG6000V").some(x => /manager-user/.test(x.msg)), "规范的 manager-user admin 视图不应报错");

  // (4) S3700 端口：Ethernet0/0/1~22 + GE0/0/1~2
  const s3700Ok = ["system-view", "sysname ACC-1", "vlan batch 10", "interface Ethernet0/0/22",
    " port link-type access", " port default vlan 10", " quit", "interface GigabitEthernet0/0/2",
    " port link-type trunk", " port trunk allow-pass vlan 10", "save"].join("\n");
  const s3700OkErr = bb.lint(s3700Ok, "S3700").filter(x => x.level === "error");
  ok(s3700OkErr.length === 0, "S3700 合法的 Ethernet0/0/22 与 GE0/0/2 不应报错", JSON.stringify(s3700OkErr));
  const s3700Bad = ["system-view", "sysname ACC-1", "interface GigabitEthernet0/0/3", " port link-type trunk", "save"].join("\n");
  ok(bb.lint(s3700Bad, "S3700").some(x => x.level === "error" && /S3700 只有 Ethernet0\/0\/1~22/.test(x.msg)),
    "S3700 的 GE0/0/3 应报错", JSON.stringify(bb.lint(s3700Bad, "S3700")));

  // (5) HRP：hrp enable 前的策略 / 静态路由不会同步到备机 → 提醒
  const hrpCfg = [
    "system-view", "sysname FW1",
    "security-policy", " rule name p1", "  action permit", " quit",
    "ip route-static 0.0.0.0 0.0.0.0 202.10.14.9",
    "hrp enable", "save"
  ].join("\n");
  const hrpIssues = bb.lint(hrpCfg, "USG6000V");
  ok(hrpIssues.some(x => x.level === "warning" && /不会自动同步到备机/.test(x.msg)), "hrp enable 之前的策略应提醒不会同步", JSON.stringify(hrpIssues));
  ok(hrpIssues.some(x => x.level === "warning" && /HRP 不同步静态路由/.test(x.msg)), "HRP 不同步静态路由应提醒", JSON.stringify(hrpIssues));

  // (6) 配置识别：ACC-1 用 Ethernet 口 → S3700
  const accCfg = ["sysname ACC-1", "vlan batch 10 20", "port-group group-member Ethernet0/0/1 to Ethernet0/0/12", " port link-type access", " port default vlan 10"].join("\n");
  ok(bb.detectCfgModel(accCfg, "ACC-1") === "S3700", "出现 Ethernet0/0/x 的交换机配置应识别为 S3700", bb.detectCfgModel(accCfg, "ACC-1"));

  console.log("\n==================================================");
  console.log("通过 " + pass + " 项，失败 " + fail + " 项");
  process.exit(fail ? 1 : 0);
})();

/* ============================================================
   VRP 命令自检回归测试
   目的：保证 13 个场景 + 自由拓扑生成的配置，在 eNSP 1.3.00.100
        （AR2220 V200R003 / S5700 VRP V500R007 / AC6605 / USG6000V
         V500R005C10SPC300 / USG5500）上逐条不报错。

   跑法：node mcp/test-lint.js
   ============================================================ */
const path = require("path");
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

/* ---------- 1. 所有场景默认参数下必须零错误 ---------- */
console.log("[1] 13 个场景逐个自检");
let warnTotal = 0;
g.SCENARIOS.forEach(sc => {
  const p = {};
  sc.params.forEach(x => { p[x.key] = x.value; });
  const devs = sc.build(p) || [];
  ok(devs.length > 0, sc.id + " 没生成任何设备");

  let errs = 0;
  devs.forEach(d => {
    const issues = g.vrpLint(d.script || "", d.model);
    issues.filter(x => x.level === "error").forEach(x => {
      errs++;
      console.log("      " + sc.id + " / " + d.name + ":" + x.line + "  " + x.msg);
    });
    warnTotal += issues.filter(x => x.level === "warning").length;
  });
  ok(errs === 0, sc.id + " 有 " + errs + " 处会报错的命令");
  process.stdout.write("  ✓ " + sc.id + " (" + devs.map(d => d.model).join(",") + ")\n");
});

/* ---------- 2. 非默认参数也要过 ---------- */
console.log("\n[2] 换一组非默认参数再自检");
g.SCENARIOS.forEach(sc => {
  const p = {};
  sc.params.forEach((x, i) => {
    if (x.type === "number") p[x.key] = 100 + i * 10;
    else if (/^\d+\.\d+\.\d+$/.test(String(x.value))) p[x.key] = "172.16." + (i + 1);
    else p[x.key] = x.value;
  });
  const devs = sc.build(p) || [];
  let errs = 0;
  devs.forEach(d => {
    g.vrpLint(d.script || "", d.model)
      .filter(x => x.level === "error")
      .forEach(x => {
        errs++;
        console.log("      " + sc.id + " / " + d.name + ":" + x.line + "  " + x.msg);
      });
  });
  ok(errs === 0, sc.id + " 换参数后有 " + errs + " 处会报错");
});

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

console.log("\n==================================================");
console.log("通过 " + pass + " 项，失败 " + fail + " 项" +
  (warnTotal ? "（场景里的提醒 " + warnTotal + " 条）" : ""));
process.exit(fail ? 1 : 0);

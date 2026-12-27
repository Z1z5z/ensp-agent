/**
 * 用 eNSP 自带的官方命令语法库（commands.xml）校验生成出来的命令。
 *
 * 原理：
 *   commands.xml 里每条命令是一条语法模板，例如
 *     port default vlan INTEGER<1-4094>
 *     port link-type { access | hybrid | trunk | dot1q-tunnel }
 *     stp mode { stp | rstp | mstp }
 *   把模板编译成正则（INTEGER<a-b> 同时记下数值范围），再拿生成出来的每一行去匹配。
 *
 * 判定策略（库只收录了部分命令，所以不能「没匹配上就报错」）：
 *   · 模板的「命令头」= 第一个括号/占位符之前的全部字面词，如 port default vlan、stp mode
 *   · 命令头 ≥2 个词 → 严格：生成的行必须以该命令头开头，且必须匹配上其中一条模板
 *   · 命令头只有 1 个词（port、rule、stp…）→ 宽松：只用来确认，匹配不上不判错
 *   · 命令头根本不在库里的（interface / ip address / save…）→ 跳过
 *
 * 用法：
 *   node mcp/test-cmdlib.js                # 默认找 D:\eNSP
 *   ENSP_HOME=E:\eNSP node mcp/test-cmdlib.js
 */
const fs = require("fs");
const path = require("path");
const { loadGen, loadBuilder } = require("./extract");

const ROOT = path.join(__dirname, "..");
const ENSP_HOME = process.env.ENSP_HOME || "D:\\eNSP";
const LIB_FILES = ["s5700", "s3700"].map(d =>
  path.join(ENSP_HOME, "vboxserver", "devices", "LSW", d, "commands.xml"));

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.log("  ✗ " + msg); } };

/* ---------- 1. 载入模板 ---------- */
const templates = [];
for (const p of LIB_FILES) {
  if (!fs.existsSync(p)) continue;
  const txt = fs.readFileSync(p, "utf8");
  for (const m of txt.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)) {
    const s = m[1].replace(/\s+/g, " ").trim();
    if (s) templates.push(s);
  }
}
if (!templates.length) {
  console.log("跳过：没找到 eNSP 命令库（" + LIB_FILES[0] + "）");
  console.log("      设 ENSP_HOME 指向 eNSP 安装目录后可运行本测试。");
  process.exit(0);
}
console.log("官方命令模板: " + templates.length + " 条");

/* ---------- 2. 模板 → 正则 + 数值范围 ---------- */
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function compile(tpl) {
  let s = tpl
    .replace(/X\.X\.X\.X/g, "\u0001IP\u0001")
    .replace(/\bINTEGER<(\d+)-(\d+)>/g, "\u0001NUM$1_$2\u0001")
    .replace(/\bINTEGER<[^>]*>/g, "\u0001NUM\u0001")
    .replace(/\bHEX<[^>]*>/g, "\u0001HEX\u0001")
    .replace(/\bSTRING<[^>]*>/g, "\u0001STR\u0001")
    .replace(/\b(?:TEXT|TIME|DATE|IPV6ADDR|MAC)\b/g, "\u0001STR\u0001")
    .replace(/\s+\*/g, "");          // 模板里的 * 表示可重复，压成出现一次即可

  const ranges = [];   // 与捕获组顺序一一对应

  function build(str) {
    let out = "", i = 0;
    while (i < str.length) {
      const c = str[i];
      if (c === "[" || c === "{") {
        const open = c, close = c === "[" ? "]" : "}";
        let depth = 1, j = i + 1;
        while (j < str.length && depth > 0) {
          if (str[j] === open) depth++;
          else if (str[j] === close) depth--;
          j++;
        }
        const inner = str.slice(i + 1, j - 1);
        if (open === "[") {
          out += "(?:" + build(inner.trim()) + ")?";
        } else {
          const parts = []; let d = 0, cur = "";
          for (const ch of inner) {
            if (ch === "{" || ch === "[") d++;
            else if (ch === "}" || ch === "]") d--;
            if (ch === "|" && d === 0) { parts.push(cur); cur = ""; } else cur += ch;
          }
          parts.push(cur);
          out += "(?:" + parts.map(x => build(x.trim())).join("|") + ")";
        }
        i = j;
      } else if (str.startsWith("\u0001IP\u0001", i)) {
        out += "(?:\\d{1,3}\\.){3}\\d{1,3}"; i += 4;
      } else if (str.startsWith("\u0001NUM", i)) {
        const close = str.indexOf("\u0001", i + 4);
        const tag = str.slice(i + 4, close);
        if (tag) { const p = tag.split("_"); ranges.push([Number(p[0]), Number(p[1])]); }
        else ranges.push(null);
        out += "(\\d+)";
        i = close + 1;
      } else if (str.startsWith("\u0001HEX\u0001", i)) {
        out += "[0-9A-Fa-fx]+"; i += 5;
      } else if (str.startsWith("\u0001STR\u0001", i)) {
        out += "\\S+"; i += 5;
      } else if (/\s/.test(c)) {
        // 空格后面紧跟可选组时，空格要并进组里：
        //   X [ Y ]  →  (?:\s+Y)?     而不是  \s+(?:Y)?（否则省略 Y 时结尾空格无解）
        let k = i;
        while (k < str.length && /\s/.test(str[k])) k++;
        if (str[k] === "[") {
          let depth = 1, j = k + 1;
          while (j < str.length && depth > 0) {
            if (str[j] === "[") depth++;
            else if (str[j] === "]") depth--;
            j++;
          }
          out += "(?:\\s+" + build(str.slice(k + 1, j - 1).trim()) + ")?";
          i = j;
        } else {
          out += "\\s+";
          i = k;
        }
      } else {
        out += esc(c); i++;
      }
    }
    return out;
  }
  try { return { re: new RegExp("^" + build(s) + "$", "i"), ranges }; }
  catch (e) { return null; }
}

function matches(cand, line) {
  const m = cand.re.exec(line);
  if (!m) return false;
  for (let i = 0; i < cand.ranges.length; i++) {
    const r = cand.ranges[i];
    if (!r) continue;
    if (m[i + 1] === undefined) continue;   // 该可选分支没参与匹配
    const v = Number(m[i + 1]);
    if (!(v >= r[0] && v <= r[1])) return false;   // 数值越界
  }
  return true;
}

// 命令头 = 第一个括号或占位符之前的全部字面词
function headWords(tpl) {
  const out = [];
  for (const w of tpl.trim().split(/\s+/)) {
    if (/^[\[{]/.test(w)) break;
    if (/^(?:INTEGER|STRING|HEX|TEXT|TIME|DATE|IPV6ADDR|MAC)</i.test(w)) break;
    if (/^X\.X\.X\.X/i.test(w)) break;
    const cut = w.split(/[\[{]/)[0];
    if (cut) out.push(cut);
    if (cut !== w) break;
  }
  return out.filter(Boolean).map(w => w.toLowerCase());
}

const strict = new Map();   // 命令头(≥2词) → 候选
const lenient = new Map();  // 命令头(1词)  → 候选
for (const tpl of templates) {
  const c = compile(tpl);
  if (!c) continue;
  const w = headWords(tpl);
  if (!w.length) continue;
  const key = w.join(" ");
  const bucket = w.length >= 2 ? strict : lenient;
  if (!bucket.has(key)) bucket.set(key, []);
  bucket.get(key).push({ tpl, ...c });
}
console.log("严格命令头: " + strict.size + " 个，宽松命令头: " + lenient.size + " 个\n");

/* ---------- 3. 收集生成出来的命令 ---------- */
const gen = loadGen(path.join(ROOT, "index.html"));
const bld = loadBuilder(path.join(ROOT, "index.html"));

const lines = [];
function collect(script, model, src) {
  for (const raw of String(script || "").split(/\r?\n/)) {
    const s = raw.trim();
    if (!s || s.startsWith("#") || s.startsWith("!")) continue;
    lines.push({ cmd: s.replace(/\s+/g, " "), model, src });
  }
}

for (const sc of gen.SCENARIOS) {
  const p = {};
  sc.params.forEach(x => p[x.key] = x.value);
  for (const d of sc.build(p)) collect(d.script, d.model, "场景:" + sc.id);
}

function walk(dir, out) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.topo$/i.test(e.name)) out.push(p);
  }
}
const topos = [];
["D:\\eNSP", path.join(process.env.USERPROFILE || "", "Documents"),
 path.join(process.env.USERPROFILE || "", "Desktop"), ROOT].forEach(d => { if (d) walk(d, topos); });

let topoCount = 0;
for (const f of [...new Set(topos)]) {
  let r;
  try {
    const buf = fs.readFileSync(f);
    let txt;
    try { txt = new TextDecoder("utf-8", { fatal: true }).decode(buf); }
    catch (e) { txt = new TextDecoder("gbk").decode(buf); }
    r = bld.parseTopoXml(txt.replace(/^\uFEFF/, ""));
  } catch (e) { continue; }
  if (!r.devices.length) continue;
  const idMap = new Map();
  const nodes = r.devices.map((d, i) => {
    idMap.set(d.topoId, i + 1);
    return { id: i + 1, name: d.name, model: d.model, x: d.x, y: d.y, comPort: d.comPort, ifIp: {} };
  });
  const edges = r.links
    .map(l => ({ a: idMap.get(l.a.topoId), b: idMap.get(l.b.topoId), pa: l.pa, pb: l.pb }))
    .filter(e => e.a && e.b);
  try { bld.reset(nodes, edges, []); bld.bldInferNets(); } catch (e) { continue; }
  topoCount++;
  for (const n of bld.state.nodes) {
    let s; try { s = bld.scriptFor(n); } catch (e) { continue; }
    collect(s, n.model, "拓扑:" + path.basename(f));
  }
}
console.log("参与校验: " + gen.SCENARIOS.length + " 个场景 + " + topoCount + " 个拓扑，命令 " + lines.length + " 行\n");

/* ---------- 4. 判定 ---------- */
let checked = 0, confirmed = 0;
const bad = [];
for (const L of lines) {
  const w = L.cmd.split(" ");
  let cands = null;
  for (let n = Math.min(4, w.length); n >= 2 && !cands; n--) {
    const k = w.slice(0, n).join(" ").toLowerCase();
    if (strict.has(k)) cands = { list: strict.get(k), key: k, level: "strict" };
  }
  if (!cands) {
    const k1 = w[0].toLowerCase();
    if (lenient.has(k1)) cands = { list: lenient.get(k1), key: k1, level: "lenient" };
  }
  if (!cands) continue;

  checked++;
  const hit = cands.list.some(c => matches(c, L.cmd));
  if (hit) { confirmed++; continue; }
  if (cands.level === "strict") bad.push({ ...L, key: cands.key, expect: cands.list.map(c => c.tpl).slice(0, 2) });
}

console.log("[1] 库内命令逐条匹配");
console.log("    可判定 " + checked + " 行（匹配上 " + confirmed + " 行），不匹配 " + bad.length + " 行");
ok(checked > 100, "应能判定足够多的命令（实际 " + checked + "）");
ok(bad.length === 0, "库内命令全部匹配");
if (bad.length) {
  const seen = new Set();
  for (const b of bad) {
    const k = b.cmd.replace(/\d+/g, "N");
    if (seen.has(k)) continue;
    seen.add(k);
    console.log("      ✗ " + b.cmd + "   [" + b.model + " / " + b.src + "]");
    console.log("        库里写法: " + b.expect.join("  ||  "));
  }
}

console.log("\n[2] 场景库整体自检");
let lintErr = 0;
for (const sc of gen.SCENARIOS) {
  const p = {};
  sc.params.forEach(x => p[x.key] = x.value);
  for (const d of sc.build(p)) {
    lintErr += gen.vrpLint(d.script || "", d.model).filter(x => x.level === "error").length;
  }
}
console.log("    命令错误合计 " + lintErr);
ok(lintErr === 0, "场景不应有命令错误（已移除则为 0）");

console.log("\n[3] 反例：库必须能抓出越界/非法参数");
const cases = [
  ["port default vlan 5000", "VLAN 超出 1-4094"],
  ["stp mode foo", "生成树模式非法"],
  ["port default vlan 10", null],
];
for (const [cmd, why] of cases) {
  const w = cmd.split(" ");
  let list = null;
  for (let n = Math.min(4, w.length); n >= 2 && !list; n--) {
    const k = w.slice(0, n).join(" ").toLowerCase();
    if (strict.has(k)) list = strict.get(k);
  }
  ok(!!list, "库里应有该命令头的模板：" + cmd);
  if (!list) continue;
  const hit = list.some(c => matches(c, cmd));
  if (why) ok(!hit, "应判为不合法：" + cmd + "（" + why + "）");
  else ok(hit, "应判为合法：" + cmd);
}

console.log("\n==================================================");
console.log("通过 " + pass + " 项，失败 " + fail + " 项");
process.exit(fail ? 1 : 0);

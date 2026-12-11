#!/usr/bin/env node
/**
 * eNSP Script Writer —— MCP 服务（stdio 传输，零依赖）
 *
 * 复用上一级 index.html 里的生成器逻辑（只读，不修改网页项目），
 * 把「场景脚本 / topo 文件 / 自由拓扑 / 设备执行」暴露成 MCP 工具，
 * 供 WorkBuddy、Claude Desktop 等支持 MCP 的客户端直接调用。
 *
 * 启动：node mcp/server.js
 */
const path = require("path");
const fs = require("fs");
const net = require("net");
const { loadGen, loadBuilder } = require("./extract");

const ROOT = path.join(__dirname, "..");
const HTML = path.join(ROOT, "index.html");
const OUT_DIR = path.join(ROOT, "out");

const SERVER_NAME = "ensp-script-writer";
const SERVER_VERSION = "1.0.0";
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];

/* ============================================================
   延迟加载：只有真正用到时才解析 index.html
   ============================================================ */
let _gen = null;
let _bld = null;
function gen() {
  if (!_gen) _gen = loadGen(HTML);
  return _gen;
}
function bld() {
  if (!_bld) _bld = loadBuilder(HTML);
  return _bld;
}

function ensureOut() {
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });
  return OUT_DIR;
}

function safeName(s) {
  return String(s || "topo").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 60);
}

function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, "0");
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" +
    p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

/* ============================================================
   telnet 会话（连 eNSP 设备的 console 端口）
   ============================================================ */
const CMD_TIMEOUT = 12000;

class DeviceSession {
  constructor(port) {
    this.port = port;
    this.sock = null;
    this.buf = "";
    this.connected = false;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const sock = net.connect({ host: "127.0.0.1", port: this.port });
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error("连接超时，设备可能没启动（端口 " + this.port + "）"));
      }, 8000);

      sock.once("connect", () => {
        clearTimeout(timer);
        this.sock = sock;
        this.connected = true;
        sock.setNoDelay(true);
        sock.on("data", d => { this.buf += d.toString("utf8"); });
        sock.on("close", () => { this.connected = false; });
        sock.on("error", () => { this.connected = false; });
        resolve();
      });
      sock.once("error", e => {
        clearTimeout(timer);
        reject(new Error(e.code === "ECONNREFUSED"
          ? "端口 " + this.port + " 没有监听，设备未启动或端口不对"
          : e.message));
      });
    });
  }

  close() {
    if (this.sock) { try { this.sock.destroy(); } catch (e) {} }
    this.connected = false;
  }

  waitPrompt(timeout) {
    const start = Date.now();
    return new Promise(resolve => {
      const tick = () => {
        if (/----\s*More\s*----/.test(this.buf)) {
          this.sock.write(" ");
          this.buf = this.buf.replace(/----\s*More\s*----/g, "");
        }
        if (/[<\[]([^<>\[\]]*)[>\]]\s*$/.test(this.buf)) return resolve(true);
        if (Date.now() - start > timeout) return resolve(false);
        setTimeout(tick, 50);
      };
      tick();
    });
  }

  async exec(cmd) {
    if (!this.connected) throw new Error("设备未连接");
    this.buf = "";
    this.sock.write(cmd + "\r\n");
    let ok = await this.waitPrompt(CMD_TIMEOUT);

    // 交互式确认（save 会问 [Y/N]）
    if (/\[Y\/N\]|\(y\/n\)|Are you sure/i.test(this.buf)) {
      this.buf = "";
      this.sock.write("y\r\n");
      ok = await this.waitPrompt(CMD_TIMEOUT);
    }
    return { text: this.buf, complete: ok };
  }
}

function probe(port, timeout = 320) {
  return new Promise(resolve => {
    const s = net.connect({ host: "127.0.0.1", port });
    const done = v => { try { s.destroy(); } catch (e) {} resolve(v); };
    const t = setTimeout(() => done(false), timeout);
    s.once("connect", () => { clearTimeout(t); done(true); });
    s.once("error", () => { clearTimeout(t); done(false); });
  });
}

async function scanPorts(from = 2000, to = 2099) {
  const ports = [];
  for (let p = from; p <= to; p++) ports.push(p);
  const found = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < ports.length) {
      const p = ports[cursor++];
      if (await probe(p)) found.push(p);
    }
  };
  await Promise.all(Array.from({ length: 24 }, worker));
  return found.sort((a, b) => a - b);
}

/* 从生成过的 .topo 里反查设备 console 端口 */
function portFromTopo(topoFile, deviceName) {
  const xml = fs.readFileSync(topoFile, "utf8");
  const re = /<dev\b[^>]*>/g;
  let m;
  while ((m = re.exec(xml))) {
    const tag = m[0];
    const name = (tag.match(/\bname="([^"]*)"/) || [])[1];
    const cp = (tag.match(/\bcom_port="(\d+)"/) || [])[1];
    if (name === deviceName) return Number(cp) || 0;
  }
  return 0;
}

/* ============================================================
   参数归一化
   ============================================================ */
function scenarioById(id) {
  const list = gen().SCENARIOS;
  const s = list.find(x => x.id === id) || list.find(x => x.name === id);
  if (!s) {
    throw new Error("没有这个场景：" + id + "。可选：" + list.map(x => x.id).join(", "));
  }
  return s;
}

/**
 * 场景里的设备用 script 字段，AI 生成的方案用 config 字段，这里统一取一次
 */
function devScript(dev, params) {
  const raw = typeof dev.script === "function" ? dev.script(params)
    : typeof dev.config === "function" ? dev.config(params)
    : (dev.script != null ? dev.script : dev.config);
  return raw == null ? "" : String(raw);
}

/**
 * 对自动生成的配置做一层清理（只在 MCP 侧处理，不改网页项目）：
 * 1. 终端设备（PC/Server/Client/STA）没有命令行，不该出现 system-view / sysname
 * 2. vlan 1 是默认 VLAN，port default vlan 1 属于噪音
 */
function normalizeConfig(model, cfg) {
  if (!cfg) return cfg;
  const b = bld();
  const isTerm = b.isTermModel(model) && model !== "AP4030";

  let lines = String(cfg).split("\n");

  if (isTerm) {
    // 去掉前两行 system-view / sysname XXX，只留说明
    lines = lines.filter(l => !/^system-view$/.test(l.trim()) && !/^sysname\s+\S+$/.test(l.trim()));
  } else {
    // vlan 1 是默认值，成对去掉
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (t === "port link-type access" &&
          lines[i + 1] && lines[i + 1].trim() === "port default vlan 1") {
        i++;  // 两行一起跳过
        continue;
      }
      out.push(lines[i]);
    }
    lines = out;

    // 交换机把端口划进 VLAN，就必须先有 vlan batch，否则 VLAN 不存在
    if (b.isSwModel(model) && model !== "Hub") {
      const tidyBatch = l => {
        const m = /^(\s*)vlan\s+batch\s+(.+)$/.exec(l);
        if (!m) return l;
        // VLAN 1 是默认 VLAN，写进 batch 属于多余（部分版本还会报错）
        const keep = m[2].split(/\s+/).filter(v => /^\d+$/.test(v) && v !== "1");
        return keep.length ? m[1] + "vlan batch " + keep.sort((x, y) => x - y).join(" ") : null;
      };

      lines = lines.map(tidyBatch).filter(l => l !== null);

      const declared = new Set();
      lines.forEach(l => {
        const m = /^\s*vlan\s+batch\s+(.+)$/.exec(l);
        if (m) m[1].split(/\s+/).forEach(v => { if (/^\d+$/.test(v)) declared.add(v); });
      });
      const used = new Set();
      lines.forEach(l => {
        const m = /^\s*port\s+default\s+vlan\s+(\d+)/.exec(l);
        if (m && m[1] !== "1") used.add(m[1]);
      });
      const need = [...used].filter(v => !declared.has(v)).sort((x, y) => x - y);
      if (need.length) {
        const batchLine = "vlan batch " + need.join(" ");
        const at = lines.findIndex(l => /^\s*sysname\s+\S+/.test(l));
        if (at >= 0) lines.splice(at + 1, 0, "", batchLine);
        else lines.unshift(batchLine, "");
      }
    }
  }

  // 压缩连续空行
  const res = [];
  for (const l of lines) {
    if (!l.trim() && res.length && !res[res.length - 1].trim()) continue;
    res.push(l);
  }
  return res.join("\n").trim();
}

function buildParams(scenario, params) {
  const p = {};
  (scenario.params || []).forEach(x => { p[x.key] = x.value; });
  if (params && typeof params === "object") {
    Object.keys(params).forEach(k => {
      if (params[k] !== undefined && params[k] !== null) p[k] = params[k];
    });
  }
  return p;
}

function topoFor(scenario, p) {
  const t = gen().TOPO_MAP[scenario.id];
  if (!t) throw new Error("场景 " + scenario.id + " 没有配 topo 布局");
  return typeof t === "function" ? t(p) : t;
}

/* ============================================================
   工具实现
   ============================================================ */

/* 1. 列出内置场景 */
function toolListScenarios(args) {
  const list = gen().SCENARIOS;
  const out = list.map(s => ({
    id: s.id,
    name: s.name,
    desc: s.desc || "",
    tags: s.tags || [],
    params: (s.params || []).map(x => ({
      key: x.key, label: x.label || x.key, value: x.value, type: x.type || "text"
    }))
  }));

  const kw = (args && args.keyword || "").toLowerCase().trim();
  const filtered = kw
    ? out.filter(s => (s.id + " " + s.name + " " + s.desc + " " + (s.tags || []).join(" "))
        .toLowerCase().includes(kw))
    : out;

  const lines = ["共 " + filtered.length + " 个场景：" + (kw ? "（关键词 " + kw + "）" : "")];
  filtered.forEach(s => {
    lines.push("");
    lines.push("● " + s.name + "  [" + s.id + "]");
    if (s.desc) lines.push("   " + s.desc);
    if (s.params.length) {
      lines.push("   参数：" + s.params.map(x => x.key + "=" + x.value).join("  "));
    }
  });
  return lines.join("\n");
}

/* 2. 单个场景详情（含设备清单 + 脚本） */
function toolGetScenario(args) {
  const s = scenarioById(args.id);
  const p = buildParams(s, args.params);
  const devs = s.build(p) || [];
  const lines = [];
  lines.push("# " + s.name + "  [" + s.id + "]");
  if (s.desc) lines.push(s.desc);
  lines.push("");
  lines.push("参数：");
  (s.params || []).forEach(x => {
    lines.push("  " + x.key + " = " + p[x.key] + (x.label ? "   (" + x.label + ")" : ""));
  });
  lines.push("");
  lines.push("设备（" + devs.length + " 台）：");
  devs.forEach(d => {
    lines.push("  " + d.name + "  " + d.model +
      (d.opt && d.opt.ip ? "   " + d.opt.ip + "/" + (d.opt.mask || "") : ""));
  });
  if (args.with_script) {
    lines.push("");
    lines.push("配置脚本：");
    devs.forEach(d => {
      lines.push("");
      lines.push("========== " + d.name + " (" + d.model + ") ==========");
      lines.push(normalizeConfig(d.model, devScript(d, p)) || "# 无配置");
    });
  }
  return lines.join("\n");
}

/* 3. 设备型号目录 */
function toolListDevices() {
  const g = gen();
  const b = bld();
  const lines = ["eNSP 支持的设备型号（" + Object.keys(g.DEVICE_PROFILE).length + " 种）："];
  Object.keys(g.DEVICE_PROFILE).forEach(m => {
    const prof = g.DEVICE_PROFILE[m];
    const ports = b.ports(m);
    const kind = b.isL3Model(m) ? "三层" : (b.isSwModel(m) ? "二层" : "终端");
    lines.push("");
    lines.push("● " + m + "   [" + kind + "]" +
      (prof.com ? "   console 可管理" : "   无命令行"));
    lines.push("   端口(" + ports.length + ")：" + (ports.length ? ports.join(" ") : "无"));
  });
  return lines.join("\n");
}

/* 4. 生成场景配置脚本 */
function toolGenerateConfig(args) {
  const s = scenarioById(args.scenario);
  const p = buildParams(s, args.params);
  const devs = s.build(p) || [];
  const want = args.device;
  const picked = want ? devs.filter(d => d.name === want) : devs;
  if (want && !picked.length) {
    throw new Error("场景里没有设备 " + want + "，实际有：" + devs.map(d => d.name).join(", "));
  }

  const chunks = [];
  chunks.push("# " + s.name + "  [" + s.id + "]");
  chunks.push("# 参数：" + Object.keys(p).map(k => k + "=" + p[k]).join("  "));
  chunks.push("# 共 " + picked.length + " 台设备");

  const lint = [];
  picked.forEach(d => {
    const cfg = normalizeConfig(d.model, devScript(d, p)) || "";
    // 自检跑在最终下发的文本上，而不是模板原文
    if (cfg && typeof gen().vrpLint === "function") {
      gen().vrpLint(cfg, d.model).forEach(x =>
        lint.push({ dev: d.name, model: d.model, line: x.line, level: x.level, msg: x.msg })
      );
    }
    chunks.push("");
    chunks.push("/* ==================== " + d.name + " (" + d.model + ") ==================== */");
    chunks.push(cfg || "# 该设备无需配置");
  });

  if (lint.length) {
    chunks.push("");
    chunks.push("/* ==================== 命令自检 ==================== */");
    lint.forEach(x => {
      chunks.push("[" + (x.level === "error" ? "错误" : "提醒") + "] " +
        x.dev + "(" + x.model + ") 第 " + x.line + " 行：" + x.msg);
    });
  } else {
    chunks.push("");
    chunks.push("/* 命令自检：全部通过（对照 eNSP 1.3.00.100 / VRP V500R007 语法） */");
  }

  const text = chunks.join("\n");

  let saved = null;
  if (args.save_to_file !== false) {
    const dir = ensureOut();
    saved = path.join(dir, safeName(args.scenario) + "-" + stamp() + ".txt");
    fs.writeFileSync(saved, text, "utf8");
  }
  return { text, saved, lint };
}

/* 5. 生成 .topo 文件 */
function toolGenerateTopo(args) {
  const s = scenarioById(args.scenario);
  const p = buildParams(s, args.params);
  const topo = topoFor(s, p);
  const xml = gen().generateTopoData(topo);
  if (!xml) throw new Error("topo 生成失败，场景布局为空");

  const dir = ensureOut();
  const file = path.join(dir, safeName(args.file_name || args.scenario) + "-" + stamp() + ".topo");
  // eNSP 认 UTF-8 无 BOM + CRLF
  const body = xml.replace(/\r?\n/g, "\r\n");
  fs.writeFileSync(file, body, "utf8");

  const devCount = (xml.match(/<dev /g) || []).length;
  const linkCount = (xml.match(/<line /g) || []).length;

  const lines = [];
  lines.push("# " + s.name + "  [" + s.id + "]");
  lines.push("");
  lines.push("已生成 .topo：" + file);
  lines.push("设备 " + devCount + " 台，链路 " + linkCount + " 条，" +
    Buffer.byteLength(body, "utf8") + " 字节");
  lines.push("");
  lines.push("设备清单：");
  (topo.devs || []).forEach(d => {
    const opt = d[4] || {};
    lines.push("  " + String(d[0]).padEnd(8) + String(d[1]).padEnd(10) +
      (opt.ip ? opt.ip + "/" + (opt.mask || "255.255.255.0") : ""));
  });
  lines.push("");
  lines.push("用法：eNSP →「文件」→「打开」这个 .topo，设备会自动摆好并连线，");
  lines.push("开机后 PC 的 IP 已经在启动参数里了。");

  return { text: lines.join("\n"), file };
}

/* 6. 自由拓扑：自定义设备 + 连线 -> 配置 + topo */
function toolBuildTopology(args) {
  const b = bld();
  const g = gen();

  const devList = Array.isArray(args.devices) ? args.devices : [];
  if (!devList.length) throw new Error("devices 不能为空，至少给一台设备");

  // 型号校验
  devList.forEach(d => {
    if (!g.DEVICE_PROFILE[d.model]) {
      throw new Error("不认识的型号：" + d.model + "，可用：" +
        Object.keys(g.DEVICE_PROFILE).join(", "));
    }
  });

  // 名称去重
  const seen = new Set();
  devList.forEach((d, i) => {
    if (!d.name) d.name = d.model + (i + 1);
    let base = d.name, n = 2;
    while (seen.has(d.name)) d.name = base + "_" + (n++);
    seen.add(d.name);
  });

  const byName = {};
  devList.forEach(d => { byName[d.name] = d; });

  // 节点：自动排版（未给坐标时按网格摆）
  const nodes = devList.map((d, i) => {
    const cols = Math.max(1, Math.ceil(Math.sqrt(devList.length)));
    const col = i % cols, row = Math.floor(i / cols);
    return {
      id: "n" + (i + 1),
      seq: i + 1,
      name: d.name,
      model: d.model,
      x: d.x != null ? d.x : 160 + col * 210,
      y: d.y != null ? d.y : 90 + row * 150,
      ip: d.ip || "",
      mask: d.mask || "255.255.255.0",
      gw: d.gw || "",
      ifIp: d.if_ip || {},
      aiConfig: d.config || ""
    };
  });
  const nodeByName = {};
  nodes.forEach(n => { nodeByName[n.name] = n; });

  // 网段：给了 cidr 就建网段，否则按索引自动建
  const netDefs = Array.isArray(args.nets) ? args.nets : [];
  const nets = netDefs.map((n, i) => ({
    id: n.id || ("net" + (i + 1)),
    cidr: n.cidr || b.nextCidr(),
    vlan: n.vlan != null ? String(n.vlan) : ""
  }));

  // 连线
  const linkList = Array.isArray(args.links) ? args.links : [];
  const edges = [];
  linkList.forEach((l, i) => {
    const a = nodeByName[l.a || l.from];
    const bb = nodeByName[l.b || l.to];
    if (!a || !bb) {
      throw new Error("连线第 " + (i + 1) + " 条引用了不存在的设备：" +
        (l.a || l.from) + " - " + (l.b || l.to));
    }
    edges.push({
      a: a.id,
      b: bb.id,
      pa: l.pa || l.a_port || "",
      pb: l.pb || l.b_port || "",
      net: l.net || ""
    });
  });

  // 端口自动分配：按节点顺序取空闲口
  const taken = {};
  edges.forEach(e => {
    const na = nodes.find(n => n.id === e.a);
    const nb = nodes.find(n => n.id === e.b);
    const pa = b.ports(na.model), pb = b.ports(nb.model);
    if (!e.pa) {
      const used = taken[na.id] || (taken[na.id] = new Set());
      const free = pa.find(p => !used.has(p));
      if (!free) throw new Error(na.name + " 没有空闲端口了（共 " + pa.length + " 个）");
      e.pa = free;
    }
    (taken[na.id] || (taken[na.id] = new Set())).add(e.pa);

    if (!e.pb) {
      const used = taken[nb.id] || (taken[nb.id] = new Set());
      const free = pb.find(p => !used.has(p));
      if (!free) throw new Error(nb.name + " 没有空闲端口了（共 " + pb.length + " 个）");
      e.pb = free;
    }
    (taken[nb.id] || (taken[nb.id] = new Set())).add(e.pb);
  });

  // 网段绑定：显式给了就用，否则每台交换机的所有链路并成一个网段（union-find）
  const parent = edges.map((_, i) => i);
  const find = i => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  };
  const union = (i, j) => { const a = find(i), c = find(j); if (a !== c) parent[a] = c; };

  const swEdgeIdx = {};
  edges.forEach((e, i) => {
    [e.a, e.b].forEach(nid => {
      const n = nodes.find(x => x.id === nid);
      if (n && b.isSwModel(n.model)) {
        (swEdgeIdx[nid] || (swEdgeIdx[nid] = [])).push(i);
      }
    });
  });
  Object.keys(swEdgeIdx).forEach(nid => {
    const idxs = swEdgeIdx[nid];
    for (let k = 1; k < idxs.length; k++) union(idxs[0], idxs[k]);
  });

  // 已经显式指定网段的边，作为种子
  const rootNet = {};
  edges.forEach((e, i) => {
    if (e.net) rootNet[find(i)] = e.net;
  });

  const autoNets = [];
  const groupIdx = {};
  edges.forEach((e, i) => {
    if (e.net) return;
    const r = find(i);
    if (rootNet[r]) { e.net = rootNet[r]; return; }
    if (!groupIdx[r]) {
      groupIdx[r] = "auto" + (autoNets.length + 1);
      autoNets.push({ id: groupIdx[r], cidr: "", vlan: "" });
    }
    e.net = groupIdx[r];
  });

  // 自动网段编号：从 192.168.10.0/24 起递增
  const allNets = nets.concat(autoNets);
  const usedCidr = new Set(nets.map(n => n.cidr));
  let seq = 1;
  autoNets.forEach(n => {
    for (let k = seq; k < 250; k++) {
      const cidr = "192.168." + (k * 10) + ".0/24";
      if (!usedCidr.has(cidr)) {
        n.cidr = cidr;
        usedCidr.add(cidr);
        seq = k + 1;
        break;
      }
    }
    if (!n.cidr) n.cidr = "192.168.250.0/24";
    // VLAN 按「网段序号 × 10」取，和网页端 IP 规划里的规则一致
    if (!n.vlan) n.vlan = String((allNets.indexOf(n) + 1) * 10);
  });

  b.reset(nodes, edges, allNets);
  // 把规划出的地址回填到终端设备上（PC/Server/Client/STA 的 IP 要写进 .topo 启动参数）
  b.applyIpPlan();

  // 输出配置
  const scripts = nodes.map(n => ({
    name: n.name,
    model: n.model,
    config: normalizeConfig(n.model, b.scriptFor(n))
  }));

  const topoData = b.topoData();
  const xml = b.genTopo(topoData);

  let topoFile = null;
  if (args.save_files !== false) {
    const dir = ensureOut();
    const tag = safeName(args.name || "custom") + "-" + stamp();
    topoFile = path.join(dir, tag + ".topo");
    fs.writeFileSync(topoFile, xml.replace(/\r?\n/g, "\r\n"), "utf8");
    const txt = scripts.map(s =>
      "/* ==================== " + s.name + " (" + s.model + ") ==================== */\n" + s.config
    ).join("\n\n");
    fs.writeFileSync(path.join(dir, tag + "-config.txt"), txt, "utf8");
  }

  // 汇总
  const lines = [];
  lines.push("# 自定义拓扑（" + nodes.length + " 台设备，" + edges.length + " 条链路）");
  lines.push("");
  lines.push("设备：");
  nodes.forEach(n => {
    lines.push("  " + n.name.padEnd(8) + n.model.padEnd(10) +
      "(" + Math.round(n.x) + "," + Math.round(n.y) + ")" +
      (n.ip ? "  " + n.ip : ""));
  });
  lines.push("");
  lines.push("连线：");
  edges.forEach(e => {
    const na = nodes.find(n => n.id === e.a);
    const nb = nodes.find(n => n.id === e.b);
    const net = allNets.find(x => x.id === e.net);
    lines.push("  " + na.name + " " + e.pa + "  <->  " + nb.name + " " + e.pb +
      (net ? "   [" + net.cidr + (net.vlan ? " vlan " + net.vlan : "") + "]" : ""));
  });
  lines.push("");
  lines.push("网段：");
  allNets.forEach(n => {
    lines.push("  " + n.id.padEnd(8) + n.cidr + (n.vlan ? "   vlan " + n.vlan : ""));
  });
  lines.push("");
  if (topoFile) {
    lines.push("文件：");
    lines.push("  topo   : " + topoFile);
    lines.push("  配置   : " + topoFile.replace(/\.topo$/, "-config.txt"));
    lines.push("");
  }
  lines.push("配置摘要（完整内容见文件，或用 device 参数单独取）：");
  scripts.forEach(s => {
    const body = s.config.split("\n").filter(l => l.trim() && !l.trim().startsWith("#"));
    // 全是注释（终端设备就是这样）时，直接把说明文字放出来
    const head = body.length ? body.slice(0, 6) : s.config.split("\n").filter(Boolean).slice(0, 4);
    lines.push("");
    lines.push("-- " + s.name + " (" + s.model + ") --");
    lines.push(head.join("\n") || "  # 无配置");
  });

  return {
    text: lines.join("\n"),
    topoFile,
    scripts,
    nets: allNets,
    devices: nodes.map(n => ({ name: n.name, model: n.model, x: n.x, y: n.y }))
  };
}

/* 7. 只做网段规划 */
function toolPlanSubnets(args) {
  const r = toolBuildTopology(Object.assign({}, args, { save_files: false }));
  const lines = ["# 网段规划结果", ""];
  lines.push("网段：");
  r.nets.forEach(n => {
    lines.push("  " + n.id.padEnd(8) + n.cidr.padEnd(20) + (n.vlan ? "vlan " + n.vlan : ""));
  });
  lines.push("");
  lines.push("接口地址：");
  const b = bld();
  const map = b.ifIpMap();
  const keys = Object.keys(map);
  if (!keys.length) lines.push("  （没有可分配的接口）");
  keys.forEach(k => {
    const [nid, port] = k.split("|");
    const node = b.state.nodes.find(n => n.id === nid);
    lines.push("  " + (node ? node.name : nid).padEnd(8) + port.padEnd(14) +
      map[k].ip + " " + map[k].mask);
  });
  return lines.join("\n");
}

/* 7.5 读取已有的 .topo，还原成拓扑并可选生成配置 */
function toolReadTopo(args) {
  const file = args.file || args.path;
  if (!file) throw new Error("需要给 file：.topo 文件的绝对路径");
  if (!fs.existsSync(file)) throw new Error("找不到文件：" + file);

  const b = bld();
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");

  let parsed;
  try {
    parsed = b.parseTopoXml(text);
  } catch (e) {
    throw new Error("解析失败：" + e.message);
  }

  const { devices, links, unknown } = parsed;
  if (!devices.length) {
    throw new Error("文件里没有可识别的设备" +
      (unknown.length ? "（型号不支持：" + [...new Set(unknown)].join(", ") + "）" : ""));
  }

  // 名字去重
  const seen = new Set();
  devices.forEach(d => {
    const base = d.name;
    let k = 2;
    while (seen.has(d.name)) d.name = base + "_" + (k++);
    seen.add(d.name);
  });

  const nodes = devices.map((d, i) => ({
    id: "n" + (i + 1),
    seq: i + 1,
    name: d.name,
    model: d.model,
    x: d.x, y: d.y,
    ip: d.ip || "",
    mask: d.mask || "255.255.255.0",
    gw: d.gw || "",
    ifIp: {},
    aiConfig: "",
    comPort: d.comPort || 0
  }));

  const nodeOf = {};
  devices.forEach((d, i) => { if (!nodeOf[d.topoId]) nodeOf[d.topoId] = nodes[i]; });

  const edges = [];
  links.forEach(l => {
    const a = nodeOf[l.a.topoId], bb = nodeOf[l.b.topoId];
    if (!a || !bb || a === bb) return;
    if (edges.some(e => e.a === a.id && e.pa === l.pa && e.b === bb.id && e.pb === l.pb)) return;
    edges.push({ a: a.id, pa: l.pa, b: bb.id, pb: l.pb, net: "" });
  });

  b.reset(nodes, edges, []);
  const netCount = b.bldInferNets();

  const lines = [];
  lines.push("# 读取 " + path.basename(file));
  lines.push("");
  lines.push("设备 " + nodes.length + " 台，链路 " + edges.length + " 条" +
    (netCount ? "，认出 " + netCount + " 个网段" : ""));
  if (unknown.length) lines.push("跳过不支持的型号：" + [...new Set(unknown)].join(", "));
  lines.push("");
  lines.push("设备：");
  nodes.forEach(n => {
    lines.push("  " + n.name.padEnd(14) + n.model.padEnd(10) +
      (n.comPort ? ":" + n.comPort : "      ") +
      (n.ip ? "  " + n.ip + "/" + n.mask + (n.gw ? " gw " + n.gw : "") : ""));
  });
  lines.push("");
  lines.push("连线：");
  edges.forEach(e => {
    const a = nodes.find(n => n.id === e.a);
    const bb = nodes.find(n => n.id === e.b);
    const net = b.state.nets.find(x => x.id === e.net);
    lines.push("  " + a.name + " " + e.pa + "  <->  " + bb.name + " " + e.pb +
      (net ? "   [" + net.cidr + " vlan " + net.vlan + "]" : ""));
  });
  if (b.state.nets.length) {
    lines.push("");
    lines.push("网段（从终端地址反推）：");
    b.state.nets.forEach(n => {
      lines.push("  " + n.id.padEnd(8) + n.cidr.padEnd(20) + "vlan " + n.vlan);
    });
  }

  const out = { text: lines.join("\n"), file, devices: nodes.length, links: edges.length };

  if (args.with_config) {
    const chunks = [lines.join("\n"), "", "==================== 配置 ===================="];
    nodes.forEach(n => {
      chunks.push("");
      chunks.push("/* ========== " + n.name + " (" + n.model + ") ========== */");
      chunks.push(normalizeConfig(n.model, b.scriptFor(n)));
    });
    out.text = chunks.join("\n");
  }

  return out;
}

/* 8. 扫描在线设备 */
async function toolScanDevices(args) {
  const from = Number(args && args.from) || 2000;
  const to = Number(args && args.to) || 2099;
  const found = await scanPorts(from, to);
  if (!found.length) {
    return "在 127.0.0.1:" + from + "-" + to + " 没扫到监听端口。\n" +
      "请先确认 eNSP 已启动、拓扑已打开、设备都已开机（绿色）。";
  }
  return "扫到 " + found.length + " 个在线 console 端口：\n  " +
    found.join(", ") +
    "\n\n端口号对应 .topo 里每台设备的 com_port。";
}

/* 9. 执行脚本 */
async function toolExecuteScript(args) {
  const cmdsRaw = args.commands;
  if (!cmdsRaw) throw new Error("commands 不能为空");

  const cmds = Array.isArray(cmdsRaw)
    ? cmdsRaw.slice()
    : String(cmdsRaw).split(/\r?\n/).map(s => s.trim()).filter(Boolean);

  // 定位端口
  let port = Number(args.port) || 0;
  if (!port && args.topo_file && args.device) {
    if (!fs.existsSync(args.topo_file)) throw new Error("找不到 topo 文件：" + args.topo_file);
    port = portFromTopo(args.topo_file, args.device);
    if (!port) throw new Error("topo 里没有 " + args.device + " 的 console 端口（该设备可能无命令行）");
  }
  if (!port) throw new Error("需要给 port（如 2000），或给 topo_file + device 反查端口");

  const session = new DeviceSession(port);
  const logs = [];
  try {
    await session.connect();
    logs.push("已连接 127.0.0.1:" + port);

    // 先敲个回车同步提示符
    await session.exec("");
    logs.push("提示符就绪：" + (session.buf.match(/[<\[]([^<>\[\]]*)[>\]]\s*$/) || [])[1]);

    for (const cmd of cmds) {
      if (!cmd || cmd.startsWith("#") || cmd.startsWith("//")) {
        logs.push("· 跳过注释：" + cmd);
        continue;
      }
      const r = await session.exec(cmd);
      logs.push("");
      logs.push("> " + cmd);
      logs.push(r.text.replace(/\r/g, "").trim() || "(无输出)");
      if (!r.complete) {
        logs.push("!! 这条命令没等到提示符，可能超时或需要额外交互，后续命令继续执行");
      }
      const err = /(Error|Unrecognized|Wrong parameter|Incomplete command|Too many parameters|^%\s)/m;
      if (err.test(r.text)) logs.push("!! 回显里出现错误关键字，请检查这条命令");
    }

    if (args.save) {
      const r = await session.exec("save");
      logs.push("");
      logs.push("> save");
      logs.push(r.text.replace(/\r/g, "").trim());
    }
  } finally {
    session.close();
  }
  return logs.join("\n");
}

/* 10. 一次把整套配置下发到多台设备 */
async function toolDeployTopology(args) {
  const topoFile = args.topo_file;
  if (!topoFile || !fs.existsSync(topoFile)) {
    throw new Error("需要给存在的 topo_file，先用 generate_topo 或 build_topology 生成");
  }
  const plan = Array.isArray(args.plan) ? args.plan : null;
  if (!plan || !plan.length) {
    throw new Error("需要给 plan：[{device:'R1', commands:['system-view', ...]}, ...]");
  }

  const logs = [];
  for (const item of plan) {
    const port = Number(item.port) || portFromTopo(topoFile, item.device);
    if (!port) {
      logs.push("!! " + item.device + " 没有 console 端口，跳过");
      continue;
    }
    logs.push("");
    logs.push("==================== " + item.device + " (:" + port + ") ====================");
    const cmds = Array.isArray(item.commands)
      ? item.commands
      : String(item.commands || "").split(/\r?\n/).filter(Boolean);
    const session = new DeviceSession(port);
    try {
      await session.connect();
      await session.exec("");
      for (const cmd of cmds) {
        if (!cmd.trim() || cmd.trim().startsWith("#")) continue;
        const r = await session.exec(cmd.trim());
        logs.push("> " + cmd.trim());
        logs.push(r.text.replace(/\r/g, "").trim() || "(无输出)");
      }
      if (args.save !== false) {
        const r = await session.exec("save");
        logs.push("> save");
        logs.push(r.text.replace(/\r/g, "").trim());
      }
    } catch (e) {
      logs.push("!! 失败：" + e.message);
    } finally {
      session.close();
    }
  }
  return logs.join("\n");
}

/* ============================================================
   MCP 工具清单
   ============================================================ */
const TOOLS = [
  {
    name: "list_scenarios",
    description: "列出内置的 eNSP 实验场景（VLAN/静态路由/OSPF/NAT/VRRP/链路聚合/IPsec/防火墙/WLAN 等）。可传 keyword 过滤。",
    inputSchema: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "按关键词过滤，如 ospf、防火墙、无线" }
      }
    },
    handler: toolListScenarios
  },
  {
    name: "get_scenario",
    description: "查看某个场景的详情：参数、设备清单，可选返回每台设备的完整配置脚本。",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "场景 id，如 ospf-single" },
        params: { type: "object", description: "覆盖默认参数，如 {\"area\":\"0\"}" },
        with_script: { type: "boolean", description: "是否返回完整配置脚本" }
      },
      required: ["id"]
    },
    handler: toolGetScenario
  },
  {
    name: "list_devices",
    description: "列出支持的设备型号（AR 路由器 / S 交换机 / USG 防火墙 / AC+AP / PC、Server、Client 等终端）及其端口。",
    inputSchema: { type: "object", properties: {} },
    handler: toolListDevices
  },
  {
    name: "generate_config",
    description: "按场景生成 VRP 配置脚本。可指定单台设备，也可返回全部。默认同时落盘到 out/ 目录。",
    inputSchema: {
      type: "object",
      properties: {
        scenario: { type: "string", description: "场景 id" },
        params: { type: "object", description: "场景参数覆盖" },
        device: { type: "string", description: "只取某一台设备的配置，如 R1" },
        save_to_file: { type: "boolean", description: "是否写入文件，默认 true" }
      },
      required: ["scenario"]
    },
    handler: toolGenerateConfig
  },
  {
    name: "generate_topo",
    description: "按场景生成 eNSP 可打开的 .topo 拓扑文件（设备位置、连线、PC 的 IP 启动参数都写进去了）。",
    inputSchema: {
      type: "object",
      properties: {
        scenario: { type: "string", description: "场景 id" },
        params: { type: "object", description: "场景参数覆盖" },
        file_name: { type: "string", description: "输出文件名（不含扩展名）" }
      },
      required: ["scenario"]
    },
    handler: toolGenerateTopo
  },
  {
    name: "build_topology",
    description: "自由搭拓扑：给设备和连线，自动分配端口、规划网段、生成每台设备的配置，并导出 .topo。",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "拓扑名称，用于文件名" },
        devices: {
          type: "array",
          description: "设备列表",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "设备名，如 R1" },
              model: { type: "string", description: "型号，如 AR2220 / S5700 / USG6000V / PC" },
              x: { type: "number" }, y: { type: "number" },
              ip: { type: "string", description: "终端（PC/Server/Client/STA）的 IP" },
              mask: { type: "string" },
              gw: { type: "string", description: "终端网关" },
              if_ip: {
                type: "object",
                description: "手工指定接口地址，形如 {\"GE0/0/0\":\"10.0.0.1/24\"}"
              },
              config: { type: "string", description: "直接给这台设备的完整配置，跳过自动生成" }
            },
            required: ["name", "model"]
          }
        },
        links: {
          type: "array",
          description: "连线列表，端口留空则自动分配",
          items: {
            type: "object",
            properties: {
              a: { type: "string", description: "一端设备名" },
              b: { type: "string", description: "另一端设备名" },
              a_port: { type: "string" }, b_port: { type: "string" },
              net: { type: "string", description: "归属网段 id（对应 nets[].id），留空自动分组" }
            },
            required: ["a", "b"]
          }
        },
        nets: {
          type: "array",
          description: "网段列表，留空则自动按 192.168.N0.0/24 规划",
          items: {
            type: "object",
            properties: {
              id: { type: "string" }, cidr: { type: "string" }, vlan: { type: "string" }
            }
          }
        },
        save_files: { type: "boolean", description: "是否导出 .topo 和配置文本，默认 true" }
      },
      required: ["devices"]
    },
    handler: toolBuildTopology
  },
  {
    name: "plan_subnets",
    description: "只做网段与接口地址规划，不生成配置。适合先看地址分配是否合理。",
    inputSchema: {
      type: "object",
      properties: {
        devices: { type: "array", items: { type: "object" } },
        links: { type: "array", items: { type: "object" } },
        nets: { type: "array", items: { type: "object" } }
      },
      required: ["devices", "links"]
    },
    handler: toolPlanSubnets
  },
  {
    name: "read_topo",
    description: "读取已有的 eNSP .topo 文件，还原设备、端口、连线和终端 IP，并从终端地址反推网段。传 with_config 可同时生成每台设备的配置。",
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: ".topo 文件的绝对路径" },
        with_config: { type: "boolean", description: "是否顺带生成每台设备的配置，默认 false" }
      },
      required: ["file"]
    },
    handler: toolReadTopo
  },
  {
    name: "scan_devices",
    description: "扫描本机 127.0.0.1 的 eNSP console 端口（默认 2000-2099），看哪些设备已开机可连。",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "number", description: "起始端口，默认 2000" },
        to: { type: "number", description: "结束端口，默认 2099" }
      }
    },
    handler: toolScanDevices
  },
  {
    name: "execute_script",
    description: "把命令逐条下发到一台已开机的 eNSP 设备，返回真实回显。端口可直接给，也可用 topo_file + device 反查。",
    inputSchema: {
      type: "object",
      properties: {
        port: { type: "number", description: "console 端口，如 2000" },
        topo_file: { type: "string", description: "已生成的 .topo 路径，用于反查端口" },
        device: { type: "string", description: "设备名，配合 topo_file 使用" },
        commands: {
          anyOf: [
            { type: "array", items: { type: "string" } },
            { type: "string" }
          ],
          description: "命令列表，或换行分隔的命令文本"
        },
        save: { type: "boolean", description: "执行完是否 save，默认 false" }
      },
      required: ["commands"]
    },
    handler: toolExecuteScript
  },
  {
    name: "deploy_topology",
    description: "把多台设备的配置一次性下发。需要 topo_file 和 plan 列表。",
    inputSchema: {
      type: "object",
      properties: {
        topo_file: { type: "string", description: ".topo 路径" },
        plan: {
          type: "array",
          description: "每台设备一段",
          items: {
            type: "object",
            properties: {
              device: { type: "string" },
              port: { type: "number" },
              commands: {
                anyOf: [
                  { type: "array", items: { type: "string" } },
                  { type: "string" }
                ]
              }
            },
            required: ["device", "commands"]
          }
        },
        save: { type: "boolean", description: "每台执行完是否 save，默认 true" }
      },
      required: ["topo_file", "plan"]
    },
    handler: toolDeployTopology
  }
];

/* ============================================================
   JSON-RPC over stdio
   ============================================================ */
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function replyErr(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  send({ jsonrpc: "2.0", id, error: err });
}

async function handleCall(id, params) {
  const name = params && params.name;
  const args = (params && params.arguments) || {};
  const tool = TOOLS.find(t => t.name === name);
  if (!tool) return replyErr(id, -32602, "未知工具：" + name);

  try {
    const out = await tool.handler(args);

    let text, extra = {};
    if (typeof out === "string") text = out;
    else if (out && typeof out === "object") {
      text = out.text || JSON.stringify(out, null, 2);
      Object.keys(out).forEach(k => { if (k !== "text") extra[k] = out[k]; });
    } else text = String(out);

    const content = [{ type: "text", text }];
    // 生成的文件顺便作为 resource_link 返回，客户端可直接打开
    if (extra.file) {
      content.push({ type: "text", text: "topo 文件：" + extra.file });
    }
    if (extra.topoFile) {
      content.push({ type: "text", text: "topo 文件：" + extra.topoFile });
    }
    reply(id, { content, isError: false });
  } catch (e) {
    reply(id, {
      content: [{ type: "text", text: "执行失败：" + e.message }],
      isError: true
    });
  }
}

function handle(msg) {
  const { id, method, params } = msg;
  const isNote = id === undefined || id === null;

  switch (method) {
    case "initialize": {
      const want = params && params.protocolVersion;
      const version = PROTOCOL_VERSIONS.includes(want) ? want : PROTOCOL_VERSIONS[0];
      reply(id, {
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions:
          "eNSP 脚本与拓扑生成器。常用流程：list_scenarios 选场景 → generate_topo 出 .topo → " +
          "generate_config 出配置 → scan_devices 找端口 → execute_script 下发。" +
          "要自定义网络时用 build_topology 一次生成端口分配、网段规划和全部配置。"
      });
      return;
    }
    case "notifications/initialized":
    case "initialized":
      return;
    case "ping":
      if (!isNote) reply(id, {});
      return;
    case "tools/list":
      reply(id, {
        tools: TOOLS.map(t => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema
        }))
      });
      return;
    case "tools/call":
      // 必须把 promise 传回去，否则 pending 立刻归零、进程会在工具执行完之前退出
      return handleCall(id, params);
    case "resources/list":
      reply(id, { resources: [] });
      return;
    case "prompts/list":
      reply(id, { prompts: [] });
      return;
    default:
      if (!isNote) replyErr(id, -32601, "不支持的方法：" + method);
  }
}

function main() {
  let buf = "";
  let pending = 0;      // 正在执行中的请求数
  let stdinClosed = false;

  // stdin 关了不代表活干完了：扫描端口、下发命令都还在跑，等它们收尾再退
  const maybeExit = () => {
    if (stdinClosed && pending === 0) {
      setTimeout(() => { if (pending === 0) process.exit(0); }, 60);
    }
  };

  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch (e) {
        replyErr(null, -32700, "JSON 解析失败");
        continue;
      }
      pending++;
      Promise.resolve()
        .then(() => handle(msg))
        .catch(e => {
          if (msg && msg.id != null) replyErr(msg.id, -32603, "内部错误：" + e.message);
        })
        .then(() => {
          pending--;
          maybeExit();
        });
    }
  });
  process.stdin.on("end", () => {
    stdinClosed = true;
    maybeExit();
  });

  // 客户端进程被强杀时不留下悬挂的连接
  process.on("SIGTERM", () => process.exit(0));
  process.on("SIGINT", () => process.exit(0));

  // 启动日志走 stderr，绝不污染 stdout 的 JSON-RPC 通道
  process.stderr.write("[" + SERVER_NAME + "] ready, " + TOOLS.length + " tools\n");
}

main();

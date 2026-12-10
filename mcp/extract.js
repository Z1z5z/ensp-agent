// 从 index.html 的内联脚本里按名字提取顶层声明，供 Node 端复用
const fs = require("fs");

function skipString(src, i) {
  const q = src[i];
  i++;
  while (i < src.length) {
    if (src[i] === "\\") { i += 2; continue; }
    if (src[i] === q) return i + 1;
    i++;
  }
  return i;
}

function skipTemplate(src, i) {
  i++; // 跳过反引号
  while (i < src.length) {
    if (src[i] === "\\") { i += 2; continue; }
    if (src[i] === "`") return i + 1;
    if (src[i] === "$" && src[i + 1] === "{") {
      // 模板里的表达式，递归配平花括号
      let d = 0;
      i += 2;
      while (i < src.length) {
        const c = src[i];
        if (c === '"' || c === "'") { i = skipString(src, i); continue; }
        if (c === "`") { i = skipTemplate(src, i); continue; }
        if (c === "{") d++;
        if (c === "}") { if (d === 0) { i++; break; } d--; }
        i++;
      }
      continue;
    }
    i++;
  }
  return i;
}

function isRegexStart(src, i) {
  let j = i - 1;
  while (j >= 0 && /\s/.test(src[j])) j--;
  if (j < 0) return true;
  const c = src[j];
  if ("([{,;:=!&|?+-*%<>~^".includes(c)) return true;
  // return /x/ 这种
  const before = src.slice(Math.max(0, j - 8), j + 1);
  return /\b(return|case|typeof|instanceof|in|of|delete|void)$/.test(before);
}

function skipRegex(src, i) {
  i++; // 跳过 /
  let inClass = false;
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") { i += 2; continue; }
    if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      i++;
      while (i < src.length && /[a-z]/i.test(src[i])) i++;  // flags
      return i;
    } else if (c === "\n") return i;   // 没闭合，当作除法
    i++;
  }
  return i;
}

// 从 start 处的声明开头，找到配平的结束位置
function scanToEnd(src, start) {
  let i = start;
  let depth = 0;
  let closedAny = false;

  while (i < src.length) {
    const c = src[i];

    if (c === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i);
      i = nl < 0 ? src.length : nl + 1;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    if (c === '"' || c === "'") { i = skipString(src, i); continue; }
    if (c === "`") { i = skipTemplate(src, i); continue; }
    if (c === "/" && isRegexStart(src, i)) { i = skipRegex(src, i); continue; }

    if (c === "{" || c === "[" || c === "(") { depth++; i++; continue; }
    if (c === "}" || c === "]" || c === ")") {
      depth--;
      if (depth === 0) closedAny = true;
      i++;
      continue;
    }
    if (depth === 0 && c === ";" && closedAny) return i + 1;
    if (depth === 0 && closedAny && c === "\n") {
      // 无分号的函数声明
      const rest = src.slice(i + 1, i + 200);
      if (/^\s*(const|let|var|function|\/\*|$)/.test(rest)) return i + 1;
    }
    i++;
  }
  return src.length;
}

function extractDecl(src, name) {
  const pats = [
    new RegExp("^const\\s+" + name + "\\s*=", "m"),
    new RegExp("^let\\s+" + name + "\\s*=", "m"),
    new RegExp("^var\\s+" + name + "\\s*=", "m"),
    new RegExp("^function\\s+" + name + "\\s*\\(", "m")
  ];
  for (const p of pats) {
    const m = p.exec(src);
    if (m) {
      const end = scanToEnd(src, m.index);
      return src.slice(m.index, end).trim();
    }
  }
  return null;
}

function loadGen(htmlPath) {
  const html = fs.readFileSync(htmlPath, "utf8");
  const m = html.match(/<script>([\s\S]*)<\/script>/);
  if (!m) throw new Error("index.html 里找不到内联脚本");
  const src = m[1];

  const want = [
    "SCENARIOS", "TOPO_MAP", "DEVICE_PROFILE", "PORT_SPEC", "NAME_PREFIX",
    "topoUuid", "portIndex", "xmlEsc", "pcSettings", "generateTopoData", "deviceColor"
  ];
  const parts = [];
  const missing = [];
  want.forEach(n => {
    const code = extractDecl(src, n);
    if (code) parts.push(code);
    else missing.push(n);
  });
  if (missing.length) {
    throw new Error("从 index.html 提取失败，缺少：" + missing.join(", ") +
      "（可能改了名字，需同步 mcp-server.js 的提取列表）");
  }

  // index.html 里的生成器是给浏览器写的，需要补几个浏览器 API 的替身
  const nodeCrypto = require("crypto");
  const sandbox = {
    console,
    // topoUuid() 会读 window.crypto.randomUUID
    crypto: {
      randomUUID: () => nodeCrypto.randomUUID()
    },
    // 少数函数会摸一下 DOM，给个空壳避免直接抛错
    document: {
      createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {}
    },
    localStorage: {
      _d: {},
      getItem(k) { return this._d[k] === undefined ? null : this._d[k]; },
      setItem(k, v) { this._d[k] = String(v); },
      removeItem(k) { delete this._d[k]; }
    },
    navigator: { userAgent: "node" },
    setTimeout, clearTimeout, setInterval, clearInterval
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  const vm = require("vm");
  const ctx = vm.createContext(sandbox);
  // const/let 在 vm 里不会挂到 context 上，末尾显式导出一次
  const exportCode = "\nglobalThis.__gen = { " + want.join(", ") + " };";
  vm.runInContext(parts.join("\n\n") + exportCode, ctx, { filename: "index-extract.js" });

  const g = sandbox.__gen;
  if (!g || !Array.isArray(g.SCENARIOS) || !g.SCENARIOS.length) {
    throw new Error("提取到的数据为空，index.html 结构可能变了");
  }
  return {
    SCENARIOS: g.SCENARIOS,
    TOPO_MAP: g.TOPO_MAP,
    DEVICE_PROFILE: g.DEVICE_PROFILE,
    PORT_SPEC: g.PORT_SPEC,
    generateTopoData: g.generateTopoData,
    deviceColor: g.deviceColor
  };
}

/* ============================================================
   自由拓扑（builder）相关逻辑的提取
   ============================================================ */
function makeSandbox() {
  const nodeCrypto = require("crypto");
  const sandbox = {
    console,
    crypto: { randomUUID: () => nodeCrypto.randomUUID() },
    document: {
      createElement: () => ({ style: {}, appendChild() {}, setAttribute() {} }),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      body: { classList: { add() {}, remove() {} } }
    },
    localStorage: {
      _d: {},
      getItem(k) { return this._d[k] === undefined ? null : this._d[k]; },
      setItem(k, v) { this._d[k] = String(v); },
      removeItem(k) { delete this._d[k]; }
    },
    navigator: { userAgent: "node" },
    // builder 里的 toast() 在无界面环境下只做记录
    toast: () => {},
    __toasts: [],
    setTimeout, clearTimeout, setInterval, clearInterval
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  return sandbox;
}

function loadBuilder(htmlPath) {
  const html = fs.readFileSync(htmlPath, "utf8");
  const m = html.match(/<script>([\s\S]*)<\/script>/);
  if (!m) throw new Error("index.html 里找不到内联脚本");
  const src = m[1];

  const want = [
    // 数据表
    "SCENARIOS", "TOPO_MAP", "DEVICE_PROFILE", "PORT_SPEC", "NAME_PREFIX", "LIB_GROUPS",
    // 基础工具
    "topoUuid", "portIndex", "xmlEsc", "pcSettings", "generateTopoData", "deviceColor",
    "ipToInt", "intToIp", "netParse", "vrpIf",
    // 型号判断
    "isTermModel", "isL3Model", "isSwModel",
    // 自由拓扑状态与端口
    "bld", "bldPorts", "bldUsedPorts", "bldNode", "bldNet",
    // 网段规划
    "bldIpPlan", "bldIfIpMap", "bldPortNetMap", "bldNextCidr", "bldAutoAssign",
    "bldApplyIpPlan",
    // 产出
    "bldScriptFor", "bldTopoData"
  ];
  const parts = [];
  const missing = [];
  want.forEach(n => {
    const code = extractDecl(src, n);
    if (code) parts.push(code);
    else missing.push(n);
  });
  if (missing.length) {
    throw new Error("从 index.html 提取 builder 逻辑失败，缺少：" + missing.join(", "));
  }

  const sandbox = makeSandbox();
  const vm = require("vm");
  const ctx = vm.createContext(sandbox);

  // bld 是 const，不能整体替换，只能就地改属性；额外挂几个操作函数
  const helper = `
globalThis.__bldApi = {
  state: bld,
  reset(nodes, edges, nets) {
    bld.nodes = nodes || [];
    bld.edges = edges || [];
    bld.nets = nets || [];
    bld.sel = null;
    bld.linkFrom = null;
    bld.mode = "select";
    bld.seq = (nodes || []).reduce((mx, n) => Math.max(mx, n.seq || 0), 0) + 1;
    return bld;
  },
  ports: bldPorts,
  scriptFor: bldScriptFor,
  topoData: bldTopoData,
  ipPlan: bldIpPlan,
  ifIpMap: bldIfIpMap,
  portNetMap: bldPortNetMap,
  autoAssign: bldAutoAssign,
  applyIpPlan: bldApplyIpPlan,
  nextCidr: bldNextCidr,
  isTermModel, isL3Model, isSwModel, vrpIf, netParse, intToIp, ipToInt,
  genTopo: generateTopoData,
  deviceColor
};
`;
  vm.runInContext(parts.join("\n\n") + helper, ctx, { filename: "index-builder.js" });

  const api = sandbox.__bldApi;
  if (!api || !api.state) throw new Error("builder 提取失败：__bldApi 未生成");
  return api;
}

module.exports = { loadGen, loadBuilder, extractDecl, makeSandbox };

// 直接运行则做一次自检
if (require.main === module) {
  const path = require("path");
  const g = loadGen(path.join(__dirname, "..", "index.html"));
  console.log("场景数:", g.SCENARIOS.length);
  console.log("场景:", g.SCENARIOS.map(s => s.id).join(", "));
  console.log("型号数:", Object.keys(g.DEVICE_PROFILE).length);
  const first = g.SCENARIOS[0];
  const p = {};
  first.params.forEach(x => { p[x.key] = x.value; });
  const devs = first.build(p);
  console.log("首个场景设备:", devs.map(d => d.name + "(" + d.model + ")").join(", "));
  const t = g.TOPO_MAP[first.id];
  const topo = typeof t === "function" ? t(p) : t;
  const xml = g.generateTopoData(topo);
  console.log("topo 长度:", xml ? xml.length : 0, "字节，含 dev:", (xml.match(/<dev /g) || []).length);
}

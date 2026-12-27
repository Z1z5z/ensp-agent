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
    if (depth === 0 && c === ";") return i + 1;
    if (depth === 0 && closedAny && c === "\n") {
      const next = src.slice(i + 1, i + 400).replace(/^\s+/, "");
      // 下一行是注释 → 当前声明已经结束（注释不算续行）
      if (/^\/[/*]/.test(next)) return i + 1;
      // 下一行以运算符开头说明是续行（.filter() / + x / ? a : b），继续往下吃
      if (next && /^[.+\-*%?:&|=<>!]/.test(next)) { i++; continue; }
      // 其余情况（新声明、空行）都视为到此结束
      return i + 1;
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
    new RegExp("^function\\s+" + name + "\\s*\\(", "m"),
    new RegExp("^async\\s+function\\s+" + name + "\\s*\\(", "m")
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
    "DEVICE_PROFILE", "PORT_SPEC", "NAME_PREFIX",
    "topoUuid", "portIndex", "xmlEsc", "pcSettings", "generateTopoData", "deviceColor",
    "VRP_IF_TYPES", "VRP_PLATFORM_RULES", "vrpLint"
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
  if (!g || !g.DEVICE_PROFILE) {
    throw new Error("提取到的数据为空，index.html 结构可能变了");
  }
  return {
    // 内置示例场景已全部移除，保留空数组 / 空对象兼容旧调用方
    SCENARIOS: [],
    TOPO_MAP: {},
    DEVICE_PROFILE: g.DEVICE_PROFILE,
    PORT_SPEC: g.PORT_SPEC,
    generateTopoData: g.generateTopoData,
    deviceColor: g.deviceColor,
    vrpLint: g.vrpLint,
    lintRules: g.VRP_PLATFORM_RULES
  };
}

/* ============================================================
   .topo 用到的极简 XML DOM —— Node 里没有 DOMParser
   只支持元素、属性、自闭合、注释、声明、CDATA，够解析 .topo
   ============================================================ */
function parseXmlLite(src) {
  const doc = { tagName: "#document", attrs: {}, children: [] };
  const stack = [doc];
  const s = String(src || "");
  let i = 0;

  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt < 0) break;

    if (s.startsWith("<!--", lt)) {
      const end = s.indexOf("-->", lt + 4);
      i = end < 0 ? s.length : end + 3;
      continue;
    }
    if (s.startsWith("<?", lt)) {
      const end = s.indexOf("?>", lt + 2);
      i = end < 0 ? s.length : end + 2;
      continue;
    }
    if (s.startsWith("<![CDATA[", lt)) {
      const end = s.indexOf("]]>", lt + 9);
      i = end < 0 ? s.length : end + 3;
      continue;
    }
    if (s.startsWith("<!", lt)) {                 // DOCTYPE 之类
      const end = s.indexOf(">", lt);
      i = end < 0 ? s.length : end + 1;
      continue;
    }

    const gt = s.indexOf(">", lt);
    if (gt < 0) break;
    let tag = s.slice(lt + 1, gt).trim();
    i = gt + 1;

    if (tag.startsWith("/")) {                    // 结束标签
      const name = tag.slice(1).trim();
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tagName === name) { stack.length = k; break; }
      }
      continue;
    }

    const selfClose = tag.endsWith("/");
    if (selfClose) tag = tag.slice(0, -1).trim();

    const sp = tag.search(/\s/);
    const name = sp < 0 ? tag : tag.slice(0, sp);
    const attrStr = sp < 0 ? "" : tag.slice(sp);

    const attrs = {};
    const re = /([\w:.-]+)\s*=\s*"([^"]*)"|([\w:.-]+)\s*=\s*'([^']*)'/g;
    let m;
    while ((m = re.exec(attrStr))) {
      attrs[m[1] || m[3]] = m[2] !== undefined ? m[2] : m[4];
    }

    const el = { tagName: name, attrs, children: [] };
    stack[stack.length - 1].children.push(el);
    if (!selfClose) stack.push(el);
  }
  return doc;
}

function walkAll(node, tag, out) {
  (node.children || []).forEach(c => {
    if (c.tagName.toLowerCase() === tag) out.push(c);
    walkAll(c, tag, out);
  });
  return out;
}

function wrapNode(n) {
  if (!n || n.__wrapped) return n;
  n.__wrapped = true;
  n.getAttribute = name => (name in n.attrs ? n.attrs[name] : null);
  n.hasAttribute = name => name in n.attrs;
  n.querySelector = sel => {
    const t = String(sel).trim().toLowerCase();
    const found = walkAll(n, t, []);
    return found.length ? wrapNode(found[0]) : null;
  };
  n.querySelectorAll = sel => {
    const t = String(sel).trim().toLowerCase();
    return walkAll(n, t, []).map(wrapNode);
  };
  (n.children || []).forEach(wrapNode);
  return n;
}

class DOMParserShim {
  parseFromString(src) {
    const doc = parseXmlLite(src);
    // 真实 DOMParser 用 parsererror 节点报错；这里做个体检：标签数量对不上就认为有问题
    doc.querySelector = sel => {
      const t = String(sel).trim().toLowerCase();
      if (t === "parsererror") {
        const opened = (String(src).match(/<[a-zA-Z]/g) || []).length;
        return opened === 0 ? { tagName: "parsererror" } : null;
      }
      const found = walkAll(doc, t, []);
      return found.length ? wrapNode(found[0]) : null;
    };
    doc.querySelectorAll = sel => walkAll(doc, String(sel).trim().toLowerCase(), []).map(wrapNode);
    return wrapNode(doc);
  }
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
    DOMParser: DOMParserShim,
    // builder 里的 toast() 在无界面环境下只做记录
    toast: () => {},
    __toasts: [],
    // 读取 .cfg / vrpcfg.zip 用到的 Web API（Node 18+ 自带）
    TextDecoder, TextEncoder, Blob, Response, DecompressionStream,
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
    "DEVICE_PROFILE", "PORT_SPEC", "NAME_PREFIX", "LIB_GROUPS",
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
    // 读取 .topo
    "portFromIndex", "MODEL_ALIAS", "normalizeModel", "parseSimPcSettings",
    "maskToBits", "parseTopoXml", "bldInferNets",
    // 读取 .cfg / vrpcfg.zip
    "detectCfgModel", "parseCfgText", "readCfgZipText", "inflateRawBytes", "applyCfgToNodes",
    // 产出
    "bldScriptFor", "bldTopoData",
    // 命令自检
    "VRP_IF_TYPES", "VRP_PLATFORM_RULES", "vrpLint"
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
// 这些函数只负责重画 DOM，不参与生成；无界面环境下置空
["ipRender","ipRenderNets","ipRenderLinks","bldRender","bldRenderEdges","bldRenderNodes","bldSave","bldLoad","saveState"]
  .forEach(function (n) { if (typeof globalThis[n] !== "function") globalThis[n] = function () {}; });
// addCfgDevices 会读画布尺寸和「连线」按钮，这里给个空壳
if (typeof globalThis.elBldCanvas === "undefined") globalThis.elBldCanvas = { clientWidth: 900, clientHeight: 560 };
if (typeof globalThis.elBldLinkBtn === "undefined") globalThis.elBldLinkBtn = { classList: { remove() {} } };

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
  parseTopoXml, bldInferNets, portFromIndex, normalizeModel, parseSimPcSettings,
  detectCfgModel, parseCfgText, readCfgZipText, applyCfgToNodes,
  nextCidr: bldNextCidr,
  isTermModel, isL3Model, isSwModel, vrpIf, netParse, intToIp, ipToInt,
  lint: vrpLint, lintRules: VRP_PLATFORM_RULES,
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
  console.log("型号数:", Object.keys(g.DEVICE_PROFILE).length);
  console.log("端口规格:", Object.keys(g.PORT_SPEC).join(", "));
  const b = loadBuilder(path.join(__dirname, "..", "index.html"));
  console.log("S5700 端口:", b.ports("S5700").slice(0, 3).join(" "), "… 共", b.ports("S5700").length);
  console.log("S3700 端口:", b.ports("S3700").slice(0, 2).join(" "), "…", b.ports("S3700").slice(-2).join(" "), "共", b.ports("S3700").length);
  console.log("USG6000V 端口:", b.ports("USG6000V").join(" "));
}

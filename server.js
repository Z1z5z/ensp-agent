#!/usr/bin/env node
/**
 * eNSP 脚本执行服务
 * ------------------------------------------------------------
 * 1. 静态托管 index.html
 * 2. WebSocket 通道 /ws
 * 3. telnet 桥接：连接 eNSP 设备的 console 端口（127.0.0.1:2000+）
 *
 * 用法：node server.js        然后浏览器打开 http://localhost:8080
 * 原理：eNSP 每台设备的 console 都映射到一个本地 telnet 端口，
 *       端口号就是 .topo 文件里每台设备的 com_port 属性。
 */

const http = require("http");
const net = require("net");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const ai = require("./ai");

const PORT = Number(process.env.PORT) || 8080;
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const SCAN_FROM = Number(process.env.SCAN_FROM) || 2000;
const SCAN_TO = Number(process.env.SCAN_TO) || 2100;
const CMD_TIMEOUT = 6000;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8"
};

/* ============================================================
   AI 生成接口（转发到 OpenAI 兼容模型，key 只留在本地）
   ============================================================ */
function readBody(req, limit = 200000) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", c => {
      data += c;
      if (data.length > limit) { reject(new Error("请求体过大")); req.destroy(); }
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

function jsonOut(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

function handleAiStatus(req, res) {
  const cfg = ai.loadAiConfig();
  jsonOut(res, 200, {
    configured: !!cfg.apiKey,
    model: cfg.model,
    baseUrl: cfg.baseUrl,
    visionModel: cfg.visionModel,
    keyMask: ai.maskKey(cfg.apiKey),
    fromEnv: !!process.env.AI_API_KEY
  });
}

// 改 key 的接口只允许本机访问，避免局域网内被别的机器写入
function isLocalRequest(req) {
  const ip = req.socket.remoteAddress || "";
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

async function handleAiConfig(req, res) {
  if (req.method !== "POST") return jsonOut(res, 405, { error: "只支持 POST" });
  if (!isLocalRequest(req)) return jsonOut(res, 403, { error: "只允许本机修改模型配置" });

  let body;
  try { body = JSON.parse(await readBody(req)); }
  catch (e) { return jsonOut(res, 400, { error: "请求格式错误" }); }

  try {
    const cfg = ai.saveAiConfig(body || {});
    jsonOut(res, 200, {
      ok: true,
      configured: !!cfg.apiKey,
      model: cfg.model,
      baseUrl: cfg.baseUrl,
      visionModel: cfg.visionModel,
      keyMask: ai.maskKey(cfg.apiKey),
      fromEnv: !!process.env.AI_API_KEY
    });
  } catch (e) {
    jsonOut(res, 500, { error: "写入 config.json 失败：" + e.message });
  }
}

async function handleAiTest(req, res) {
  if (req.method !== "POST") return jsonOut(res, 405, { error: "只支持 POST" });
  if (!isLocalRequest(req)) return jsonOut(res, 403, { error: "只允许本机测试" });

  let body = {};
  try {
    const raw = await readBody(req);
    if (raw) body = JSON.parse(raw);
  } catch (e) { body = {}; }

  try {
    const r = await ai.testConnection(body);
    jsonOut(res, 200, { ok: true, model: r.model });
  } catch (e) {
    jsonOut(res, 200, { ok: false, error: e.message });
  }
}

async function handleAi(req, res) {
  if (req.method !== "POST") return jsonOut(res, 405, { error: "只支持 POST" });

  let prompt = "", image = "", doc = "";
  try {
    const body = JSON.parse(await readBody(req));
    prompt = String(body.prompt || "").trim();
    if (typeof body.image === "string" && /^data:image\//.test(body.image)) {
      image = body.image;
    }
    if (typeof body.doc === "string") doc = body.doc.slice(0, 12000);
  } catch (e) {
    return jsonOut(res, 400, { error: "请求格式错误：" + e.message });
  }
  if (!prompt && !image && !doc) {
    return jsonOut(res, 400, { error: "需求描述不能为空" });
  }
  if (prompt.length > 2000) prompt = prompt.slice(0, 2000);
  if (image.length > 6 * 1024 * 1024) {
    return jsonOut(res, 413, { error: "图片太大（超过 6MB），先压缩再传" });
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no"
  });
  res.write(": connected\n\n");

  const ac = new AbortController();
  res.on("close", () => { if (!res.writableEnded) ac.abort(); });

  try {
    await ai.streamChat(prompt, delta => {
      if (!res.writableEnded) res.write("data: " + JSON.stringify({ d: delta }) + "\n\n");
    }, ac.signal, { image, doc });
    if (!res.writableEnded) res.write("data: " + JSON.stringify({ done: true }) + "\n\n");
  } catch (e) {
    if (e.name !== "AbortError" && !res.writableEnded) {
      res.write("data: " + JSON.stringify({ error: e.message }) + "\n\n");
    }
  }
  if (!res.writableEnded) res.end();
}

/* ============================================================
   静态文件服务
   ============================================================ */
const server = http.createServer((req, res) => {
  let p = req.url.split("?")[0];
  if (p === "/api/ai") { handleAi(req, res); return; }
  if (p === "/api/ai/status") { handleAiStatus(req, res); return; }
  if (p === "/api/ai/config") { handleAiConfig(req, res); return; }
  if (p === "/api/ai/test") { handleAiTest(req, res); return; }
  if (p === "/") p = "/index.html";
  if (p === "/favicon.ico") { res.writeHead(204); res.end(); return; }
  // config.json 里有 key，禁止外部读取
  if (p === "/config.json") { res.writeHead(403); res.end("forbidden"); return; }
  const file = path.join(__dirname, decodeURIComponent(p));
  if (!file.startsWith(__dirname)) {
    res.writeHead(403); res.end("forbidden"); return;
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end("not found"); return; }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-cache"
    });
    res.end(data);
  });
});

/* ============================================================
   WebSocket 服务端（RFC 6455 精简实现，仅文本帧）
   ============================================================ */
server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  if (!key) { socket.destroy(); return; }
  const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
    "Upgrade: websocket\r\n" +
    "Connection: Upgrade\r\n" +
    "Sec-WebSocket-Accept: " + accept + "\r\n\r\n"
  );
  socket.setNoDelay(true);
  new Client(socket);
});

function encodeFrame(str) {
  const payload = Buffer.from(str, "utf8");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81; header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81; header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function decodeFrames(buf) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buf.length) {
    const opcode = buf[offset] & 0x0f;
    const masked = (buf[offset + 1] & 0x80) === 0x80;
    let len = buf[offset + 1] & 0x7f;
    let p = offset + 2;
    if (len === 126) {
      if (p + 2 > buf.length) break;
      len = buf.readUInt16BE(p); p += 2;
    } else if (len === 127) {
      if (p + 8 > buf.length) break;
      len = Number(buf.readBigUInt64BE(p)); p += 8;
    }
    let mask = null;
    if (masked) {
      if (p + 4 > buf.length) break;
      mask = buf.subarray(p, p + 4); p += 4;
    }
    if (p + len > buf.length) break;
    let payload = Buffer.from(buf.subarray(p, p + len));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    frames.push({ opcode, payload });
    offset = p + len;
  }
  return { frames, rest: buf.subarray(offset) };
}

/* ============================================================
   设备会话：telnet 到 eNSP console
   ============================================================ */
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
        reject(new Error("连接超时，设备可能未启动"));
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

  /** 等待回显中出现提示符（<R1> 或 [R1] 或 [R1-GE0/0/0]） */
  waitPrompt(timeout) {
    const start = Date.now();
    return new Promise(resolve => {
      const tick = () => {
        // 分页提示优先处理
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

  /** 等待缓冲区里出现任意一个模式，返回命中的 key；超时返回空串 */
  awaitAny(patterns, timeout) {
    const start = Date.now();
    return new Promise(resolve => {
      const tick = () => {
        for (const [key, re] of patterns) {
          if (re.test(this.buf)) return resolve(key);
        }
        if (Date.now() - start > timeout) return resolve("");
        setTimeout(tick, 60);
      };
      tick();
    });
  }

  /**
   * 连接后的登录 / 首次改密检查。
   * eNSP 里的防火墙 / 开了 AAA 的设备会停在 Username: / Password:；
   * 可用环境变量 ENSP_USER / ENSP_PASSWORD 自动登录（只试一次，避免触发 3 次失败锁 5 分钟）。
   * 返回 { ok, message }
   */
  async login() {
    const PROMPT_RE = /[<\[]([^<>\[\]]*)[>\]]\s*$/;
    const CHANGE_RE = /password needs to be changed|Change now\?\s*\[Y\/N\]|Please input old password|Please input new password|Please confirm/i;
    const FAIL_RE = /Authentication fail/i;
    const WATCH = [
      ["prompt", PROMPT_RE],
      ["username", /Username\s*:/i],
      ["password", /Password\s*:/i],
      ["changepw", CHANGE_RE],
      ["fail", FAIL_RE]
    ];
    const msgChange = "设备要求首次登录改密 / 输入旧密码（The password needs to be changed / Change now? / Please input old password）。请在 eNSP 控制台手工完成改密并 save，脚本不会自动应答密码类交互";
    const msgFail = "认证失败（Authentication fail）。USG 连续失败 3 次会锁定约 5 分钟，已停止重试；请确认用户名 / 密码后等锁定解除再试";

    // 先等设备把 banner / 登录提示吐出来，不先敲回车，避免把空回车当成用户名提交
    let hit = await this.awaitAny(WATCH, 700);
    if (!hit) {
      this.buf = "";
      this.sock.write("\r\n");
      hit = await this.awaitAny(WATCH, 2500);
    }
    if (hit === "prompt") return { ok: true };
    if (hit === "changepw") return { ok: false, message: msgChange };
    if (hit === "fail") return { ok: false, message: msgFail };
    if (hit !== "username" && hit !== "password") {
      return { ok: false, message: "等待提示符超时：设备可能还在启动，或 eNSP 控制台未连上（只回 '#'）。请先在 eNSP 里确认能看到 <Huawei> / <R1> 提示符" };
    }

    // 走到这里说明停在登录界面（Username: 或 Password:）
    const user = process.env.ENSP_USER || process.env.ENSP_USERNAME || "";
    const pass = process.env.ENSP_PASSWORD || process.env.ENSP_PASS || "";
    if (!user) {
      return { ok: false, message: "设备停在登录界面（Username:）。请先在 eNSP 控制台手工登录；或设置环境变量 ENSP_USER / ENSP_PASSWORD 后重启本地服务，让工具自动登录" };
    }
    if (hit === "username") {
      this.buf = "";
      this.sock.write(user + "\r\n");
      const h1 = await this.awaitAny([
        ["password", /Password\s*:/i],
        ["prompt", PROMPT_RE],
        ["fail", FAIL_RE],
        ["changepw", CHANGE_RE],
        ["username", /Username\s*:/i]
      ], 4000);
      if (h1 === "prompt") return { ok: true };
      if (h1 === "fail") return { ok: false, message: msgFail };
      if (h1 === "changepw") return { ok: false, message: msgChange };
      if (h1 === "username") return { ok: false, message: "输入用户名后设备又要求输入 Username:，用户名可能不被接受" };
      if (h1 !== "password") return { ok: false, message: "输入用户名后未出现 Password: 提示" };
    }
    this.buf = "";
    this.sock.write(pass + "\r\n");
    const h2 = await this.awaitAny([
      ["prompt", PROMPT_RE],
      ["changepw", CHANGE_RE],
      ["fail", FAIL_RE],
      ["username", /Username\s*:/i]
    ], 6000);
    if (h2 === "prompt") return { ok: true };
    if (h2 === "changepw") return { ok: false, message: msgChange };
    if (h2 === "fail" || h2 === "username") return { ok: false, message: msgFail };
    return { ok: false, message: "登录后未等到提示符，请检查 eNSP 控制台状态" };
  }

  /** 执行一条命令，返回完整回显 */
  async exec(cmd) {
    if (!this.connected) throw new Error("设备未连接");
    this.buf = "";
    this.sock.write(cmd + "\r\n");
    let ok = await this.waitPrompt(CMD_TIMEOUT);

    // 改密 / 输入旧密码这类交互：不能自动回 y，否则会一路卡在密码输入上
    if (/password needs to be changed|Change now\?|Please input old password|Please input new password|Please confirm/i.test(this.buf)) {
      return { text: this.buf, complete: false, confirmSkipped: true, passwordPrompt: true };
    }

    // 交互式确认（save 会问 [Y/N]）
    if (/\[Y\/N\]|\(y\/n\)|Are you sure/i.test(this.buf)) {
      // 知名端口告警（nat server 用了 21/80 这类端口）：eNSP 控制台里设备不等确认就回到提示符，
      // 补发 y 只会被当成一条命令报错，原样返回并打标记，由 runScript 给出提示
      if (/well-known port/i.test(this.buf)) {
        return { text: this.buf, complete: ok, confirmSkipped: true };
      }
      this.buf = "";              // 清掉 [Y/N] 提示，否则会被误认成提示符
      this.sock.write("y\r\n");
      ok = await this.waitPrompt(CMD_TIMEOUT);
    }
    return { text: this.buf, complete: ok };
  }
}

/* ============================================================
   扫描可用端口
   ============================================================ */
function probe(port, timeout = 320) {
  return new Promise(resolve => {
    const s = net.connect({ host: "127.0.0.1", port });
    const done = v => { try { s.destroy(); } catch (e) {} resolve(v); };
    const t = setTimeout(() => done(false), timeout);
    s.once("connect", () => { clearTimeout(t); done(true); });
    s.once("error", () => { clearTimeout(t); done(false); });
  });
}

async function scanPorts() {
  const ports = [];
  for (let p = SCAN_FROM; p <= SCAN_TO; p++) ports.push(p);
  const found = [];
  let cursor = 0;
  // 并发探测，否则 100 个端口要等半分钟
  const worker = async () => {
    while (cursor < ports.length) {
      const p = ports[cursor++];
      if (await probe(p)) found.push(p);
    }
  };
  await Promise.all(Array.from({ length: 24 }, worker));
  return found.sort((a, b) => a - b);
}

/* ============================================================
   WebSocket 客户端
   ============================================================ */
class Client {
  constructor(socket) {
    this.socket = socket;
    this.raw = Buffer.alloc(0);
    this.session = null;
    this.busy = false;

    socket.on("data", chunk => {
      this.raw = Buffer.concat([this.raw, chunk]);
      const { frames, rest } = decodeFrames(this.raw);
      this.raw = rest;
      for (const f of frames) {
        if (f.opcode === 0x8) { this.destroy(); return; }
        if (f.opcode === 0x1) {
          let msg;
          try { msg = JSON.parse(f.payload.toString("utf8")); } catch (e) { continue; }
          this.handle(msg);
        }
      }
    });
    socket.on("close", () => this.destroy());
    socket.on("error", () => this.destroy());
  }

  send(obj) {
    if (this.socket.destroyed) return;
    try { this.socket.write(encodeFrame(JSON.stringify(obj))); } catch (e) {}
  }

  destroy() {
    if (this.session) this.session.close();
    this.session = null;
    if (!this.socket.destroyed) { try { this.socket.destroy(); } catch (e) {} }
  }

  async handle(msg) {
    switch (msg.type) {
      case "scan": {
        const ports = await scanPorts();
        this.send({ type: "scan_result", ports });
        break;
      }
      case "connect": {
        if (this.session) this.session.close();
        const s = new DeviceSession(msg.port);
        try {
          await s.connect();
          s.buf = "";
          const login = await s.login();
          if (!login.ok) {
            s.close();
            this.send({ type: "error", message: login.message });
            break;
          }
          this.session = s;
          const prompt = (s.buf.match(/[<\[]([^<>\[\]]*)[>\]]\s*$/) || [])[1] || "";
          this.send({ type: "connected", port: msg.port, prompt });
        } catch (e) {
          this.send({ type: "error", message: e.message });
        }
        break;
      }
      case "exec": {
        if (this.busy) { this.send({ type: "error", message: "上一条执行还未结束" }); return; }
        if (!this.session || !this.session.connected) {
          this.send({ type: "error", message: "请先连接设备" });
          return;
        }
        this.busy = true;
        await this.runScript(msg.lines || []);
        this.busy = false;
        break;
      }
      case "probe": {
        // 只读探测：临时连一台设备跑一条命令，把原始回显返回，不影响当前会话
        const port = Number(msg.port);
        if (!port) {
          this.send({ type: "probe_result", port: 0, ok: false, output: "端口无效" });
          return;
        }
        let s = null;
        try {
          s = new DeviceSession(port);
          await s.connect();
          s.buf = "";
          const login = await s.login();
          if (!login.ok) throw new Error(login.message);
          const r = await s.exec(msg.command || "display ip interface brief");
          this.send({ type: "probe_result", port, ok: true, output: r.text });
        } catch (e) {
          this.send({ type: "probe_result", port, ok: false, output: e.message });
        } finally {
          if (s) s.close();
        }
        break;
      }
      case "disconnect": {
        if (this.session) { this.session.close(); this.session = null; }
        this.send({ type: "disconnected" });
        break;
      }
    }
  }

  async runScript(lines) {
    const total = lines.filter(l => l.trim()).length;
    this.send({ type: "start", total });

    let index = 0;
    let skipNextY = false;
    for (const raw of lines) {
      const cmd = raw.replace(/\s+$/, "");
      if (!cmd.trim()) continue;

      // save 之后脚本里的 y 已经由 exec 自动应答，跳过避免重复
      if (skipNextY && /^y$/i.test(cmd.trim())) { skipNextY = false; continue; }
      skipNextY = false;

      index++;
      let result;
      try {
        result = await this.session.exec(cmd);
      } catch (e) {
        this.send({ type: "line", index, total, cmd, output: e.message, ok: false });
        continue;
      }

      let text = cleanEcho(result.text, cmd);
      // nat server 的 global 端口是知名端口时设备会告警并要求 [Y/N]，但 eNSP 控制台无法应答，这条不会生效
      const wellKnown = /well-known port/i.test(text);
      if (wellKnown) {
        text += "\n\n[提示] global 端口是 1024 以下的知名端口，设备要求 [Y/N] 确认但 eNSP 控制台无法应答，这条映射没有生效。请改用 8080、2121 等高位端口映射到内网端口";
      }
      // 改密 / 输入旧密码 / 首次登录改密：不能自动应答，停下来交给人处理
      const pwdPrompt = /password needs to be changed|Change now\?|Please input old password|Please input new password|Please confirm/i.test(text);
      if (pwdPrompt) {
        text += "\n\n[提示] 设备停在改密 / 密码交互，脚本不会自动应答这类提示；请在 eNSP 控制台手工处理（改密后记得 save）再继续。注意 USG 改管理员口令会随 HRP 同步覆盖备机";
      }
      // 幂等脚本里 `undo ip pool xxx` 在地址池本来就不存在时会回 Error: This pool does not exist，
      // 属于无害回显（自动配置脚本重跑时常见），不要标成失败
      const benign = /pool does not exist/i.test(text);
      const bad = !benign && (wellKnown || pwdPrompt || /(Error:|Unrecognized command|Wrong parameter|Incomplete command|Too many parameters|Ambiguous command)/i.test(text));
      this.send({ type: "line", index, total, cmd, output: text, ok: !bad });
      if (/^save$/i.test(cmd.trim()) || wellKnown || pwdPrompt) skipNextY = true;
    }
    this.send({ type: "done", total });
  }
}

/** 去掉回显里的命令本身和尾部提示符 */
function cleanEcho(text, cmd) {
  let out = text.replace(/\r/g, "");
  // 去掉第一行（命令回显）
  const lines = out.split("\n");
  if (lines.length && lines[0].trim() === cmd.trim()) lines.shift();
  // save 的确认字符回显也去掉（连同开头的空行）
  if (/^save$/i.test(cmd.trim())) {
    while (lines.length && /^\s*y?\s*$/i.test(lines[0])) lines.shift();
  }
  // 去掉末尾提示符行
  while (lines.length && /^\s*[<\[]([^<>\[\]]*)[>\]]\s*$/.test(lines[lines.length - 1])) lines.pop();
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/* ============================================================
   启动
   ============================================================ */
server.listen(PORT, () => {
  const cfg = ai.loadAiConfig();
  console.log("");
  console.log("  eNSP 脚本执行服务已启动");
  console.log("  ------------------------------------");
  console.log("  打开浏览器访问:  http://localhost:" + PORT);
  console.log("  设备端口范围:    " + SCAN_FROM + " - " + SCAN_TO);
  console.log("  AI 生成:         " + (cfg.apiKey
    ? "已启用（" + cfg.model + "）"
    : "未配置 key，在 config.json 里填 ai.apiKey 后重启"));
  console.log("");
  console.log("  使用前提：eNSP 已打开拓扑，设备已启动（绿色）");
  console.log("  注意：执行时请关闭 eNSP 里的设备命令行窗口，避免抢占");
  console.log("  按 Ctrl+C 停止服务");
  console.log("");
});

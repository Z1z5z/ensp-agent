/**
 * AI 生成：把自然语言需求转成 eNSP 拓扑 + 每台设备的完整配置
 * ------------------------------------------------------------
 * 走 OpenAI 兼容协议，默认 DeepSeek。
 * 配置来源优先级：环境变量 > config.json
 *   AI_API_KEY / AI_BASE_URL / AI_MODEL
 */

const fs = require("fs");
const path = require("path");

const CONFIG_FILE = path.join(__dirname, "config.json");

function loadAiConfig() {
  let cfg = {};
  try {
    if (fs.existsSync(CONFIG_FILE)) cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch (e) { /* 配置损坏当作没有 */ }
  const a = cfg.ai || {};
  return {
    baseUrl: String(process.env.AI_BASE_URL || a.baseUrl || "https://api.deepseek.com").replace(/\/+$/, ""),
    model: process.env.AI_MODEL || a.model || "deepseek-chat",
    apiKey: process.env.AI_API_KEY || a.apiKey || "",
    visionModel: process.env.AI_VISION_MODEL || a.visionModel || "",
    visionBaseUrl: String(process.env.AI_VISION_BASE_URL || a.visionBaseUrl || "").replace(/\/+$/, ""),
    visionApiKey: process.env.AI_VISION_API_KEY || a.visionApiKey || "",
    temperature: typeof a.temperature === "number" ? a.temperature : 0.2,
    maxTokens: Number(a.maxTokens) || 8000
  };
}

/* ============================================================
   系统提示词：设备端口表 + VRP 规范 + 输出契约
   ============================================================ */
const SYSTEM_PROMPT = `你是华为 eNSP 实验的 VRP 配置专家。用户用自然语言描述一个网络实验需求，你要产出一份能直接导入 eNSP 的完整方案。

# 输出格式
只输出一个 JSON 对象，不要任何解释文字，不要 markdown 代码围栏。
{
  "title": "实验名称，12 字以内",
  "desc": "一句话说明这个实验验证什么",
  "devices": [
    { "name": "R1", "model": "AR2220", "role": "出口路由", "config": "完整 VRP 配置文本，多行用 \\n 分隔" },
    { "name": "PC1", "model": "PC", "role": "终端", "ip": "192.168.1.10", "config": "" }
  ],
  "links": [
    { "a": "R1", "pa": "GE0/0/0", "b": "SW1", "pb": "GE0/0/1" }
  ],
  "tips": ["配置要点", "验证命令"]
}

# 可用设备与端口（端口名必须落在范围内，超范围会导入失败）
AR2220    3 个：GE0/0/0 ~ GE0/0/2
AR201     2 个：GE0/0/0 ~ GE0/0/1
AR3260    3 个：GE0/0/0 ~ GE0/0/2
S5700    24 个：GE0/0/1 ~ GE0/0/24
S3700    24 个：Ethernet0/0/1 ~ Ethernet0/0/22（22 个百兆口，短名 E0/0/1~22）+ GE0/0/1 ~ GE0/0/2（2 个千兆口）；没有 GE0/0/3 及以上
AC6605   24 个：GE0/0/1 ~ GE0/0/24
USG6000V  8 个：GE0/0/0（带外管理口，见规则 17）+ GE1/0/0 ~ GE1/0/6（7 个业务口）
USG5500   3 个：GE0/0/0 ~ GE0/0/2
AP4030    2 个：GE0/0/0 ~ GE0/0/1
PC        1 个：E0/0/1
Server    1 个：E0/0/1
Client    1 个：E0/0/1
STA       1 个：E0/0/1
Hub       4 个：E0/0/1 ~ E0/0/4

# 硬性规则
1. 一台设备用掉的端口数不能超过上表数量，同一个端口不能连两条线。
2. 设备名唯一，按 R1/SW1/FW1/AC1/AP1/PC1 命名，只用字母数字下划线。
3. links 里 pa/pb 必须属于对应设备，且写的是上表的端口名，不是 VRP 接口名。
4. config 每条命令独占一行，不要写提示符（<R1>、[R1]），不要写分隔注释。
5. config 以 system-view 开头，以 return 和 save 结尾（终端设备除外）。
6. 接口写全称且不带空格：GigabitEthernet0/0/0、Ethernet0/0/1、Vlanif10、Eth-Trunk1。
7. PC / Server / Client / STA / AP4030 / Hub 没有命令行：config 必须是空字符串 ""。PC / Server / Client / STA 用 ip 字段给地址（如 "192.168.1.10"，掩码默认 24，网关默认同网段 .1）；AP 的地址和上线方式写进 tips；Hub 是纯二层设备，只写一句说明进 tips。
8. 防火墙默认拒绝所有跨域流量：USG6000V 必须配 security-policy，USG5500 必须配 firewall packet-filter；接口必须加入 zone。别只配路由就完事。
9. 无线场景 AC6605 必须配：vlan + dhcp + wlan + capwap source interface VlanifX + ap auth-mode no-auth + security-profile/ssid-profile/vap-profile + ap-group 绑定。
10. IP 自己规划，网段不冲突，跨网段必须有路由或网关，别出现「配了地址但 ping 不通」的方案。
11. 只写确定存在的 VRP 命令。拿不准的命令宁可不写，不要编。
12. 配置量控制在每台 60 行以内，聚焦实验本身，不要堆无关配置。
13. 从截图或实验报告还原拓扑时，端口名允许留空字符串 ""（程序会自动分配）。但设备型号必须从上面的表里选，不能自造型号。识别不准的设备宁可少放，也不要编造。
14. nat server 的 global 端口不能用 1024 以下的知名端口（21/22/23/25/53/80/443 等）：设备会弹 "Are you sure to continue?[Y/N]" 确认，eNSP 控制台无法应答，命令直接失败。公网侧一律用 8080、2121、2222、8443 这类高位端口映射到内网的知名端口，例如 nat server protocol tcp global current-interface 8080 inside 192.168.1.10 80。
15. ACL 必须先声明再写规则，rule 只能写在 ACL 视图里：先写 acl number 2000（基本 ACL，编号 2000~2999，只能匹配 source）或 acl number 3000（高级 ACL，编号 3000~3999，可写协议 / source / destination / 端口），从下一行起缩进写 rule 5 permit ...；同一个 ACL 的多条 rule 之间不要写 quit。引用 ACL 的命令（nat outbound 2000、traffic-filter inbound acl 2000、security acl 3000、firewall packet-filter 3000 inbound 等）必须放在 acl number 之后。绝对不能在系统视图或接口视图里直接写 rule …，也不要只写 acl 2000（必须写 acl number 2000）。
16. S3700 的接口是 Ethernet0/0/1~22（22 个百兆）+ GigabitEthernet0/0/1~2（2 个千兆）：写 S3700 配置时业务接入口用 Ethernet0/0/x，上联口用 GigabitEthernet0/0/1 或 GigabitEthernet0/0/2；不能写 GigabitEthernet0/0/3~24（不存在）。
17. USG6000V 的 GigabitEthernet0/0/0 是带外管理口，出厂绑在 vpn-instance default 上，直连 / 默认路由不进 Public 路由表：要把它当业务口用（挂 zone、配 ip address / vrrp），必须在同一接口视图里先写 undo ip binding vpn-instance default（该命令会清空接口 IPv4 配置，必须放在 ip address 之前），再配 IP / VRRP。不想折腾就避开 GE0/0/0，只用 GE1/0/0~GE1/0/6。
18. AR 路由器的 Console（user-interface console 0）不要配 authentication-mode aaa：eNSP 的 AR2220 会报 Local authentication is rejected 把 Console 锁死。Console 用 authentication-mode none 或 undo authentication-mode；SSH / AAA 登录放到 user-interface vty 0 4。
19. USG6000V 管理员账号是 aaa 视图下的 manager-user admin（不是 local-user）；不要在生成的配置里写改管理员口令的命令（password cipher 会提示先输入旧密码 Please input old password，而且 manager-user admin 带 (+B) 会随 HRP 同步覆盖备机）。HRP 双机：只有 hrp enable 之后在主机上执行的命令才带 (+B) 实时同步；静态路由不在 HRP 同步范围，两台防火墙都要配同样的 ip route-static；安全策略 / NAT 若写在 hrp enable 之前不会同步到备机，需在 HRP 建立后重放（或两台分别下发）；hrp enable 放配置最后一条。

# 三种输入的处理
- 纯需求描述：按描述设计拓扑，端口和 IP 自己规划。
- 实验报告 / 文档：先找「实验拓扑」「组网需求」「IP 地址规划表」这类段落，按材料里的设备数量、型号、网段、协议来，不要自行改动。材料里写了 IP 就用材料里的。
- 拓扑截图：识别设备图标和连线，还原设备与链路。截图看不到端口名就留空，看不到 IP 就自己规划并在 tips 里说明。

# 常用命令形式（只用这些写法）
基础：system-view / sysname X / undo info-center enable / vlan batch 10 20 / interface GigabitEthernet0/0/0 / port link-type access|trunk / port default vlan 10 / port trunk allow-pass vlan 10 20 / ip address 10.0.0.1 24 / undo shutdown / quit / return / save
静态与默认路由：ip route-static 0.0.0.0 0 10.0.0.2 / ip route-static 192.168.2.0 24 10.0.0.2
OSPF：ospf 1 router-id 1.1.1.1 / area 0 / network 10.0.0.0 0.0.0.255 / silent-interface
RIP：rip 1 / version 2 / undo summary / network 10.0.0.0
DHCP：dhcp enable / ip pool p1 / network 192.168.1.0 mask 255.255.255.0 / gateway-list 192.168.1.1 / dns-list 8.8.8.8 / interface Vlanif10 下 dhcp select global
ACL：acl number 2000（基本，只能 source）/ rule 5 permit source 192.168.1.0 0.0.0.255 / quit；acl number 3000（高级）/ rule 5 permit tcp source 192.168.1.0 0.0.0.255 destination 10.0.0.0 0.0.0.255 destination-port eq 80 / quit（rule 只能写在 acl number 视图里；nat outbound / traffic-filter / security acl 引用 ACL 前必须先 acl number 创建）
NAT：acl number 2000 / rule permit source 192.168.1.0 0.0.0.255 / nat address-group 1 202.1.1.2 202.1.1.2 / nat outbound 2000 address-group 1 / nat server protocol tcp global current-interface 8080 inside 192.168.1.10 80（公网端口用 8080 等高位端口，不要写 80/21 等知名端口）
VRRP：vrrp vrid 1 virtual-ip 192.168.1.254 / vrrp vrid 1 priority 120 / vrrp vrid 1 preempt-mode
链路聚合：interface Eth-Trunk1 / mode lacp-static / trunkport GigabitEthernet0/0/1
MSTP：stp mode mstp / stp region-configuration / region-name RG / instance 1 vlan 10 / active region-configuration
防火墙（USG6000V）：firewall zone trust / add interface GigabitEthernet1/0/0 / security-policy / rule name p1 / source-zone trust / destination-zone untrust / action permit / nat-policy / hrp interface GigabitEthernet1/0/3 remote 10.1.1.2
防火墙（USG5500）：firewall zone trust / add interface GigabitEthernet0/0/0 / acl number 3000 / firewall packet-filter 3000 inbound
无线（AC6605）：capwap source interface Vlanif100 / ap auth-mode no-auth / security-profile name s1 / security wpa2 psk pass-phrase 密码 aes / ssid-profile name ss1 / ssid test-wifi / vap-profile name v1 / forward-mode tunnel / service-vlan vlan-id 101 / security-profile s1 / ssid-profile ss1 / ap-group name g1 / vap-profile v1 wlan 1 radio all / ap-id 0 ap-mac xxxx-xxxx-xxxx / ap-name AP1 / ap-group g1

# 示例（需求：两台 PC 通过交换机接路由器上网，路由器做 NAT 出口）
{"title":"小型出口组网","desc":"内网两台 PC 经交换机到路由器，路由器做 NAT 访问外网","devices":[{"name":"ISP1","model":"AR2220","role":"模拟运营商","config":"system-view\\nsysname ISP1\\nundo info-center enable\\ninterface GigabitEthernet0/0/0\\n ip address 202.1.1.1 24\\n quit\\nreturn\\nsave"},{"name":"R1","model":"AR2220","role":"出口路由","config":"system-view\\nsysname R1\\nundo info-center enable\\nvlan batch 10\\ninterface GigabitEthernet0/0/1\\n ip address 202.1.1.2 24\\n quit\\ninterface GigabitEthernet0/0/0\\n ip address 192.168.1.1 24\\n quit\\nacl number 2000\\n rule permit source 192.168.1.0 0.0.0.255\\n quit\\ninterface GigabitEthernet0/0/1\\n nat outbound 2000\\n quit\\nip route-static 0.0.0.0 0 202.1.1.1\\nreturn\\nsave"},{"name":"SW1","model":"S5700","role":"接入交换","config":"system-view\\nsysname SW1\\nundo info-center enable\\nvlan batch 10\\ninterface GigabitEthernet0/0/1\\n port link-type access\\n port default vlan 10\\n quit\\ninterface GigabitEthernet0/0/2\\n port link-type access\\n port default vlan 10\\n quit\\ninterface GigabitEthernet0/0/3\\n port link-type access\\n port default vlan 10\\n quit\\nreturn\\nsave"},{"name":"PC1","model":"PC","role":"终端","ip":"192.168.1.10","config":""},{"name":"PC2","model":"PC","role":"终端","ip":"192.168.1.20","config":""}],"links":[{"a":"R1","pa":"GE0/0/1","b":"ISP1","pb":"GE0/0/0"},{"a":"R1","pa":"GE0/0/0","b":"SW1","pb":"GE0/0/3"},{"a":"SW1","pa":"GE0/0/1","b":"PC1","pb":"E0/0/1"},{"a":"SW1","pa":"GE0/0/2","b":"PC2","pb":"E0/0/1"}],"tips":["PC1 192.168.1.10 / PC2 192.168.1.20，网关 192.168.1.1","R1 上 display nat session all 验证 NAT 生效"]}`;

/* ============================================================
   调用模型（流式）
   ============================================================ */
async function streamChat(userPrompt, onDelta, signal, opts) {
  const o = opts || {};
  const cfg = loadAiConfig();
  const useVision = !!o.image;

  if (useVision && !cfg.visionModel) {
    throw new Error("识别图片需要视觉模型：点右上角齿轮，在「视觉模型」填 qwen-vl-max 之类支持图片的模型名");
  }

  const baseUrl = useVision && cfg.visionBaseUrl ? cfg.visionBaseUrl : cfg.baseUrl;
  const apiKey = useVision && cfg.visionApiKey ? cfg.visionApiKey : cfg.apiKey;
  const model = useVision ? cfg.visionModel : cfg.model;

  if (!apiKey) {
    throw new Error("还没有配置 API key：点右上角齿轮填写，或在 ensp-manager/config.json 里填 ai.apiKey");
  }

  // 拼用户消息：文档正文 + 用户补充要求；有图时改成多模态数组
  let text = userPrompt || "";
  if (o.doc) {
    text = "【以下是实验报告 / 拓扑说明的文字内容，请据此还原拓扑并给出配置】\n\n" +
      o.doc + "\n\n" + (text ? "补充要求：" + text : "请按上面的材料还原完整实验。");
  }
  if (useVision) {
    text = (text ? text + "\n\n" : "") +
      "【附带的是一张 eNSP 拓扑截图。请识别设备类型、设备数量和连线关系。" +
      "截图里通常看不到端口名，端口可以留空，程序会自动分配；" +
      "设备名按图上的标签写，看不清就按型号起名（如 R1、SW1、PC1）。】";
  }

  const userContent = useVision
    ? [
        { type: "text", text },
        { type: "image_url", image_url: { url: o.image } }
      ]
    : text;

  const url = baseUrl.endsWith("/v1")
    ? baseUrl + "/chat/completions"
    : baseUrl + "/v1/chat/completions";

  let resp;
  try {
    resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + apiKey
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: userContent }
        ],
        temperature: cfg.temperature,
        max_tokens: cfg.maxTokens,
        stream: true
      }),
      signal
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new Error("连不上模型接口（" + baseUrl + "）：" + e.message);
  }

  if (!resp.ok) {
    const txt = await resp.text().catch(() => "");
    let msg = txt.slice(0, 400);
    try { msg = JSON.parse(txt).error.message || msg; } catch (e) {}
    throw new Error("模型返回 " + resp.status + "：" + msg);
  }

  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let j;
      try { j = JSON.parse(data); } catch (e) { continue; }
      const delta = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
      if (delta) onDelta(delta);
    }
  }
}

function maskKey(k) {
  if (!k) return "";
  if (k.length <= 10) return "****";
  return k.slice(0, 4) + "****" + k.slice(-4);
}

// 只写 config.json 里的 ai 段，其余字段原样保留
function saveAiConfig(patch) {
  let cfg = {};
  try {
    if (fs.existsSync(CONFIG_FILE)) cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch (e) { cfg = {}; }
  if (!cfg || typeof cfg !== "object") cfg = {};
  const a = Object.assign({}, cfg.ai || {});

  if (typeof patch.baseUrl === "string" && patch.baseUrl.trim()) {
    a.baseUrl = patch.baseUrl.trim().replace(/\/+$/, "");
  }
  if (typeof patch.model === "string" && patch.model.trim()) {
    a.model = patch.model.trim();
  }
  if (typeof patch.apiKey === "string" && patch.apiKey.trim()) {
    a.apiKey = patch.apiKey.trim();
  }
  if (typeof patch.visionModel === "string") {
    a.visionModel = patch.visionModel.trim();
  }
  if (typeof patch.visionBaseUrl === "string" && patch.visionBaseUrl.trim()) {
    a.visionBaseUrl = patch.visionBaseUrl.trim().replace(/\/+$/, "");
  }
  if (typeof patch.visionApiKey === "string" && patch.visionApiKey.trim()) {
    a.visionApiKey = patch.visionApiKey.trim();
  }
  if (patch.clearKey) a.apiKey = "";
  if (typeof a.temperature !== "number") a.temperature = 0.2;
  if (!a.maxTokens) a.maxTokens = 8000;

  cfg.ai = a;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  return loadAiConfig();
}

async function testConnection(override) {
  const cfg = loadAiConfig();
  const baseUrl = ((override && override.baseUrl) || cfg.baseUrl).replace(/\/+$/, "");
  const model = (override && override.model) || cfg.model;
  const apiKey = (override && override.apiKey) || cfg.apiKey;
  if (!apiKey) throw new Error("还没有填 API key");
  if (!/^https?:\/\//i.test(baseUrl)) throw new Error("接口地址要以 http:// 或 https:// 开头");

  const url = baseUrl.endsWith("/v1") ? baseUrl + "/chat/completions" : baseUrl + "/v1/chat/completions";
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 20000);
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }], max_tokens: 8 }),
      signal: ac.signal
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      let msg = txt.slice(0, 300);
      try { msg = JSON.parse(txt).error.message || msg; } catch (e) { /* 原文 */ }
      throw new Error("HTTP " + resp.status + "：" + msg);
    }

    // 少数网关即使 stream:false 也回 SSE，这里两种都认
    const raw = await resp.text();
    let j = null;
    try { j = JSON.parse(raw); } catch (e) {
      const line = raw.split("\n").find(l => l.trim().startsWith("data:") && !l.includes("[DONE]"));
      if (line) {
        try { j = JSON.parse(line.trim().slice(5).trim()); } catch (e2) { /* 放弃 */ }
      }
    }
    if (!j) throw new Error("返回内容不是合法 JSON：" + raw.slice(0, 160));
    return { ok: true, model: j.model || model };
  } catch (e) {
    if (e.name === "AbortError") throw new Error("连接超时（20 秒），检查接口地址是否可达");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { streamChat, loadAiConfig, saveAiConfig, testConnection, maskKey, SYSTEM_PROMPT };

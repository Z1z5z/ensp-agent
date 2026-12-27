# eNSP Manager

华为 eNSP 实验的**配置脚本生成 + 拓扑生成 + 一键执行**工具。

单文件网页，零依赖；自由拖拽拓扑、读取已有 `.topo` 与 `.cfg`、一键下发到 eNSP，还带 AI 生成。
生成的每一条命令都按本机 eNSP 的 VRP 版本核对过，并用 eNSP 自带的命令库做过语法校验。
（内置的 13 个示例场景已全部移除，现在专注「已有拓扑 + 配置 + 执行」的工作流。）

当前版本 **v1.2.1**　·　需要 Node.js（仅执行功能需要）　·　`npm install` 不需要

---

## 目录

- [这是什么](#这是什么)
- [快速开始](#快速开始)
- [功能](#功能)
- [命令核对基准](#命令核对基准)
- [设备支持](#设备支持)
- [常见问题](#常见问题)
- [目录结构](#目录结构)
- [接入 WorkBuddy / MCP](#接入-workbuddy--mcp)
- [已知限制](#已知限制)

---

## 这是什么

核心能力：

| 能力 | 说明 |
|---|---|
| **读配置** | 读取其他 AI / eNSP 生成的 `.cfg`、`vrpcfg.cfg`、`vrpcfg.zip`，按 sysname 挂到已打开拓扑里的同名设备，带命令自检 |
| **出拓扑** | 自由拖拽设备连线，或在画布上改已有 `.topo`，导出 eNSP 可直接打开的 `.topo` |
| **AI 生成** | 用一句话描述需求，生成拓扑 + 每台设备的完整 VRP 配置 |
| **能执行** | 把选中设备的配置逐条下发到运行中的 eNSP 设备，实时看回显 |

---

## 快速开始

### 方式一：只生成，不执行（双击即用）

双击 `index.html`，浏览器打开就能用。搭拓扑、读取 `.topo` / `.cfg`、查看命令自检、下载 `.cfg` 和 `.topo`。

这种方式**不能用执行功能**——浏览器无法直接访问本地端口。

### 方式二：生成 + 执行（推荐）

1. 双击 `start.bat`（或在本目录执行 `node server.js`）
2. 浏览器打开 http://localhost:8080
3. 打开 eNSP，加载拓扑，启动设备（等图标变绿）
4. 网页里「读取 .topo」打开已有拓扑（或在画布里拖出拓扑 →「下载 .topo」→ 用 eNSP 打开）→ 启动设备
5. 「读取 .cfg」把其他 AI 生成的配置挂到拓扑里的同名设备 → 选中设备 →「执行选中设备」

需要本机装了 Node.js（[下载](https://nodejs.org)），不需要 `npm install`，零依赖。

---

## 功能

### 自由拓扑编辑器（默认主界面）

打开页面直接进入画布。

1. 左侧设备库点一下 → 设备进画布
2. 拖动节点摆位置
3. 点「连线」→ 依次点两台设备 → 自动挑两端第一个空闲端口连上（端口占用情况右侧实时显示）
4. 选中设备后右侧可改设备名、给终端填 IP / 掩码 / 网关
5. 「下载 .topo」→ eNSP 直接打开；「下载配置」→ 每台设备一份配置
6. 「执行选中设备」→ 扫描端口、自动选中该设备对应的 telnet 端口、逐条下发

要点：

- **连线端口常显**：每条线两端都标着端口名，不用选中设备才看得见
- 设备名必须唯一且非空，重名会标红，导出时也会拦下来
- 端口不够时会提示（AR2220 只有 3 个 GE，PC 只有 1 个以太口）
- 画布内容存在浏览器 localStorage，刷新不丢；「清空」可重来
- 右侧「登录端口」是这台设备在 `.topo` 里分配到的 `com_port`，eNSP 打开后就是 `127.0.0.1:这个端口`

### 读取已有拓扑（`.topo` 反向导入）

工具栏工具栏点「读取 .topo」，选一个 eNSP 存过的拓扑文件；也可以直接把 `.topo` 拖进画布。

读进来的是：

- **设备**：型号、名字、位置（用文件里的 `cx/cy`，整体缩放到画布内）
- **连线**：两端端口名（把 eNSP 内部的 0 基索引反算回 `GE0/0/1`）
- **终端地址**：从 `settings` 里的 `-simpc_ip` / `-simpc_mask` / `-simpc_gateway` 抠出来
- **网段**：按二层连通域分组（同一台交换机下的链路算一个广播域），用终端静态地址反推 CIDR 与 VLAN

读完后可以直接「IP 规划」补全接口地址、「下载配置」、「下载 .topo」重新导出。

几点说明：

- `.topo` **只存拓扑和终端地址，不存设备配置**。读回来的路由器 / 交换机配置是按「网段 + 拓扑」重新推的，不是你原来敲的那份
- 型号不在支持列表时按同系列归一（AR1220 → AR2220、AC6005 → AC6605、Laptop → PC），并在提示里列出
- 老 eNSP 偶尔把文件存成 ANSI，读取时自动从 UTF-8 退回 GBK
- 端口名按设备型号的端口规则反算，个别型号（如 USG6000V 的 `GE0/0/0`）已单独处理

### 读取配置文件（`.cfg` / `vrpcfg.cfg` / `vrpcfg.zip`）

**用途：把其他 AI / eNSP 生成的配置直接用来配置已打开拓扑里的设备。** 先「读取 .topo」把拓扑打开，再点「读取 .cfg」选一个或多个配置文件（也可以把 `.cfg` / `vrpcfg.zip` 拖进画布）。

- 每份配置按 `sysname`（没有则用文件名）去匹配画布上已有的设备名，**匹配上就把配置挂到那台设备的 `aiConfig`，不会新建任何设备**
- 画布为空时会提示先「读取 .topo」；配置里的设备名在画布上找不到时，提示里会列出画布现有的设备名
- 匹配后自动选中刚挂上配置的设备，右侧「设备配置」可展开看全文与行数，下方直接给出 `vrpLint` 自检结果（报错 / 提醒的行号与原因），然后「执行选中设备」即可下发
- 认两种格式：eNSP `display current-configuration` 存档（`[V200R003C00]` 开头、顶层命令带一个前导空格、`#` 分节）和手写脚本片段（缺 `system-view` 会自动补在开头）
- 自动识别配置所属型号（仅用于自检）：`security-policy` / `hrp` → USG6000V，`firewall packet-filter` → USG5500，`capwap source` / `vap-profile` → AC6605，含 `Ethernet0/0/x` 的交换配置 → S3700，其余交换配置 → S5700，路由器 → AR2220
- 支持一次多选；`.zip`（eNSP 的 `vrpcfg.zip`）会取里面的 `vrpcfg.cfg`；GBK / ANSI 编码自动兼容

### 读取每台设备每个接口的地址

点「读取地址」，程序挨个连到画布上的设备，跑 `display ip interface brief`，把每个接口的真实地址读回来。

**为什么要连设备读**：`.topo` 里只存拓扑和终端启动参数，**不存路由器 / 交换机的配置**，接口地址只能问设备本身。

读完会：

- 把地址写进每个端口的「接口地址」字段，配置生成时直接用
- 按真实地址重建网段表（VLAN 号优先沿用 `VlanifN` 的编号）
- 打开「地址一览」，表格列出 设备 / 型号 / 接口 / IP / 掩码 / 网段 / 来源

只收物理口和 `Vlanif`，`NULL0`、`LoopBack`、`unassigned` 会跳过。

「地址一览」随时可以点开，不依赖有没有读过地址；没读到的设备显示 `—`。表格可一键复制成 TSV，粘进 Excel 直接分列。

前提：eNSP 已打开、设备已启动（绿色）、用 `node server.js` 启动的页面。
终端（PC / Server / Client / STA）没有命令行，地址本来就写在 `.topo` 里，会自动带出来。

### 标注切换：让拓扑不那么乱

工具栏那个下拉框控制连线标注显示什么：

| 模式 | 连线两端显示 |
|---|---|
| 标注：端口 | `GE0/0/1`（默认） |
| 标注：IP | `192.168.20.1/24`，没地址的退回端口名 |
| 标注：端口+IP | `GE0/0/1 192.168.20.1/24` |
| 标注：隐藏 | 什么都不显示 |

选择记在 localStorage，刷新后保持。隐藏模式下**选中某台设备时它自己的端口标注仍会显示**。

另外两个细节：

- 一台设备接的口超过 5 个时，标注沿各自的连线错开落点，不会全叠在节点边上
- 标注放不下（会横穿到对面设备框下面）时自动挪到连线中段

### IP 规划

工具栏点「IP 规划」，给链路分网段，地址自动算好并写进配置。

**网段表**：每个网段有名称、CIDR（如 `192.168.10.0/24`）、VLAN 号。可以手动加，也可以点「自动分配」。

**自动分配按连通域合并**：挂在同一台交换机上的多条链路视为同一个网段。所以「路由器 → 交换机 → 三台终端」会生成一个网段，而不是三个。

**取址规则**：

| 设备 | 取址 |
|---|---|
| 路由器 / 防火墙 / AC | `.1` |
| 交换机（同网段只占一个，对应 Vlanif） | `.1` |
| 终端（PC / Server / Client / STA） | `.10` 起递增 |
| AP | 不分配（走 CAPWAP 上线） |

**交换机分两种处理**：

- 网段里**有**路由器 / 防火墙 / AC → 交换机只做二层接入，端口 `port link-type access` + `port default vlan N`，不配 Vlanif（网关在上游设备上）
- 网段里**没有**三层设备 → 交换机起 `interface VlanifN` 并配网关地址

分配结果写进三处：配置脚本的 `ip address`、属性面板的端口列表、`.topo` 里终端的 `settings`。

### 手动指定接口地址

IP 规划是批量自动，单个接口想自己定也行——选中设备后，右侧端口列表里每个**已连线**的端口都有输入框：

```
GE0/0/0  [192.168.10.1/24]  → SW1
GE0/0/1  [            ]     → PC1
```

三种写法都认：

| 写法 | 结果 |
|---|---|
| `192.168.10.1/24` | 掩码 255.255.255.0 |
| `192.168.10.1 255.255.255.0` | 同上 |
| `192.168.10.1` | 失焦后自动补成 `/24` |

- 灰色 placeholder 是**自动规划的值**，空着就用它
- 填了之后变蓝高亮，表示手动指定
- 清空即恢复自动；格式不对会标红并提示正确写法

路由器、防火墙、AC、交换机都能填；PC / Server / Client / STA 用上方单独的 IP / 掩码 / 网关字段；AP 和 Hub 没有可配地址。

### AI 生成

点右上角「AI 生成」，用一句话描述需求，模型直接产出**拓扑 + 每台设备的完整配置**。

#### 配置：在网页里填

点弹层右上角的齿轮，填四项后保存：

| 字段 | 例子 |
|---|---|
| 接口地址 | `https://api.deepseek.com` |
| 模型 | `deepseek-chat` |
| API Key | `sk-...` |
| 视觉模型 | `qwen-vl-max`（只在上传截图时需要，可留空） |

保存后立即生效，**不用重启服务**。旁边有「测试连接」，会发一个极小请求验证 key 和地址。

Key 写到本机的 `config.json`，网页读不到它（直接访问 `/config.json` 返回 403），页面上只显示 `sk-m****abcd`。改 key 的接口只接受本机请求，局域网里其他机器改不了。

#### 也可以改文件

复制 `config.example.json` 为 `config.json` 手填：

```json
{
  "ai": {
    "baseUrl": "https://api.deepseek.com",
    "model": "deepseek-chat",
    "apiKey": "sk-你的key",
    "visionModel": "qwen-vl-max",
    "temperature": 0.2,
    "maxTokens": 8000
  }
}
```

`visionModel` 可以不填，只是不能上传截图。视觉模型和主模型不在同一平台时，再加 `visionBaseUrl` / `visionApiKey`。

环境变量优先级最高：

```bash
AI_API_KEY=sk-xxx AI_MODEL=deepseek-chat node server.js
```

**用环境变量启动时，网页里改的 key 不生效**（配置区会提示）。

#### 换模型

任何 OpenAI 兼容接口都能用：

| 服务 | 接口地址 | 模型 |
|---|---|---|
| DeepSeek | `https://api.deepseek.com` | `deepseek-chat` |
| 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode` | `qwen-plus` |
| Kimi | `https://api.moonshot.cn` | `moonshot-v1-8k` |
| 本地 Ollama | `http://localhost:11434` | `qwen2.5:14b` |

接口地址填到 `/v1` 或不填都行，程序会自动补 `/v1/chat/completions`。

#### 上传报告或拓扑图

| 格式 | 处理方式 |
|---|---|
| `.docx` | 浏览器里直接解压提取文字（零依赖），表格内容也保留 |
| `.txt` / `.md` / `.cfg` / `.log` | 直接读文本 |
| 截图（png / jpg / webp / bmp） | 走**视觉模型**识别设备与连线 |

**上传文档**：从报告里找「实验拓扑」「IP 地址规划」「配置要求」这类段落，按材料里的设备数量、型号、网段、协议来，不自行改动。材料里写了 IP 就用材料里的。

**上传截图**：识别设备图标和连线关系。截图里通常看不到端口名，所以**端口留空由程序自动分配**（落地时提示「已自动分配 N 个端口」）。设备名按图上标签写，看不清就按型号起名。

图片需要视觉模型：

| 服务 | 视觉模型 |
|---|---|
| 通义千问 | `qwen-vl-max` |
| Kimi | `moonshot-v1-8k-vision-preview` |
| OpenAI | `gpt-4o` |

上传的文件只在本机浏览器里解析，正文和图片会随请求发给模型服务商，不落盘。

#### 生成结果会先过一遍校验

| 检查项 | 处理 |
|---|---|
| 型号不在支持列表 | 拦下 |
| 端口越界（比如给 AR2220 用 GE0/0/9） | 拦下 |
| 设备名重复或为空 | 拦下 |
| 连线指向不存在的设备 | 拦下 |
| 含 `reset saved-configuration` / `reboot` 等危险命令 | 拦下 |
| 配置没以 `system-view` 开头 | 警告 |
| 同一端口连了多条线 | 警告 |
| IP 格式可疑 | 警告 |

**端口留空是允许的**，落地时按空闲端口自动分配，端口耗尽的那条线会被跳过。有拦截项时「应用到画布」不出现。

模型能保证：组网规划、网段划分、VRP 配置编写、防火墙 zone 与策略、WLAN 的 AC/AP 配置链。
模型不保证：命令 100% 正确。提示词里给了端口表和常用命令清单来压幻觉，但**执行前请在属性面板展开「AI 配置」核对**，或先只下载 `.cfg` 人工检查。

### 一键执行

eNSP 每台设备的 console 都映射到一个本地 telnet 端口，端口号就是 `.topo` 里每台设备的 `com_port`（默认从 2000 开始）。`server.js` 通过 WebSocket 把这些端口桥接给浏览器，所以网页能逐条下发命令并实时看回显。

执行时每条命令标注结果：

- ✓ 执行成功
- ✗ 回显里出现 `Error:` / `Unrecognized command` 等关键字

`save` 的 `[Y/N]` 确认会自动应答，脚本里紧跟的 `y` 会被跳过，不会重复确认。

**登录界面 / 首次改密**：防火墙和开了 AAA 的设备连上后可能停在 `Username:` / `Password:`。可以在启动服务前设置环境变量 `ENSP_USER`、`ENSP_PASSWORD` 让工具自动登录（只尝试一次，失败立即停止，避免 USG 连续失败 3 次锁定约 5 分钟）；不设置时会在执行面板提示「设备停在登录界面，请先在 eNSP 控制台手工登录」。遇到 `The password needs to be changed` / `Please input old password` 这类改密交互时脚本不会自动回 `y`，会停下并提示去 eNSP 控制台手工处理（USG 的 `manager-user admin` 改密还会随 HRP 同步覆盖备机）。

**执行前必读**

- **设备必须已启动**（eNSP 里图标是绿色），否则端口不监听
- **关闭 eNSP 里的设备命令行窗口**，否则会和我们抢占同一个 console
- **不要在 eNSP 外面用 VBoxManage 操作 eNSP 的虚拟机**：会造成 eNSP 控制台串口失同步（console 只回 `#`）或再启动时报「错误代码 40」，在 eNSP 客户端里停止再启动设备（或关闭重开 `.topo`）即可恢复
- **USG6000V 改管理员口令要手工做**：`manager-user admin` 在 AAA 视图下，`password cipher` 会要求先输入旧密码；它是 HRP `(+B)` 同步项，一端改了会覆盖另一端。自动下发的 `.cfg` 里不要带口令行
- 端口扫描范围默认 2000-2100。扫不到就手动在页面上选
- 部分 Windows 机器保留 1956-2155 端口段（Hyper-V / WSL 所致），此时 eNSP 可能用其他端口

### 命令自检

每张设备卡片右上角显示：

| 标记 | 含义 |
|---|---|
| **命令已核对**（绿） | 全部通过 |
| **N 处会报错**（黄） | 展开可见行号与原因 |
| **N 处提醒**（黄） | 不影响执行，但建议改 |

自检规则：

| 规则 | 级别 |
|---|---|
| 接口名带空格（`interface Vlanif 10`） | 报错 |
| 端口号越界（如 S5700 只有 1~24 号口） | 报错 |
| 交换机 / AC 物理口配 `ip address` | 报错，应配在 Vlanif 上 |
| 平台命令混用（防火墙上写 `port link-type`、交换机上写 `nat outbound`） | 报错 |
| `nat server` 缺映射名称（仅 USG6000V） | 报错 |
| `nat server` 的 global 端口是 1024 以下知名端口（设备要求 `[Y/N]`，eNSP 无法应答） | 报错 |
| ACL 的 `rule` 写在 ACL 视图外（漏写 `acl number`、写在它之前、`quit` 后没重新进入） | 报错 |
| `nat outbound` / `traffic-filter` / `security acl` 等引用的 ACL 还没用 `acl number` 创建（含命名 ACL `acl name`、VTY 的 `acl 2000 inbound`） | 报错 |
| 基本 ACL（2000~2999）里写协议或 `destination` | 报错 |
| `port default vlan` 前未创建 VLAN | 报错 |
| S3700 端口越界（只有 `Ethernet0/0/1~22` + `GigabitEthernet0/0/1~2`） | 报错 |
| AR 的 Console（`user-interface console 0`）配 `authentication-mode aaa`（eNSP 会 Local authentication is rejected 锁死 Console） | 报错 |
| USG6000V 写 `local-user`（管理员账号是 `manager-user admin`）或把 `manager-user admin password …` 整行下发 | 报错 |
| USG6000V 的 `GigabitEthernet0/0/0` 配了 IP 但没先 `undo ip binding vpn-instance default`（带外管理口，默认在 vpn-instance default，路由不进 Public） | 报错 |
| `undo ip binding vpn-instance default` 写在 `ip address` 之后（会清空已配的 IPv4） | 提醒 |
| USG6000V 配了 `hrp enable`：之前的 `security-policy` / `nat-policy` 不会自动同步到备机 | 提醒 |
| USG6000V 配了 `hrp enable` 还写了 `ip route-static`（HRP 不同步静态路由，备机要单独配） | 提醒 |
| trunk 口没 `allow-pass` | 提醒 |
| 子接口号与 `dot1q vid` 不一致 | 提醒 |
| 末尾没 `save` | 提醒 |

> 接口名带空格的规则对 USG6000V 不生效：实机接受 `interface LoopBack 0`、`hrp interface GigabitEthernet 1/0/2 remote …` 这类写法。

终端（PC / Server / Client / Laptop / STA）、AP、Hub 没有命令行，不参与校验。

---

## 命令核对基准

生成出来的配置**逐条按本机 eNSP 的 VRP 语法核对过**，不是凭印象写的。

| 设备 | 实际版本 |
|---|---|
| eNSP | 1.3.00.100 |
| AR2220 | VRP V200R003C00 |
| S5700 / S3700 | VRP V500R007C02B110（`info_desc.res` 报 V500R008C00B00B） |
| AC6605 | VRP V200R005（WLAN AC） |
| USG6000V | V500R005C10SPC300 |
| USG5500 | V300（eNSP 已标注「只做保留、不再维护」） |

### 用官方命令库做的校验

eNSP 安装目录里带着每个设备的命令语法库：

```
D:\eNSP\vboxserver\devices\LSW\s5700\commands.xml   24914 条语法模板
```

`mcp/test-cmdlib.js` 把模板编译成正则（`INTEGER<1-4094>` 这类连数值范围一起校验），
再把生成出来的每一行命令拿去比对。

判定策略（库只收录了部分命令，不能「没匹配上就报错」）：

- 命令头 ≥2 个词 → 严格：生成的行必须匹配
- 命令头只有 1 个词（`port` / `rule` / `stp`）→ 只用于确认
- 命令头不在库里（`interface` / `ip address` / `save`）→ 跳过

**结果**：本机 115 个 `.topo`（108 个可解析，含 eNSP 自带官方实验拓扑），共 8566 行命令，
其中 2677 行可被官方库判定，**不匹配 0 行**。反例 `port default vlan 5000`（超出 1-4094）、
`stp mode foo` 都能被抓出。

### 已经修掉的坑

**1. 接口名中间不能有空格**（影响最大，107 处）

VRP 用空格切分参数，`interface Vlanif 10` 会被解析成三个词直接报错，后面的 `ip address`、`port default vlan` 全部跟着失败。这就是三层交换、AC、防火墙场景「一配就报错」的主因。

```diff
- interface Vlanif 10
+ interface Vlanif10
- interface GigabitEthernet 0/0/1
+ interface GigabitEthernet0/0/1
- interface LoopBack 0
+ interface LoopBack0
- interface Eth-Trunk 1
+ interface Eth-Trunk1
```

同类一起改的还有 `trunkport`、`add interface`、`hrp interface`、`hrp track interface`、`capwap source interface` 后面的接口名。

**2. USG6000V 的 `nat server` 必须带映射名称**

```diff
- nat server protocol tcp global 200.1.1.1 8080 inside 192.168.1.100 80
+ nat server NAT_WEB protocol tcp global 200.1.1.1 8080 inside 192.168.1.100 80
```

少了名称，VRP 会把 `protocol` 当成名字。服务器映射要能被外网访问，安全策略还得补一条 `untrust → trust` 放行。

**3. USG5500 没有 `security-policy`**

它是 V300 体系，域间策略用 `firewall packet-filter` / `policy interzone`。原来那条 `firewall packet-filter 3000 inbound` 是**接口视图**命令，放在系统视图下必然报错：

```diff
- firewall packet-filter 3000 inbound
+ firewall packet-filter default permit interzone trust untrust direction outbound
```

**4. AC6605 的物理口不能直接配 IP**

AC6605 物理口默认是二层口，`ip address` 会被拒。现在和交换机一样：`vlan batch` → `interface VlanifN` 配地址 → 物理口 `port link-type access` + `port default vlan N`。

**5. 纯二层交换机会漏 `vlan batch`**

交换机只做接入（自己不拿 IP）时，之前不生成 `vlan batch`。现在按接入端口用到的 VLAN 一起生成。

---

## 设备支持

| 型号 | 端口 | 能配 IP | 说明 |
|---|---|---|---|
| AR2220 | 3 × GE0/0/0~2 | 是 | 主力路由器 |
| AR201 | 2 × GE0/0/0~1 | 是 | 小路由器 |
| AR3260 | 3 × GE0/0/0~2 | 是 | 多业务路由器 |
| S5700 | 24 × GE0/0/1~24 | 是 | 三层交换机 |
| S3700 | 22 × Ethernet0/0/1~22 + 2 × GE0/0/1~2 | 是 | 二层交换机（eNSP 实际端口：22 个百兆 + 2 个千兆上联口） |
| USG6000V | 1 × GE0/0/0 + 7 × GE1/0/0~6 | 是 | 防火墙，默认拒绝跨域；GE0/0/0 是带外管理口，默认绑 vpn-instance default，做业务口需先 undo ip binding |
| USG5500 | 3 × GE0/0/0~2 | 是 | 老防火墙，V300 体系 |
| AC6605 | 24 × GE0/0/1~24 | 是 | 无线 AC，物理口是二层口 |
| AP4030 | 2 × GE0/0/0~1 | 否 | 由 AC 通过 CAPWAP 下发配置 |
| PC | 1 × E0/0/1 | 是 | 标准 PC，`.topo` 里预置地址 |
| Server | 1 × E0/0/1 | 是 | 服务器，常用于 HTTP/DNS/FTP |
| Client | 1 × E0/0/1 | 是 | 通用客户端，抓包和发起访问 |
| STA | 1 × E0/0/1 | 是 | 无线终端，配合 WLAN 实验 |
| Hub | 4 × E0/0/1~4 | 否 | 集线器，纯二层共享冲突域 |

机型别名自动归一：AR1220 / AR2240 → AR2220，AC6005 → AC6605，AP6010 / AP6050 / AP7050 → AP4030，Laptop / Notebook → PC，HUB → Hub。

**终端没有命令行**——PC / Server / Client / Laptop / STA 的地址在 eNSP 图形界面里配，已写入 `.topo` 的启动参数，打开即生效。给它们生成 `system-view` 是没用的，所以只输出说明注释。

**Hub 的型号定义未在真实样本中验证过**。导出的 `.topo` 如果 eNSP 打不开，把这台 Hub 删掉再导出。

---

## 常见问题

**点「执行」提示未连接服务**
用的是 `file://` 打开的页面。改用 `start.bat` 启动后访问 `http://localhost:8080`。

**扫描不到设备**
1. eNSP 里设备是否已启动（绿色）
2. eNSP 里的设备命令行窗口是否已关闭
3. 端口是否不在 2000-2100 范围（改 `SCAN_FROM` / `SCAN_TO`）

**执行到一半卡住**
多半是某条命令触发了交互式提示（`[Y/N]` 或分页 `---- More ----`）。服务会自动应答和翻页；若仍卡住，关闭后重新执行，跳过该条。

**拓扑打开后连线端口不对**
USG6000V 的端口索引规则是按样本推的（`GE1/0/x` → x+1）。接错口就在 eNSP 里删掉重连，配置脚本不受影响。

**下载的 .topo 打不开**
确认是用 eNSP 直接打开（右键 → 打开方式 → eNSP）。文件是 UTF-8 + CRLF，与 eNSP 原生格式一致。

**AI 生成提示「还没有配置模型接口」**
点齿轮填接口地址、模型、API Key。如果已经用 `config.json` 配过还是提示，检查 JSON 格式（末尾不能有逗号）和 `ai.apiKey` 的层级。

**网页里保存 key 失败，提示「只允许本机修改模型配置」**
这个接口只接受 `127.0.0.1` 的请求。用局域网 IP 打开页面时改配置会被拒绝，换本机访问即可。

**测试连接失败**
- `HTTP 401` → key 不对
- `HTTP 404` → 接口地址或模型名不对，注意有些服务要带 `/v1`
- `连接超时` → 地址不可达

**上传 docx 提示「找不到正文」**
文件可能不是标准 docx（有些系统导出的其实是 doc 改后缀）。另存为 `.docx` 或 `.txt` 再试。

**上传 docx 提示「不支持解压」**
浏览器太旧（`DecompressionStream` 需要 Chrome 103+ / Edge 103+ / Safari 16.4+）。换 txt 或截图。

**上传图片提示「识别图片需要视觉模型」**
在齿轮里填「视觉模型」，如 `qwen-vl-max`。DeepSeek 不支持图片输入，主模型用 DeepSeek 也能配别家的视觉模型。

**AI 生成报「返回内容不是合法 JSON」**
多半是输出被 `maxTokens` 截断了。把需求拆小，或把 `maxTokens` 调到 8000 以上。

---

## 目录结构

```
ensp-manager/
├── index.html          # 主界面，单文件，无外部依赖
├── server.js           # 本地服务：静态托管 + WebSocket + telnet 桥接 + AI 接口
├── ai.js               # AI 提示词与模型调用（OpenAI 兼容）
├── config.example.json # AI 配置模板，复制成 config.json 使用
├── start.bat           # Windows 一键启动
├── CHANGELOG.md        # 版本历史
└── mcp/                # MCP 服务（纯增量，不影响网页版）
    ├── server.js       # 7 个工具（示例场景类工具已移除）
    ├── extract.js      # 从 index.html 实时抽取生成器逻辑
    └── test-*.js       # 回归测试
```

端口和扫描范围可以自定义：

```bash
PORT=9000 SCAN_FROM=2000 SCAN_TO=2200 node server.js
```

---

## 接入 WorkBuddy / MCP

`mcp/` 目录是**纯增量**的，把同样的能力包装成 MCP 服务，网页项目不受影响、照旧独立运行。

| 入口 | 适合 |
|---|---|
| 网页版 `node server.js` | 要画布、要实时执行、要 AI 一句话生成 |
| MCP `node mcp/server.js` | 在 WorkBuddy / Claude Desktop 对话里直接生成脚本和拓扑 |

MCP 端的生成逻辑是从 `index.html` 里**实时解析复用**的，不是另写一份，所以两边永远一致。

配置写在 `~/.workbuddy/mcp.json`（用户级，所有工作区通用），服务名 `ensp-manager`，需要在连接器管理页面点「信任」后新开会话生效。
工具清单与用法见 [`mcp/README.md`](mcp/README.md)。

### 回归测试

```bash
node mcp/test-cmdlib.js   # 用 eNSP 官方命令库校验生成结果（需装 eNSP）
node mcp/test-lint.js     # 自由拓扑 + 实机 cfg 读取 + 踩坑规则 + 反例，71 项
node mcp/test-mcp.js      # 7 个 MCP 工具，31 项
```

---

## 已知限制

- **命令库是部分覆盖**：`commands.xml` 只有 S5700 / S3700，且不含 `interface`、`vlan batch`、`ip address`、`port trunk allow-pass`、`save` 这些最常用的命令。AR / AC / USG 的命令库打包在 eNSP 的 VirtualBox 镜像里，取不到。所以「库内 0 不匹配」不等于所有命令都被官方验证过
- **`Cloud`、`FRSW`（帧中继交换机）、`MCS` 三种设备不认识**：导入 `.topo` 时会丢，穿过它们的链路也会断。帧中继的 `frame-relay pvc` 配置暂未支持
- **eNSP 保留型号 `Router` 不认识**：这是 eNSP 里「只做保留、不再维护」的旧通用路由器，型号名就是 `Router`。导入时会丢；如果整个拓扑全是 `Router`，画布会是空的（本机路由技术课程有 7 个这样的拓扑，共 77 台）
- **AR2220 / AR3260 加板卡的端口**：`.topo` 里用 `board add` 扩展出的 `GE1/0/0` 之类接口不在工具内置的 3 个口模型里，导入/导出时这些端口会对不上；只建 3 个内置口的拓扑不受影响
- **`.topo` 不含设备配置**：读回来的配置是按网段和拓扑重新推的，不是你原来敲的那份。要拿真实配置只能连设备读
- **自由拓扑只生成骨架**：有 IP 规划时给接口地址、VLAN、Vlanif；业务配置（OSPF、NAT、WLAN 等）请用「AI 生成」或「读取 .cfg」挂进来。自由拓扑不知道你要跑什么协议，硬塞一套反而是错的

---

## 版本历史

见 [CHANGELOG.md](CHANGELOG.md)。当前 **v1.2.1**（2026-12-28）。

# 更新日志

页面标题旁显示 `vX.Y`，GitHub 上对应 `vX.Y.0` 标签。

---

## v1.1.0 — 2026-12-13

这一版做两件事：**接上 eNSP 的真实环境**，以及**把命令按实际 VRP 版本校准**。

前者让工具能读回已有的 `.topo`、读出设备上每个接口的真实地址；
后者拿本机 57 个真实拓扑（含 eNSP 自带的官方实验拓扑）逐个反查，再用 eNSP 安装目录里的
官方命令库（24914 条语法模板）逐条比对，把「一配就报错」的问题清掉。

### 新增

#### 读取已有拓扑（`.topo` 反向导入）

以前只能单向导出，现在能把 eNSP 里已有的实验拓扑拉回来。工具栏「读取 .topo」选文件，
或直接把 `.topo` 拖进页面。

- 还原设备型号、名称、坐标、连线、两端接口
- 自动适配画布：eNSP 坐标缩放进当前画布（缩放系数限制 0.4~1，避免过度拉伸）
- **按终端静态 IP 反推网段**：读 PC / Server 的 `settings` 里的 `-simpc_ip` /
  `-simpc_mask` / `-simpc_gateway`，用并查集把被交换机串起来的链路合并成同一广播域，
  再算出 CIDR 与 VLAN（VLAN = 网段序号 × 10）
- 兼容 eNSP 的端口编号差异：AR2220 `GE0/0/0`→0、S5700 `GE0/0/1`→0、USG6000V `GE1/0/x`→x+1
- 编码容错：`.topo` 声明 `encoding="UNICODE"`，实际是 UTF-8 无 BOM，按 UTF-8 严格解码，
  失败退回 GBK，并剥掉 BOM
- MCP 端同步提供 `read_topo` 工具

#### 读取每台设备每个接口的地址

`.topo` 里**不存设备配置**（只有 devices / lines / shapes / txttips 四段），接口 IP 只能连设备问。
新增只读的 `probe` 通道：临时开一个 telnet 会话跑 `display ip interface brief`，解析完立即断开，
不干扰页面上已有的执行会话。

- 支持 `up`/`down`、`unassigned` 过滤，`ip/bits` 归一成 CIDR
- 结果按设备汇总成地址表，可一键复制成 TSV
- 反过来还能用真实地址重建网段视图：VLAN 取 `VlanifN` 里的 N，网段按实际掩码算

#### 标注四档切换

连线上标注改成四档：**端口 / IP / 两者 / 关闭**，选择记在 `localStorage`，刷新后保持。

- 标注位置按设备盒子实际宽高测量，长接口名不会压到设备图标上
- 标注过长时自动回退到连线中段居中，避免盖住对端设备
- 短连线两端标注会撞在一起，改成各自从本端按同一比例内缩
- 「关闭」模式下仍保留选中设备的标注，方便定位

#### VRP 命令自检器 `vrpLint()`

- 网页端：设备卡片标题栏显示「命令已核对」（绿）或「N 处会报错」（黄，悬停看行号与原因）
- MCP 端：`generate_config` 输出末尾追加自检结果，并返回结构化 `lint` 字段
- 覆盖：接口名含空格、端口号越界、交换机 / AC 物理口配 IP、平台命令混用、
  `nat server` 缺映射名称、trunk 未放行 VLAN、子接口与 `dot1q vid` 不一致、
  `port default vlan` 前未创建 VLAN 等
- 终端（PC / Server / Client / Laptop / STA）、AP、Hub 没有命令行，直接跳过

#### 官方命令库校验器 `mcp/test-cmdlib.js`

把 eNSP 自带 `commands.xml` 的语法模板编译成正则（`INTEGER<1-4094>` 这类连数值范围一起校验），
再逐条比对生成结果。判定策略：

- 命令头 ≥2 个词 → 严格：生成的行必须匹配
- 命令头只有 1 个词（`port` / `rule` / `stp`）→ 只用于确认，匹配不上不判错
- 命令头不在库里（`interface` / `ip address` / `save`）→ 跳过

没装 eNSP 或设了别的路径时自动跳过，不阻断测试。

### 修复

#### 接口名中间的空格（107 处，本次报错的根本原因）

VRP 用空格切分参数，`interface Vlanif 10` 会被解析成三个词直接报错，
后续 `ip address`、`port default vlan` 全部连带失败。已统一为无空格写法：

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

同类一并修正：`trunkport`、`add interface`（防火墙安全域）、`hrp interface`、
`hrp track interface`、`capwap source interface`。

#### USG6000V 的 `nat server` 缺少映射名称

```diff
- nat server protocol tcp global 200.1.1.1 8080 inside 192.168.1.100 80
+ nat server NAT_WEB protocol tcp global 200.1.1.1 8080 inside 192.168.1.100 80
```

少了名称时 VRP 会把 `protocol` 当成映射名。同时补一条 `untrust → trust` 安全策略，
否则映射流量会被默认拒绝策略丢掉。

#### USG5500 的包过滤命令放错视图

`firewall packet-filter 3000 inbound` 是**接口视图**命令，写在系统视图下必然报错，
且 USG5500 没有 `security-policy` 体系。改为：

```
firewall packet-filter default permit interzone trust untrust direction outbound
```

#### AC6605 的物理口上配 IP，必报错

AC6605 物理口默认是二层口，直接 `ip address` 会被拒。原来把 AC 当三层设备走
「物理口配地址」分支，现在改成和交换机一样：`vlan batch` → `interface VlanifN` 配地址
→ 物理口 `port link-type access` + `port default vlan N`。

#### AC6605 只生成一个 IP，没有任何无线配置

原来只留一句注释。现在按管理 VLAN 生成让 AP 能上线的最小配置：

```
capwap source interface Vlanif20
wlan
 ap auth-mode no-auth
 quit
```

并注明按 SSID 还需补的 profile 链（regulatory-domain / ssid / security / vap / ap-group）。

#### 终端设备被生成了 `system-view` / `sysname`

eNSP 的 PC / Server / Client / Laptop 没有命令行，地址在图形界面里配。
给它们发 `system-view` 既执行不了，还会让自检误报「缺少 save」。现在只输出说明注释。

#### 自检对终端 / AP / Hub 误报

`vrpLint` 直接跳过这几类设备——它们本来就没有命令行，不该按 VRP 规则校验。
57 个拓扑的 51 条误报全部消失。

#### `Laptop` 机型不认识

eNSP 里常用 Laptop 代替 PC，之前会被当作未知设备**整台丢掉**（本机 5 处），
连带的链路和网段也一起丢失。现已归一为 PC，同时补 `NOTEBOOK`。

#### 纯二层交换机漏生成 `vlan batch`

原来只有交换机自己配了 Vlanif 才生成，纯接入交换机因此缺少 VLAN 创建语句，
`port default vlan` 直接失败。现按接入端口实际用到的 VLAN 补齐。

### 验证

| 项目 | 结果 |
|---|---|
| 参与校验的拓扑 | **57 个**（含 eNSP `examples` 全部官方实验拓扑） |
| 生成命令总行数 | 5002 行 |
| 官方命令库可判定 | 1444 行，**不匹配 0 行** |
| 13 个场景自检 | 命令错误 0 |
| 反例（`port default vlan 5000`、`stp mode foo`） | 均能抓出 |
| 回归测试 | test-cmdlib 9/9、test-lint 50/50、test-mcp 45/45、test-topo-read 38/38、test-addr 29/29 |

### 内部改动

- Node 没有 `DOMParser`，为 MCP 端补了 `parseXmlLite` / `wrapNode` / `DOMParserShim`，
  让 `parseTopoXml` 在沙箱里能跑（网页端仍用浏览器原生解析）
- `bldComPorts()` 改为优先沿用导入拓扑里的 `com_port`，只对缺失的设备从 2000 起补号，
  否则读地址会连到别的设备上
- 修正 `mcp/extract.js` 的 `scanToEnd`：`depth===0 && c===";"` 不再要求 `closedAny`，
  否则纯字符串声明（`const VRP_IF_TYPES = "..."`）会吞掉下一条声明
- `loadBuilder` 的沙箱里为 `ipRender` / `bldRender` / `bldSave` 等纯 UI 函数补了空壳，
  使自由拓扑逻辑可在无界面环境下运行
- `vrpLint` 已加入 `extract.js` 的抽取清单，网页端与 MCP 端共用同一份规则

### 已知限制

- `commands.xml` 只覆盖 S5700 / S3700，且**不含** `interface`、`vlan batch`、`ip address`、
  `port trunk allow-pass`、`save` 等命令；AR / AC / USG 的命令库打包在 eNSP 的 VirtualBox
  镜像里取不到。所以「库内 0 不匹配」不等于全部命令都被验证过
- `Cloud`（本机 4 处）、`FRSW`（帧中继交换机）、`MCS` 三种设备仍按未知处理，
  导入时丢失，穿过它们的链路会断。帧中继 `frame-relay pvc` 暂未支持

---

## v1.0.0 — 2026-12-10

首个可用版本。

### 场景库

13 个实验场景，覆盖路由 / 交换 / 防火墙 / 无线：

| 分类 | 场景 |
|---|---|
| 二层 | VLAN 间路由、单臂路由、链路聚合 + RSTP |
| 路由 | 静态路由、OSPF 单区域、OSPF 多区域 + 虚连接 |
| 安全 | NAT 出口、IPsec VPN |
| 防火墙 | USG6000V 出口、USG6000V 双机热备、USG5500 出口 |
| 无线 | WLAN 组网（AC6605 + AP） |

每个场景支持参数化（网段、VLAN ID、公网地址等），切换参数后配置实时重算。

### 拓扑

- 按场景自动生成 `.topo` 文件，可直接在 eNSP 中打开，含设备坐标、连线、接口、
  PC 的 IP / 掩码 / 网关 / DHCP 状态
- **自由拓扑**：拖拽设备、点选接口连线、自动规划网段与 VLAN，一键导出 `.topo`
  并生成全套设备配置

### 设备支持

AR2220、AR201、AR3260、S5700、S3700、USG6000V、USG5500、AC6605、AP4030、
PC、Server、Client、STA、Hub。机型别名自动归一。

### 执行

`server.js` 提供浏览器 ↔ telnet 的 WebSocket 桥接，可在页面里把配置直接下发到
运行中的 eNSP 设备，实时看回显。

### AI 生成

- 页面内可填自己的 API Key 与模型，用一句话描述需求，自动产出拓扑与配置
- 支持上传实验报告（`.docx` / `.txt`）或拓扑截图，识别后生成对应拓扑

### MCP 接入

`mcp/` 目录为**纯增量**实现，从 `index.html` 中抽取生成器逻辑到 `vm` 沙箱复用，
不修改网页项目本身。通过 stdio 暴露 10 个工具：

`list_scenarios`、`get_scenario`、`list_devices`、`generate_config`、`generate_topo`、
`build_topology`、`plan_subnets`、`scan_devices`、`execute_script`、`deploy_topology`

（`read_topo` 于 v1.1 加入，工具数变为 11）

# 更新日志

本项目版本号在页面标题旁以 `vX.Y` 徽标显示，GitHub 上对应 `vX.Y.0` 标签。

---

## v1.1.0 — 2026-12-12

> 主题：**命令正确性专项**。按本机 eNSP 1.3.00.100 的实际 VRP 版本重新核对全部生成逻辑，
> 修掉三层交换 / AC / 防火墙「一配就报错」的根因，并新增命令自检器，让页面自己会挑错。

### 修复

- **接口名中间的空格（107 处，本次报错的根本原因）**

  VRP 用空格切分参数，`interface Vlanif 10` 会被解析成三个词直接报错，后续
  `ip address`、`port default vlan` 全部连带失败。已统一为无空格写法：

  ```
  interface Vlanif 10             →  interface Vlanif10
  interface GigabitEthernet 0/0/1 →  interface GigabitEthernet0/0/1
  interface LoopBack 0            →  interface LoopBack0
  interface Eth-Trunk 1           →  interface Eth-Trunk1
  ```

  同类一并修正：`trunkport`、`add interface`（防火墙安全域）、`hrp interface`、
  `hrp track interface`、`capwap source interface`。

- **USG6000V 的 `nat server` 缺少映射名称**

  ```diff
  - nat server protocol tcp global 200.1.1.1 8080 inside 192.168.1.100 80
  + nat server NAT_WEB protocol tcp global 200.1.1.1 8080 inside 192.168.1.100 80
  ```

  少了名称时 VRP 会把 `protocol` 当成映射名。同时补了一条 `untrust → trust`
  的安全策略，否则映射流量会被默认拒绝策略丢掉。

- **USG5500 的包过滤命令放错视图**

  `firewall packet-filter 3000 inbound` 是**接口视图**命令，写在系统视图下必然报错；
  且 USG5500 没有 `security-policy` 体系。已改为：

  ```
  firewall packet-filter default permit interzone trust untrust direction outbound
  ```

- **自由拓扑的纯二层交换机漏生成 `vlan batch`**

  原来只有交换机自己配置了 Vlanif 才生成 `vlan batch`，纯接入交换机因此缺少
  VLAN 创建语句，`port default vlan` 直接失败。现已按接入端口实际用到的 VLAN 补齐。

### 新增

- **VRP 命令自检器 `vrpLint()`**
  - 网页端：每张设备卡片标题栏显示 `命令已核对`（绿）或 `N 处会报错`（黄，悬停看行号与原因）
  - MCP 端：`generate_config` 输出末尾追加自检结果，并返回结构化 `lint` 字段
  - 覆盖规则：接口名含空格、端口号越界（按机型端口表校验）、交换机物理口配 IP、
    平台命令混用（防火墙写 `port link-type` / 交换机写 `nat outbound`）、
    `nat server` 缺映射名称、trunk 未放行 VLAN、子接口与 `dot1q vid` 不一致、
    `port default vlan` 前未创建 VLAN 等

- **版本标识**：页面标题旁新增 `v1.1` 徽标

### 测试

- 新增 `mcp/test-lint.js`：13 个场景 × 换参数 + 自由拓扑 + 三类反例，共 **50 项**全绿
- `mcp/test-mcp.js` **45/45**、`test-topo-read.js` **38/38**、`test-addr.js` **29/29**

### 内部改动

- 修正 `mcp/extract.js` 的 `scanToEnd`：`depth===0 && c===";"` 不再要求 `closedAny`，
  否则纯字符串声明（`const VRP_IF_TYPES = "..."`）会吞掉下一条声明
- `loadBuilder` 的沙箱里为 `ipRender` / `bldRender` / `bldSave` 等纯 UI 函数补了空壳，
  使自由拓扑逻辑可在无界面环境下运行
- `vrpLint` 已加入 `extract.js` 的抽取清单，网页端与 MCP 端共用同一份规则

### 核对基准

| 设备 | 实际版本 |
|---|---|
| eNSP | 1.3.00.100 |
| AR2220 | VRP V200R003C00 |
| S5700 / S3700 | VRP V500R007C02B110（`info_desc.res` 报 V500R008C00B00B） |
| AC6605 | VRP V200R005 |
| USG6000V | V500R005C10SPC300 |
| USG5500 | V300（eNSP 已标注「只做保留、不再维护」） |

> 说明：以上为静态逐条核对 + 自检器验证。若设备在线，可用 MCP 的 `execute_script`
> 真机跑一遍，把回显中的 `Error:` 抓出来做最终确认。

---

## v1.0.0 — 2026-12-11

首个可用版本。

### 场景库

13 个实验场景，覆盖路由 / 交换 / 防火墙 / 无线：

| 分类 | 场景 |
|---|---|
| 路由 | 静态路由、单区域 OSPF、多区域 OSPF、RIP、OSPF + RIP 重分发 |
| 交换 | VLAN 划分、Trunk 链路、链路聚合（Eth-Trunk）、三层交换 VLAN 间路由、STP |
| 安全 | 防火墙出口（USG6000V）、防火墙双机热备（HRP + VRRP） |
| 无线 | AC + AP 无线组网（AC6605 + AP4030） |

每个场景支持参数化（网段、VLAN ID、公网地址等），切换参数后配置实时重算。

### 拓扑

- 按场景自动生成 `.topo` 文件，可直接在 eNSP 中打开，含设备坐标、连线、接口、
  PC 的 IP / 掩码 / 网关 / DHCP 状态
- **自由拓扑**：拖拽设备、点选接口连线、自动规划网段与 VLAN，一键导出 `.topo`
  并生成全套设备配置
- **读取已有拓扑**：拖入或选择 `.topo` 文件反向导入，还原设备、连线、接口位置，
  并按终端静态 IP 反推网段与 VLAN

### 设备支持

AR2220、S5700、S3700、USG6000V、USG5500、AC6605、AP4030、PC、Server、Client、Hub。
机型别名自动归一（AR1220→AR2220、AC6005→AC6605、AP6010→AP4030）。

### 执行与调试

- `server.js` 提供浏览器 ↔ telnet 的 WebSocket 桥接，可在页面里把配置直接下发到
  运行中的 eNSP 设备，实时看回显
- **读取接口地址**：逐台设备执行 `display ip interface brief`，把真实 IP 标注到拓扑上，
  并按实际地址重建网段视图
- **标注切换**：端口 / IP / 两者 / 关闭，四档切换，拓扑拥挤时可一键收起

### AI 生成

- 页面内可填自己的 API Key 与模型，用一句话描述需求，自动产出拓扑与配置
- 支持上传实验报告文本或拓扑截图，识别后生成对应拓扑

### MCP 接入

`mcp/` 目录为**纯增量**实现，从 `index.html` 中抽取生成器逻辑到 `vm` 沙箱复用，
不修改网页项目本身。通过 stdio 暴露 11 个工具：

`list_scenarios`、`get_scenario`、`list_devices`、`generate_config`、`generate_topo`、
`build_topology`、`plan_subnets`、`read_topo`、`scan_devices`、`execute_script`、
`deploy_topology`

注册在 `~/.workbuddy-ai/mcp.json`，与既有的 `ensp-manager`（Python 版）并存。

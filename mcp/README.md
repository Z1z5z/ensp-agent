# eNSP Manager — MCP 服务

把网页版的能力接进 WorkBuddy / Claude Desktop 等支持 MCP 的客户端。
**纯增量目录**：不修改上级的 `index.html`、`server.js`、`ai.js`，网页项目照旧独立运行。

生成逻辑是**从 `index.html` 里实时解析并复用的**，所以网页端改了规则或设备规格，MCP 端自动同步，不会出现两份实现不一致。

> 内置示例场景已全部移除（网页端同步移除），原来的 `list_scenarios` / `get_scenario` / `generate_config` / `generate_topo` 四个场景类工具一并下线；需要拓扑和配置请用 `build_topology` / `read_topo` / `plan_subnets`。

## 它提供什么

| 工具 | 作用 |
|---|---|
| `list_devices` | 14 种设备型号 + 各自端口 |
| `build_topology` | 自由搭拓扑：给设备和连线，自动分配端口、规划网段、生成全部配置、导出 `.topo` |
| `plan_subnets` | 只做网段与接口地址规划 |
| `read_topo` | 读取已有的 `.topo`，还原设备/端口/连线/终端 IP，反推网段，可顺带生成配置 |
| `scan_devices` | 扫本机 2000-2099，看哪些设备已开机 |
| `execute_script` | 把命令下发到一台设备，返回真实回显 |
| `deploy_topology` | 多台设备一次性下发 |

## 接入 WorkBuddy

已经写进 `~/.workbuddy/mcp.json`：

```json
{
  "mcpServers": {
    "ensp-manager": {
      "command": "C:/Users/Zzz/.workbuddy/binaries/node/versions/22.23.4-6/node.exe",
      "args": ["C:/Users/Zzz/WorkBuddy AI/2026-12-10-10-22-47/ensp-manager/mcp/server.js"],
      "env": { "NODE_OPTIONS": "--no-warnings" }
    }
  }
}
```

配置写好后**不会自动生效**：到「连接器管理」页面右上角的自定义连接器入口，找到 `ensp-manager` 点「信任」，然后**新开一个会话**才加载。

接入 Claude Desktop 就把同样的片段放进它的 `claude_desktop_config.json`。

## 典型用法

一句话搭一个实验环境：

> 用 AR2220 做出口，下挂一台 S5700，交换机接两台 PC，自动规划网段并导出拓扑

对应动作是 `build_topology`，返回端口分配表、网段、每台设备的配置，外加一个 `.topo` 路径。打开 eNSP 载入即可，PC 的 IP 已经在启动参数里了。

跑起来之后下发配置：

```
scan_devices                    → 找到 2000、2001、2002
execute_script(port=2000, commands=[...R1 的配置...])
```

或者一次搞定：

```
deploy_topology(topo_file=".../out/xxx.topo", plan=[
  {device:"R1", commands:[...]},
  {device:"SW1", commands:[...]}
])
```

手上已经有现成拓扑时，反过来读：

> 读一下我这个 WLAN 实验的 .topo，把每台设备的配置生成出来

对应 `read_topo`，它会还原设备、端口、连线和终端 IP，按二层连通域反推出网段，
再据此生成接口地址。加 `with_config: true` 直接把配置一起输出。

```
read_topo(file="C:/.../WLAN实验拓扑.topo", with_config=true)
```

注意：`.topo` 里只存拓扑和终端地址，**不存设备配置**。所以读回来的路由器/交换机
配置是根据「网段 + 拓扑」重新推的，不是你原来敲的那份。要保留原配置请从设备上
`display current-configuration` 导出。

## 生成的文件

都在 `ensp-manager/out/`：

- `*-*.topo` — 拓扑文件，eNSP「文件 → 打开」
- `*-config.txt` — 每台设备的配置

`.topo` 写的是 UTF-8 无 BOM + CRLF，跟 eNSP 自己存的格式一致。

## 已知限制

- **集线器（Hub）** 的 `.topo` 槽位写法（`interfacename="E" count="4"`）没有真实样本可对照，其余型号都已比对过本机真实 `.topo`。如果 eNSP 打开时提示设备异常，把 Hub 换成 S3700 即可。
- **`execute_script` 需要设备已开机**（eNSP 里显示绿色）。设备没起来时端口不会监听，会直接报连接失败。
- 部分 Windows 机器的 Hyper-V 会保留 2000 段端口，此时 eNSP 的 console 映射也会受影响，属于系统层面问题，不是本工具的问题。
- 网页端的「上传实验报告/截图自动出拓扑」依赖视觉模型，MCP 端没有这个入口，需要 AI 能力请用网页版。

## 自检

```bash
node mcp/extract.js     # 检查能否从 index.html 提取到生成器
node mcp/test-cmdlib.js # 用 eNSP 官方命令库校验生成结果（需装 eNSP）
node mcp/test-lint.js   # 命令语法回归：自由拓扑 + 实机 cfg 读取 + 踩坑规则 + 反例
node mcp/test-mcp.js    # MCP 协议层 45 项
```

### test-cmdlib：对着官方命令库校验

eNSP 安装目录里带着每个设备的命令语法库：

```
D:\eNSP\vboxserver\devices\LSW\s5700\commands.xml    24914 条语法模板
```

`test-cmdlib.js` 把模板编译成正则（`INTEGER<1-4094>` 连数值范围一起校验），
再把生成出来的每一行命令拿去比对。

判定策略——库只收录了部分命令，所以不能「没匹配上就报错」：

| 情况 | 处理 |
|---|---|
| 命令头 ≥2 个词（`port default vlan`、`stp mode`） | 严格：生成的行必须匹配，否则算错 |
| 命令头只有 1 个词（`port`、`rule`、`stp`） | 只用于确认，匹配不上不判错 |
| 命令头不在库里（`interface`、`ip address`、`save`） | 跳过 |

会顺带扫描本机能找到的 `.topo`（含 `D:\eNSP\examples` 官方实验拓扑）一起校验。
没装 eNSP 时自动跳过，不阻断测试。换个安装位置就设 `ENSP_HOME`：

```bash
ENSP_HOME=E:\eNSP node mcp/test-cmdlib.js
```

注意：`commands.xml` **只覆盖 S5700 / S3700**，且不含 `interface`、`vlan batch`、
`ip address`、`port trunk allow-pass`、`save` 这些常用命令；AR / AC / USG 的命令库
打包在 eNSP 的 VirtualBox 镜像里取不到。所以「库内 0 不匹配」不等于全部命令都被验证过。

`extract.js` 输出形如：

```
型号数: 14
端口规格: AR2220, AR201, AR3260, S5700, S3700, AC6605, USG6000V, USG5500, AP4030, PC, Server, Client, STA, Hub
S5700 端口: GE0/0/1 GE0/0/2 GE0/0/3 … 共 24
S3700 端口: E0/0/1 E0/0/2 … GE0/0/1 GE0/0/2 共 24
USG6000V 端口: GE0/0/0 GE1/0/0 GE1/0/1 GE1/0/2 GE1/0/3 GE1/0/4 GE1/0/5 GE1/0/6
```

如果这里报「提取失败，缺少 XXX」，说明 `index.html` 里对应声明被改名或删了，需要同步 `extract.js` 的提取列表。

## 命令自检

`generate_config` 生成完配置后会自己跑一遍 `vrpLint`，结果直接追加在文本末尾：

```
/* ==================== 命令自检 ==================== */
[错误] SW1(S5700) 第 12 行：接口名中间不能有空格：应写成 Vlanif10
```

没有问题时是：

```
/* 命令自检：全部通过（对照 eNSP 1.3.00.100 / VRP V500R007 语法） */
```

返回值里也带了结构化字段 `lint: [{dev, model, line, level, msg}]`，方便程序判断。检查项和网页端一致，见主 README 的「命令自检」一节。

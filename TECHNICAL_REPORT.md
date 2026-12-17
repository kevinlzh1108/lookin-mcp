# Lookin MCP 技术文档

> **让 AI 成为你的 iOS UI 调试助手**
>
> 基于 Model Context Protocol 的 iOS 视图层级调试工具

---

## 一、项目概述

### 1.1 项目定位

**Lookin MCP** 是一款基于 [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) 的 iOS UI 调试工具。它在 iOS App 内嵌入一个轻量级 HTTP Server，通过 MCP 协议将视图层级数据暴露给 AI 助手（如 Claude、Cursor、Copilot 等），使开发者能够用**自然语言**与 AI 对话来完成 UI 调试工作。

### 1.2 核心价值

| 维度 | 传统调试 | Lookin MCP |
|------|---------|------------|
| **交互方式** | 手动打断点 / print 日志 / 可视化工具 | 自然语言对话 |
| **分析能力** | 人工逐一排查 | AI 自动推理 + 诊断 |
| **迭代速度** | 每次 2~5 分钟（改代码→编译→运行） | 每次 ~30 秒（直接查询运行时状态） |
| **学习成本** | 需要学习 Lookin / Reveal 等工具 | 零学习成本，用自然语言即可 |
| **集成成本** | 依赖 CocoaPods / 第三方 SDK | 2 个文件拖入 Xcode，零代码接入 |

### 1.3 技术栈

| 层级 | 技术 | 说明 |
|------|------|------|
| AI 层 | MCP (Model Context Protocol) | Anthropic 开源的 AI 工具协议 |
| Server 层 | TypeScript / Node.js | MCP Server，数据格式化与工具注册 |
| 通信层 | HTTP + JSON / USB (iproxy) | 模拟器直连 / 真机 USB 转发 |
| 客户端层 | Objective-C (CFSocket) | iOS 端零依赖 HTTP Server |

---

## 二、系统架构

### 2.1 整体架构

```
┌─────────────────────┐       stdio        ┌─────────────────────┐     HTTP/JSON     ┌─────────────────────┐
│                     │  ◄──────────────►  │                     │  ◄──────────────►  │                     │
│    AI Assistant     │    MCP Protocol    │   Lookin MCP Server │    Port 56780     │     iOS App         │
│  (Claude/Cursor/    │                    │     (Node.js)       │                    │  (LookinMCPBridge)  │
│   Copilot...)       │                    │                     │                    │                     │
└─────────────────────┘                    └──────────┬──────────┘                    └─────────────────────┘
                                                      │
                                                      │ USB 真机
                                                      ▼
                                              ┌───────────────┐
                                              │    iproxy     │
                                              │  端口转发      │
                                              │ localhost:56780│
                                              │  → device:56780│
                                              └───────────────┘
```

### 2.2 数据流

```
用户提问 "为什么这个按钮点不了？"
        │
        ▼
  ┌─ AI 助手 ─────────────────────────────────────────────────────┐
  │  1. 调用 find_views("UIButton") 查找所有按钮                    │
  │  2. 调用 diagnose_view("view-id") 诊断目标按钮                   │
  │  3. 调用 get_constraints("view-id") 获取约束信息                  │
  │  4. 综合分析，给出结论和修复建议                                  │
  └───────────────────────────────────────────────────────────────┘
        │                    │                    │
        ▼                    ▼                    ▼
  ┌─ MCP Server ─┐   ┌─ MCP Server ─┐   ┌─ MCP Server ─┐
  │ HTTP GET      │   │ HTTP GET      │   │ HTTP GET      │
  │ /find?cls=... │   │ /diagnose?... │   │ /constraints? │
  └───────┬───────┘   └───────┬───────┘   └───────┬───────┘
          │                   │                    │
          ▼                   ▼                    ▼
  ┌─ iOS App (主线程) ────────────────────────────────────────────┐
  │  遍历 UIView 树 → 序列化为 JSON → 返回 HTTP Response          │
  └───────────────────────────────────────────────────────────────┘
```

### 2.3 智能连接策略

MCP Server 内置了多级自动连接机制，无需用户手动配置：

```
smartConnect()
    │
    ├─ 策略1: 直连 ping → 成功 → 检查 sessionId（检测 App 重启）
    │
    ├─ 策略2: USB 代理在运行但 ping 不通 → 自动重启 iproxy
    │
    ├─ 策略3: 检测到 USB 设备 → 自动新建 iproxy 转发
    │
    └─ 全部失败 → 返回详细错误信息和排查建议
```

**Session 追踪**：通过 `sessionId` 检测新会话。视图 ID 只在当前会话、且视图仍存在时有效。

---

## 三、功能清单

### 3.1 MCP 工具（10 个）

| # | 工具名 | 功能 | 参数 |
|---|--------|------|------|
| 1 | `get_view_hierarchy` | 获取完整视图层级树 | `maxDepth`(可选), `collapseSystemViews`(可选) |
| 2 | `inspect_view` | 查看视图详细属性 | `address`(必填) |
| 3 | `find_views` | 按类名模糊搜索视图 | `className`(必填), `onlyVisible`(可选) |
| 4 | `get_constraints` | 获取 Auto Layout 约束 | `address`(必填) |
| 5 | `diagnose_view` | 自动诊断视图问题 | `address`(必填) |
| 6 | `get_vc_hierarchy` | 获取 ViewController 层级 | 无 |
| 7 | `check_connection` | 检查连接状态 | 无 |
| 8 | `start_usb_proxy` | 手动启动 USB 端口转发 | `localPort`, `devicePort`, `udid`(均可选) |
| 9 | `stop_usb_proxy` | 停止 USB 端口转发 | 无 |
| 10 | `list_usb_devices` | 列出 USB 连接的设备 | 无 |

### 3.2 iOS 端 API（8 个端点）

| 端点 | 方法 | 说明 |
|------|------|------|
| `/appInfo` | GET | App 基本信息（名称、BundleID、设备、系统版本） |
| `/hierarchy` | GET | 完整视图层级（支持 `maxDepth`、`skipSystem` 参数） |
| `/children` | GET | 按需加载子视图（懒加载，只返回一层） |
| `/inspect` | GET | 视图详细属性（frame、bounds、颜色、字体等） |
| `/find` | GET | 按类名搜索（支持模糊匹配、`limit` 限制） |
| `/constraints` | GET | Auto Layout 约束列表 |
| `/diagnose` | GET | 自动诊断报告（问题 + 建议） |
| `/vcHierarchy` | GET | ViewController 层级结构 |

---

## 四、核心技术实现

### 4.1 iOS 端：零依赖 HTTP Server

iOS 端使用纯 **CFSocket** 实现了一个轻量级 HTTP Server，无需引入任何第三方库：

```
LKMCPHTTPServer
├── CFSocket 创建 TCP 监听（端口 56780）
├── SO_REUSEADDR 避免端口占用
├── SocketCallback 接受连接
├── dispatch_async 异步处理请求
├── 解析 HTTP 请求行 + Query 参数
├── dispatch_sync(main) 在主线程执行 UIKit 操作
└── 返回 JSON Response（含 CORS 头）
```

**关键设计决策**：

- **主线程执行 UIKit 操作**：所有视图遍历通过 `dispatch_sync(dispatch_get_main_queue())` 确保线程安全
- **自动启动**：通过 `+load` 方法在 App 启动 1 秒后自动初始化，无需修改 AppDelegate
- **DEBUG 保护**：整个实现文件被 `#ifdef DEBUG ... #endif` 包裹，Release 包零开销

### 4.2 视图序列化优化

#### 紧凑 Frame 格式

```
传统格式: {"x": 100, "y": 200, "w": 300, "h": 44}    → 42 字节
紧凑格式: "100,200,300,44"                              → 14 字节
                                                        节省 ~67%
```

#### 按需字段输出

只在非默认值时输出字段，大幅减少 JSON 体积：

```objc
// 只在 hidden=YES 时输出（默认 NO 不输出）
if (view.hidden) dict[@"hidden"] = @YES;
// 只在 alpha≠1 时输出
if (view.alpha != 1.0) dict[@"alpha"] = @(view.alpha);
```

#### 深度控制 + 懒加载

```
maxDepth=3 时：
UIWindow
  UIView
    UIStackView
      ... (15 children, use inspect or get_children to expand)  ← 截断标记
```

超出深度的节点标记 `truncated=true`，客户端可通过 `/children` 接口按需加载。

#### 系统视图折叠

以 `_UI`、`UITransition`、`UIDropShadow` 开头的系统内部视图自动折叠：

```
UINavigationBar (view-id)
  ... (23 system views collapsed)  ← 折叠标记
```

### 4.3 MCP Server：智能格式化

MCP Server 将 iOS 端返回的 JSON 数据转换为 **AI 友好的文本格式**：

```
=== View Hierarchy (depth≤8, 156 nodes) ===

UIWindow (view-id) [0,0 393x852]
  UIView (view-id) [0,88 393x764] vc=HomeViewController
    UIScrollView (view-id) [0,0 393x764]
      UILabel (view-id) [20,10 20view-id] "欢迎回来"
      UIButton (view-id) [100,500 20view-id] title="登录" ZERO_SIZE
```

**格式化特点**：
- 树形缩进，层级一目了然
- 关键属性内联显示（视图 ID、frame、文本）
- 异常状态高亮标记（`HIDDEN`、`ZERO_SIZE`）
- 节点总数统计，超过 200 个时提示使用精确搜索

### 4.4 自动诊断引擎

`diagnose_view` 工具自动检测以下问题：

| 检测项 | 说明 |
|--------|------|
| `hidden=YES` | 视图自身被隐藏 |
| `alpha=0` | 视图完全透明 |
| `frame.width=0` 或 `frame.height=0` | 尺寸为零 |
| 父视图 `clipsToBounds` 裁剪 | 视图完全在父视图可见区域外 |
| 父视图链 `hidden=YES` | 任意祖先视图被隐藏 |
| 父视图链 `alpha=0` | 任意祖先视图完全透明 |

每个问题附带具体的修复建议。

### 4.5 USB 真机调试

通过 `iproxy`（libimobiledevice）实现 USB 端口转发：

```
Mac localhost:56780  ←──USB──→  iPhone device:56780
```

**自动化流程**：
1. 检测 `iproxy` 是否安装
2. 清理占用端口的进程（`lsof -i :56780`）
3. 启动 `iproxy` 子进程
4. 监听 stderr 输出确认启动成功
5. 进程退出时自动清理（SIGINT / SIGTERM / exit）

---

## 五、项目结构

```
lookin-mcp/
├── src/                              # MCP Server 源码 (TypeScript)
│   ├── index.ts                      # 主入口：MCP 工具注册 + 智能连接
│   ├── lookin-bridge.ts              # HTTP 客户端：与 iOS 端通信 + 数据格式化
│   └── usb-proxy.ts                  # USB 代理管理：iproxy 生命周期控制
│
├── ios-bridge/                       # iOS 端桥接代码 (Objective-C)
│   ├── LookinMCPBridge.h             # 公开接口（start / stop / startWithPort:）
│   └── LookinMCPBridge.m             # HTTP Server + 视图遍历 + 序列化 + 诊断
│
├── dist/                             # 编译输出（npm run build 生成）
├── package.json                      # Node.js 依赖配置
├── tsconfig.json                     # TypeScript 编译配置
└── README.md                         # 项目文档
```

### 代码量统计

| 模块 | 文件 | 行数 | 说明 |
|------|------|------|------|
| MCP Server | `index.ts` | ~250 行 | 工具注册、智能连接、错误处理 |
| HTTP Bridge | `lookin-bridge.ts` | ~300 行 | HTTP 请求、数据格式化、类型定义 |
| USB Proxy | `usb-proxy.ts` | ~150 行 | iproxy 进程管理 |
| iOS Bridge | `LookinMCPBridge.m` | ~500 行 | HTTP Server、视图遍历、序列化 |
| **合计** | **4 个文件** | **~1200 行** | — |

### 依赖项

| 依赖 | 版本 | 用途 |
|------|------|------|
| `@modelcontextprotocol/sdk` | ^1.26.0 | MCP 协议 SDK |
| `zod` | ^4.3.6 | 参数 Schema 校验 |
| `typescript` | ^5.9.3 | 编译 (devDep) |

iOS 端：**零依赖**，仅使用系统框架（UIKit、Foundation、CFNetwork）。

---

## 六、接入方式

### 6.1 iOS 端接入（零代码）

将 `ios-bridge/` 目录下的 2 个文件拖入 Xcode 项目即可：

```
LookinMCPBridge.h
LookinMCPBridge.m
```

- 通过 `+load` 自动启动，无需修改 AppDelegate
- `#ifdef DEBUG` 保护，Release 模式不编译、不打包
- 默认监听端口 56780

### 6.2 MCP 客户端配置

**Cursor**（`.cursor/mcp.json`）：
```json
{
  "mcpServers": {
    "lookin-mcp": {
      "command": "npx",
      "args": ["-y", "@kevinli1108/lookin-mcp"]
    }
  }
}
```

**Continue**（`~/.continue/config.yaml`）：
```yaml
mcpServers:
  - name: lookin-mcp
    command: npx
    args: ["-y", "@kevinli1108/lookin-mcp"]
```

**VSCode Copilot**（`.vscode/mcp.json`）：
```json
{
  "servers": {
    "lookin-mcp": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@kevinli1108/lookin-mcp"]
    }
  }
}
```

### 6.3 环境变量

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `LOOKIN_HOST` | `127.0.0.1` | iOS 设备 IP（WiFi 直连时使用） |
| `LOOKIN_PORT` | `56780` | HTTP Server 端口 |
| `LOOKIN_USB` | `true` | 是否自动 USB 转发 |

---

## 七、使用场景与效果

### 7.1 场景一：诊断视图不可见

```
用户: 为什么登录按钮不显示？

AI 自动执行:
  1. find_views("UIButton") → 找到所有按钮
  2. diagnose_view("view-id") → 发现 frame 宽高为 0
  3. get_constraints("view-id") → 发现缺少宽高约束

AI 结论:
  "登录按钮的 frame 为 (100, 500, 0, 0)，宽高均为 0。
   该视图没有设置任何 Auto Layout 约束。
   建议添加宽高约束或在 layoutSubviews 中手动设置 frame。"
```

### 7.2 场景二：分析页面结构

```
用户: 帮我分析一下当前页面的结构

AI 自动执行:
  1. get_vc_hierarchy() → 获取 VC 层级
  2. get_view_hierarchy(maxDepth=3) → 获取视图层级

AI 输出:
  "当前页面结构：
   - UINavigationController 包含 HomeViewController
   - HomeViewController 内有一个 UIScrollView 作为主容器
   - UIScrollView 内嵌套 UIStackView，包含 12 个子视图
   - 底部有一个浮动的播放按钮（UIButton）
   - 当前 present 了一个 PlayerViewController"
```

### 7.3 场景三：约束冲突排查

```
用户: 这个视图的约束有什么问题？

AI 自动执行:
  1. inspect_view("view-id") → 获取视图详情
  2. get_constraints("view-id") → 获取所有约束

AI 分析:
  "发现 2 个潜在问题：
   1. width == 60 (priority=1000) 和 width == 80 (priority=500) 存在冲突
   2. width == height (priority=750) 约束在当前 frame 下不满足
   建议删除 priority=500 的冗余约束。"
```

---

## 八、性能与安全

### 8.1 性能指标

| 指标 | 数值 | 说明 |
|------|------|------|
| iOS 端内存占用 | ~1 MB | HTTP Server + 路由表 |
| 视图遍历耗时 | 5~10 ms | 取决于视图数量（主线程） |
| MCP Server 启动 | ~100 ms | Node.js 冷启动 |
| 端到端响应 | 50~200 ms | 含网络传输 + 序列化 |
| 网络延迟 | <1 ms | 本地 HTTP 通信 |

### 8.2 安全保障

| 措施 | 说明 |
|------|------|
| `#ifdef DEBUG` | 整个 iOS 端代码仅在 DEBUG 模式编译，Release 包零开销 |
| 本地监听 | 默认仅绑定回环。Wi-Fi 需显式开启并使用 token；HTTP 不加密，仅限可信网络 |
| 无敏感数据 | 仅传输 UI 结构信息（类名、frame、约束），不涉及用户数据 |
| 无持久化 | 不保存任何数据到磁盘 |
| 进程隔离 | MCP Server 作为独立进程运行，不影响 App 稳定性 |

---

## 九、与同类工具对比

| 特性 | Lookin | Reveal | Xcode View Debugger | **Lookin MCP** |
|------|--------|--------|---------------------|----------------|
| 3D 可视化 | ✅ | ✅ | ✅ | ❌ |
| 实时修改属性 | ✅ | ✅ | ✅ | ❌ |
| 截图预览 | ✅ | ✅ | ✅ | ❌ |
| **AI 辅助分析** | ❌ | ❌ | ❌ | **✅** |
| **自然语言交互** | ❌ | ❌ | ❌ | **✅** |
| **自动诊断** | ❌ | ❌ | ❌ | **✅** |
| **零 GUI 依赖** | ❌ | ❌ | ❌ | **✅** |
| 集成成本 | 中 | 高 | 低 | **极低（2 文件）** |
| 价格 | 免费 | 付费 | 免费 | **免费** |

**定位**：Lookin MCP 不是 Lookin/Reveal 的替代品，而是**互补工具**。它擅长文本化分析和 AI 辅助推理，适合快速定位问题；可视化调试仍推荐使用 Lookin。

---

## 十、技术亮点总结

### 1. 极简集成
- iOS 端仅 2 个文件，拖入即用
- 通过 `+load` 自动启动，零代码侵入
- `#ifdef DEBUG` 保护，对生产环境零影响

### 2. 智能连接
- 多级自动连接策略（直连 → USB 重启 → USB 新建）
- Session 追踪，自动检测 App 重启并重连
- 详细的错误信息和排查建议

### 3. 数据优化
- 紧凑 frame 格式，减少 ~67% 传输体积
- 按需字段输出，只传非默认值
- 深度控制 + 懒加载，避免超大层级
- 系统视图自动折叠，聚焦业务视图

### 4. AI 友好
- 结构化文本输出，AI 易于理解和推理
- 异常状态高亮标记（HIDDEN / ZERO_SIZE）
- 自动诊断引擎，直接给出问题和建议
- 10 个语义化工具，覆盖完整调试流程

### 5. 工程质量
- 完整的 TypeScript 类型定义
- Zod Schema 参数校验
- 统一的错误处理和连接管理
- 进程退出时自动清理资源

---

## 十一、未来规划

### 短期（易实现）

- [ ] 支持修改简单属性（hidden、alpha、backgroundColor）
- [ ] 支持导出视图层级为 JSON / 图片
- [ ] 添加渲染性能分析（离屏渲染、混合图层检测）
- [ ] 支持 SwiftUI 视图的 Mirror 反射

### 长期（需较大改动）

- [ ] 支持截图传输（结合 Vision AI 做视觉分析）
- [ ] 支持实时监听视图变化（KVO / Method Swizzling）
- [ ] Web UI 可视化面板
- [ ] 多设备同时调试

---

## 十二、总结

Lookin MCP 通过将 iOS 运行时视图数据接入 AI 助手，开创了一种全新的 UI 调试范式：

> **从"人找问题"到"AI 找问题"**

它以极低的集成成本（2 个文件、零代码）、极简的使用方式（自然语言对话），为 iOS 开发者提供了一个高效的 AI 辅助调试工具。在保持轻量级的同时，通过智能连接、数据优化、自动诊断等技术手段，确保了工具的可靠性和实用性。

---

**项目信息**

| 项 | 值 |
|----|-----|
| 名称 | `@kevinli1108/lookin-mcp` |
| 版本 | 1.0.2 |
| 许可证 | MIT |
| 运行环境 | Node.js >= 18 |
| 总代码量 | ~1200 行 |
| npm | `npx -y @kevinli1108/lookin-mcp` |

---

*文档生成时间：2025 年 7 月*

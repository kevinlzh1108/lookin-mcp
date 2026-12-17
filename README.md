# Lookin MCP

通过 AI 助手调试 iOS App 的 UI 视图层级。

```
AI 助手 ◄──MCP──► lookin-mcp (Node.js) ◄──USB/WiFi──► iOS App (LookinMCPBridge)
```

## 快速开始（3 步）

### Step 1: iOS 项目集成

将 `ios-bridge/` 目录下的两个文件拖入你的 Xcode 项目：

```
ios-bridge/LookinMCPBridge.h
ios-bridge/LookinMCPBridge.m
```

> **零代码接入** — 自动在 DEBUG 模式下启动，Release 不会包含。

### Step 2: 配置 MCP 服务

**Continue（推荐）** — 在 `~/.continue/config.yaml` 中添加：

```yaml
mcpServers:
  - name: lookin-mcp
    command: npx
    args:
      - -y
      - @kevinli1108/lookin-mcp
```

**Cursor** — 在 `.cursor/mcp.json` 中添加：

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

**VSCode Copilot** — 在 `.vscode/mcp.json` 中添加：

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

### Step 3: 开始使用

1. Xcode 运行 App（模拟器或 USB 真机）
2. 在 AI 助手中直接对话：

> "获取当前页面的视图层级"
> "找到所有 UILabel 并告诉我文本内容"
> "诊断一下地址 0x... 的视图为什么不显示"

**就这么简单。** USB 真机会自动连接，无需手动配置。

---

## 环境变量（可选）

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `LOOKIN_HOST` | `127.0.0.1` | iOS 设备 IP（WiFi 直连时使用） |
| `LOOKIN_PORT` | `56780` | HTTP Server 端口 |
| `LOOKIN_USB` | `true` | 自动 USB 转发（设为 `false` 关闭） |

WiFi 直连示例：
```yaml
mcpServers:
  - name: lookin-mcp
    command: npx
    args: ["-y", "@kevinli1108/lookin-mcp"]
    env:
      LOOKIN_HOST: "192.168.1.100"
      LOOKIN_USB: "false"
```

## 提供的工具（10 个）

| 工具 | 说明 |
|------|------|
| `get_view_hierarchy` | 获取完整视图层级树 |
| `inspect_view` | 查看视图详细属性 |
| `find_views` | 按类名搜索视图 |
| `get_constraints` | 获取 Auto Layout 约束 |
| `diagnose_view` | 自动诊断视图问题 |
| `get_vc_hierarchy` | 获取 ViewController 层级 |
| `check_connection` | 检查连接状态 |
| `start_usb_proxy` | 启动 USB 端口转发 |
| `stop_usb_proxy` | 停止 USB 端口转发 |
| `list_usb_devices` | 列出 USB 连接的设备 |

## 前置依赖

- **Node.js** >= 18
- **真机 USB 调试**需要 `iproxy`：`brew install libimobiledevice`

## 工作原理

1. iOS 端的 `LookinMCPBridge` 在 DEBUG 模式下启动一个轻量 HTTP Server（端口 56780）
2. MCP Server 通过 HTTP 请求获取视图数据，转换为 AI 友好的文本格式
3. 真机通过 `iproxy` 将 USB 连接映射为本地端口，无需 WiFi

## License

MIT

#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { LookinBridge } from "./lookin-bridge.js";
import { USBProxy } from "./usb-proxy.js";

// ============================================================
// 配置
// ============================================================
const host = process.env.LOOKIN_HOST || "127.0.0.1";
const portNumber = z.number().int().min(1).max(65535);
const port = portNumber.parse(Number(process.env.LOOKIN_PORT ?? 56780));
const autoUSB = process.env.LOOKIN_USB !== "false" && host === "127.0.0.1"; // 默认开启，设置 LOOKIN_USB=false 可关闭

const bridge = new LookinBridge(host, port, process.env.LOOKIN_TOKEN);
let usbProxy = new USBProxy({ localPort: port, devicePort: port });

// 会话追踪：检测 App 是否重启
let lastSessionId: string | null = null;

const cleanup = () => { try { usbProxy.cleanup(); } catch {} };
process.on("exit", cleanup);
process.on("SIGINT", () => { cleanup(); process.exit(0); });
process.on("SIGTERM", () => { cleanup(); process.exit(0); });

const server = new McpServer({ name: "lookin-mcp", version: "1.0.0" });

// ============================================================
// 智能连接
// ============================================================

interface ConnectResult {
  method: string;       // "direct" | "usb-reuse" | "usb-restart" | "usb-new"
  appRestarted: boolean; // App 是否重启过
  sessionId: string;
}

/**
 * 智能连接策略：
 * 1. 快速 ping → 检查 sessionId 是否变化（检测 App 重启）
 * 2. USB 代理在运行但 ping 不通 → 重启 iproxy
 * 3. 有 USB 设备 → 新建 iproxy
 * 4. 全部失败 → 详细错误
 */
// 自动重连合并为一次；手动启动、停止与自动连接不交叉修改代理。
let connectionTail: Promise<unknown> = Promise.resolve();
function serializeConnection<T>(fn: () => Promise<T> | T): Promise<T> {
  const task = connectionTail.then(fn);
  connectionTail = task.catch(() => {});
  return task;
}

let inFlight: Promise<ConnectResult> | undefined;
function smartConnect(): Promise<ConnectResult> {
  if (!inFlight) inFlight = serializeConnection(connectOnce).finally(() => { inFlight = undefined; });
  return inFlight;
}

async function connectOnce(): Promise<ConnectResult> {
  let usbError: string | undefined;
  // 策略 1: 直连
  try {
    const info = await bridge.pingWithInfo();
    const restarted = lastSessionId !== null && lastSessionId !== info.sessionId;
    if (restarted) {
      console.error(`[lookin-mcp] App 已重启 (session: ${lastSessionId} → ${info.sessionId})`);
    }
    lastSessionId = info.sessionId;
    return { method: "direct", appRestarted: restarted, sessionId: info.sessionId };
  } catch {}

  // 策略 2: USB 代理在运行但连不上 → 重启 iproxy
  if (usbProxy.isRunning) {
    try {
      await usbProxy.restart();
      await sleep(300);
      const info = await bridge.pingWithInfo();
      const restarted = lastSessionId !== null && lastSessionId !== info.sessionId;
      lastSessionId = info.sessionId;
      return { method: "usb-restart", appRestarted: restarted, sessionId: info.sessionId };
    } catch (error) { usbError = String(error); }
  }

  // 策略 3: 新建 USB 转发（不依赖 idevice_id，直接尝试 iproxy）
  if (autoUSB && !usbProxy.isRunning && USBProxy.isAvailable()) {
    try {
      usbProxy.stop();
      usbProxy = new USBProxy({ localPort: port, devicePort: port });
      await usbProxy.start();
      bridge.setHost("127.0.0.1");
      bridge.setPort(port);
      await sleep(300);
      const info = await bridge.pingWithInfo();
      const restarted = lastSessionId !== null && lastSessionId !== info.sessionId;
      lastSessionId = info.sessionId;
      return { method: "usb-new", appRestarted: restarted, sessionId: info.sessionId };
    } catch (error) { usbError = String(error); }
  }

  // 全部失败
  const hasIproxy = USBProxy.isAvailable();

  let msg = "无法连接到 iOS App\n\n";
  if (!hasIproxy) {
    msg += "❌ 未安装 iproxy（真机需要）→ brew install libimobiledevice\n\n";
  }
  if (usbError) msg += `USB 转发：${usbError}\n\n`;
  msg += "请检查:\n";
  msg += "  1. iPhone 已通过 USB 连接到 Mac 并信任此电脑\n";
  msg += "  2. Xcode 已 Run，App 完全启动\n";
  msg += "  3. App 已集成 LookinMCPBridge\n";
  msg += "  4. Xcode 控制台可见 [LookinMCP] HTTP Server started 日志";
  throw new Error(msg);
}

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

/** 统一工具包装 */
async function withConnection<T>(
  action: string,
  fn: () => Promise<T>
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  try {
    await smartConnect();
    const result = await fn();
    return { content: [{ type: "text" as const, text: String(result) }] };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { content: [{ type: "text" as const, text: `${action}失败:\n${msg}` }], isError: true };
  }
}

// ============================================================
// 工具注册
// ============================================================

server.tool(
  "get_view_hierarchy", "获取 iOS App 的视图层级树。建议先用较小的 maxDepth（如 3~5）查看概览，再用 get_children 按需展开感兴趣的节点，避免一次性加载过多数据消耗 token。",
  {
    maxDepth: z.number().int().min(0).max(20).optional().describe("最大遍历深度，默认 8，建议先用 3~5 看概览"),
    maxNodes: z.number().int().min(1).max(2000).optional().describe("最多返回节点数，默认 500"),
    collapseSystemViews: z.boolean().optional().describe("是否折叠系统视图，默认 true"),
  },
  async ({ maxDepth, collapseSystemViews, maxNodes }) =>
    withConnection("获取视图层级", () => bridge.getViewHierarchy(maxDepth, collapseSystemViews ?? true, maxNodes))
);

server.tool(
  "inspect_view", "查看某个视图的详细属性（frame、约束、背景色等）",
  { address: z.string().describe("视图 ID（从工具结果获取）") },
  async ({ address }) => withConnection("查看视图", () => bridge.inspectView(address))
);

server.tool(
  "find_views", "按类名搜索视图（支持模糊匹配）",
  {
    className: z.string().describe("类名，如 'UILabel'、'Button'"),
    onlyVisible: z.boolean().optional().describe("只搜索可见视图，默认 true"),
  },
  async ({ className, onlyVisible }) =>
    withConnection("搜索视图", () => bridge.findViews(className, onlyVisible ?? true))
);

server.tool(
  "get_constraints", "获取视图的 Auto Layout 约束",
  { address: z.string().describe("视图内存地址") },
  async ({ address }) => withConnection("获取约束", () => bridge.getConstraints(address))
);

server.tool(
  "diagnose_view", "诊断视图问题（不可见原因、frame 异常、层级遮挡等）",
  { address: z.string().describe("视图内存地址") },
  async ({ address }) => withConnection("诊断视图", () => bridge.diagnoseView(address))
);

server.tool(
  "get_vc_hierarchy", "获取 ViewController 层级结构",
  {},
  async () => withConnection("获取 VC 层级", () => bridge.getVCHierarchy())
);

server.tool(
  "get_children", "按需加载某个视图的直接子视图（只返回一层）。适合在 get_view_hierarchy 中看到被截断（truncated）的节点时，逐层展开查看，避免一次性加载过多数据。",
  {
    address: z.string().describe("父视图 ID"),
    offset: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(200).optional(),
  },
  async ({ address, offset, limit }) => withConnection("获取子视图", () => bridge.getChildren(address, offset, limit))
);

server.tool(
  "check_connection", "检查与 iOS App 的连接状态",
  async () => {
    try {
      const conn = await smartConnect();
      const status = await bridge.checkConnection();
      const methodNames: Record<string, string> = {
        "direct": "直连（模拟器或已有USB转发）",
        "usb-reuse": "USB（复用已有转发）",
        "usb-restart": "USB（自动重启转发）",
        "usb-new": "USB（自动新建转发）",
      };
      let extra = `\n\n--- 连接信息 ---`;
      extra += `\n连接方式: ${methodNames[conn.method] ?? conn.method}`;
      extra += `\nSession ID: ${conn.sessionId.substring(0, 8)}...`;
      extra += `\nApp 重启: ${conn.appRestarted ? "是（已自动重连）" : "否"}`;
      extra += `\nUSB 代理: ${usbProxy.isRunning ? usbProxy.getStatus() : "未使用"}`;
      return { content: [{ type: "text" as const, text: status + extra }] };
    } catch (error) {
      return { content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }], isError: true };
    }
  }
);

server.tool(
  "start_usb_proxy", "手动启动/重启 USB 端口转发",
  {
    localPort: portNumber.optional().describe("本地端口，默认 56780"),
    devicePort: portNumber.optional().describe("设备端口，默认 56780"),
    udid: z.string().optional().describe("设备 UDID"),
  },
  async ({ localPort, devicePort, udid }) => serializeConnection(async () => {
    try {
      usbProxy.stop();
      usbProxy = new USBProxy({ localPort: localPort ?? port, devicePort: devicePort ?? port, udid });
      const result = await usbProxy.start();
      bridge.setHost("127.0.0.1");
      bridge.setPort(localPort ?? port);
      await sleep(300);
      try {
        const info = await bridge.pingWithInfo();
        lastSessionId = info.sessionId;
        return { content: [{ type: "text" as const, text: `${result}\n\n验证: 连接成功 (session: ${info.sessionId.substring(0, 8)}...)` }] };
      } catch {
        return { content: [{ type: "text" as const, text: `${result}\n\n验证: App 未响应（请确认 App 已启动）` }] };
      }
    } catch (error) {
      return { content: [{ type: "text" as const, text: `失败: ${error instanceof Error ? error.message : String(error)}` }], isError: true };
    }
  })
);

server.tool("stop_usb_proxy", "停止 USB 端口转发",
  async () => serializeConnection(() => ({ content: [{ type: "text" as const, text: usbProxy.stop() }] }))
);

server.tool("list_usb_devices", "列出 USB 连接的 iOS 设备",
  async () => {
    if (!USBProxy.isAvailable()) {
      return { content: [{ type: "text" as const, text: "未安装 libimobiledevice → brew install libimobiledevice" }], isError: true };
    }
    const devices = USBProxy.listDevices();
    if (devices.length === 0) {
      return { content: [{ type: "text" as const, text: "未检测到 USB 设备。请确保 iPhone 已连接并信任此电脑。" }] };
    }
    let result = `检测到 ${devices.length} 台设备:\n`;
    for (const d of devices) result += `  ${d.name} (${d.udid})\n`;
    return { content: [{ type: "text" as const, text: result }] };
  }
);

// ============================================================
// 启动时预连接（后台，不阻塞 MCP 服务）
// ============================================================

/** 预连接：MCP 启动后立即在后台尝试建立连接 */
async function preConnect(): Promise<void> {
  try {
    const conn = await smartConnect();
    console.error(`[lookin-mcp] 预连接成功 (${conn.method}, session: ${conn.sessionId.substring(0, 8)}...)`);
  } catch (error) {
    // 预连接失败不影响 MCP 服务，工具调用时会再次尝试
    console.error(`[lookin-mcp] 预连接未成功，将在首次工具调用时重试`);
  }
}

// ============================================================
// 启动
// ============================================================
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[lookin-mcp] Server started (auto-connect, session tracking)");

  // 后台预连接，不阻塞 MCP 服务注册
  preConnect();
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});

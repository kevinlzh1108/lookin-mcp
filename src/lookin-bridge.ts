/**
 * LookinBridge - 与 iOS 端 LookinMCPBridge HTTP Server 通信
 *
 * v1.1 优化：
 * - iOS 端支持 maxDepth 限制递归深度
 * - 紧凑 frame 格式 "x,y,w,h" 减少 ~70% 体积
 * - 只在非默认值时输出字段
 * - 新增 /children 按需加载接口
 * - find 支持 limit 参数
 */

// ============================================================
// 类型定义（适配 v1.1 精简格式）
// ============================================================

interface ViewNode {
  cls: string;
  addr: string;
  frame: string;           // "x,y,w,h" 紧凑格式
  hidden?: boolean;
  alpha?: number;
  tag?: number;
  text?: string;
  title?: string;
  hasImage?: boolean;
  vc?: string;
  subCount: number;
  truncated?: boolean;     // 被 maxDepth 截断
  collapsed?: boolean;     // 系统视图被折叠
  budgetTruncated?: boolean;
  subs?: ViewNode[];
}

interface ViewDetail {
  cls: string;
  addr: string;
  classChain: string[];
  frame: { x: number; y: number; w: number; h: number };
  bounds: { x: number; y: number; w: number; h: number };
  center: { x: number; y: number };
  hidden: boolean;
  alpha: number;
  opaque: boolean;
  clips: boolean;
  userInteraction: boolean;
  tag: number;
  bgColor?: string;
  tintColor?: string;
  layer: { cornerRadius: number; borderWidth: number; masksToBounds: boolean };
  text?: string;
  font?: string;
  numberOfLines?: number;
  textColor?: string;
  buttonTitle?: string;
  imageSize?: string;
  contentMode?: number;
  contentOffset?: { x: number; y: number };
  contentSize?: { w: number; h: number };
  vc?: string;
  constraintCount: number;
}

interface ConstraintInfo {
  desc: string;
  constant: number;
  priority: number;
  active: boolean;
}

interface AppInfo {
  appName: string;
  bundleId: string;
  deviceName: string;
  osVersion: string;
  screenSize: { w: number; h: number };
  screenScale: number;
  lookinServerVersion: string;
}

interface VCNode {
  cls: string;
  addr: string;
  title?: string;
  viewLoaded: boolean;
  children?: VCNode[];
  presented?: VCNode;
  navStack?: VCNode[];
  tabs?: VCNode[];
  selectedIndex?: number;
}

interface FindResult {
  cls: string;
  addr: string;
  frame: string;
  path: string;
}

// ============================================================
// LookinBridge
// ============================================================

export class LookinBridge {
  private baseURL: string;
  private host: string;
  private port: number;

  constructor(host: string = "127.0.0.1", port: number = 56780, private readonly token?: string) {
    this.host = host;
    this.port = port;
    this.baseURL = `http://${host}:${port}`;
  }

  setPort(port: number): void {
    this.port = port;
    this.baseURL = `http://${this.host}:${port}`;
  }

  setHost(host: string): void {
    this.host = host;
    this.baseURL = `http://${host}:${this.port}`;
  }

  private async request<T>(path: string): Promise<T> {
    const url = `${this.baseURL}${path}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(url, { signal: controller.signal, headers: this.token ? { Authorization: `Bearer ${this.token}` } : undefined, redirect: "error" });
      const data = (await response.json()) as T & { error?: string };
      if (!response.ok || data.error) throw new Error(data.error ?? `HTTP ${response.status}: ${response.statusText}`);
      return data;
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error(`连接超时 - 无法连接到 ${url}。请确保 iOS App 正在运行且已集成 LookinMCPBridge。`);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  // ============================================================
  // 格式化
  // ============================================================

  private parseFrame(frame: string): { x: number; y: number; w: number; h: number } {
    const [x, y, w, h] = frame.split(",").map(Number);
    return { x: x ?? 0, y: y ?? 0, w: w ?? 0, h: h ?? 0 };
  }

  private formatHierarchy(nodes: ViewNode[], indent: number = 0): string {
    let result = "";
    for (const node of nodes) {
      const pad = "  ".repeat(indent);
      const f = this.parseFrame(node.frame);

      // 构建紧凑的一行描述
      let line = `${pad}${node.cls} (${node.addr}) [${f.x},${f.y} ${f.w}x${f.h}]`;

      // 只显示非默认属性
      if (node.hidden) line += " HIDDEN";
      if (node.alpha !== undefined && node.alpha !== 1) line += ` a=${node.alpha}`;
      if (node.text) line += ` "${truncate(node.text, 25)}"`;
      if (node.title) line += ` title="${truncate(node.title, 25)}"`;
      if (node.vc) line += ` vc=${node.vc}`;
      if (f.w === 0 || f.h === 0) line += " ZERO_SIZE";

      result += line + "\n";

      if (node.truncated) {
        result += `${pad}  ... (${node.subCount} children, use inspect or get_children to expand)\n`;
      } else if (node.collapsed) {
        result += `${pad}  ... (system subtree collapsed, use get_children to expand)\n`;
      } else if (node.subs && node.subs.length > 0) {
        result += this.formatHierarchy(node.subs, indent + 1);
      }
      if (node.budgetTruncated) result += `${pad}  ... (node budget reached, use get_children to expand)\n`;
    }
    return result;
  }

  private formatViewDetail(d: ViewDetail): string {
    const lines: string[] = [];
    lines.push(`=== ${d.cls} (${d.addr}) ===`);
    lines.push(`Class: ${d.classChain.slice(0, 4).join(" → ")}${d.classChain.length > 4 ? " → ..." : ""}`);
    lines.push("");
    lines.push(`Frame: (${d.frame.x}, ${d.frame.y}, ${d.frame.w}, ${d.frame.h})`);
    lines.push(`Bounds: (${d.bounds.x}, ${d.bounds.y}, ${d.bounds.w}, ${d.bounds.h})`);
    lines.push(`Center: (${d.center.x}, ${d.center.y})`);
    lines.push("");
    lines.push(`Hidden: ${d.hidden}  Alpha: ${d.alpha}  Clips: ${d.clips}  Opaque: ${d.opaque}`);
    lines.push(`UserInteraction: ${d.userInteraction}  Tag: ${d.tag}`);

    if (d.bgColor) lines.push(`BgColor: ${d.bgColor}`);
    if (d.tintColor) lines.push(`TintColor: ${d.tintColor}`);

    if (d.layer.cornerRadius || d.layer.borderWidth) {
      lines.push(`Layer: corner=${d.layer.cornerRadius} border=${d.layer.borderWidth} masks=${d.layer.masksToBounds}`);
    }

    if (d.text !== undefined) {
      lines.push("");
      lines.push(`Text: "${d.text}"`);
      if (d.font) lines.push(`Font: ${d.font}`);
      if (d.textColor) lines.push(`TextColor: ${d.textColor}`);
      if (d.numberOfLines !== undefined) lines.push(`Lines: ${d.numberOfLines}`);
    }
    if (d.buttonTitle) lines.push(`ButtonTitle: "${d.buttonTitle}"`);
    if (d.imageSize) lines.push(`ImageSize: ${d.imageSize}`);
    if (d.contentOffset) lines.push(`ScrollOffset: (${d.contentOffset.x}, ${d.contentOffset.y})`);
    if (d.contentSize) lines.push(`ScrollSize: (${d.contentSize.w}, ${d.contentSize.h})`);
    if (d.vc) lines.push(`ViewController: ${d.vc}`);
    lines.push(`Constraints: ${d.constraintCount} (use get_constraints for details)`);

    return lines.join("\n");
  }

  private formatVCHierarchy(nodes: VCNode[], indent: number = 0): string {
    let result = "";
    for (const node of nodes) {
      const pad = "  ".repeat(indent);
      let line = `${pad}${node.cls} (${node.addr})`;
      if (node.title) line += ` "${node.title}"`;
      if (!node.viewLoaded) line += " [NOT_LOADED]";
      result += line + "\n";

      if (node.navStack) {
        result += `${pad}  [NavStack ${node.navStack.length}]:\n`;
        result += this.formatVCHierarchy(node.navStack, indent + 2);
      }
      if (node.tabs) {
        result += `${pad}  [Tabs ${node.tabs.length}, selected=${node.selectedIndex}]:\n`;
        result += this.formatVCHierarchy(node.tabs, indent + 2);
      }
      if (node.children) {
        result += this.formatVCHierarchy(node.children, indent + 1);
      }
      if (node.presented) {
        result += `${pad}  [Presented]:\n`;
        result += this.formatVCHierarchy([node.presented], indent + 2);
      }
    }
    return result;
  }

  // ============================================================
  // 公开 API
  // ============================================================

  /** 快速连通性检查，返回 sessionId */
  async pingWithInfo(): Promise<{ sessionId: string; uptime: number }> {
    const url = `${this.baseURL}/appInfo`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);
    try {
      const response = await fetch(url, { signal: controller.signal, headers: this.token ? { Authorization: `Bearer ${this.token}` } : undefined, redirect: "error" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as AppInfo & { sessionId?: string; uptime?: number };
      return { sessionId: data.sessionId ?? "unknown", uptime: data.uptime ?? 0 };
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw new Error("连接超时");
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async checkConnection(): Promise<string> {
    try {
      const info = await this.request<AppInfo>("/appInfo");
      return [
        `连接成功!`,
        `App: ${info.appName} (${info.bundleId})`,
        `Device: ${info.deviceName}`,
        `OS: ${info.osVersion}`,
        `Screen: ${info.screenSize.w}x${info.screenSize.h} @${info.screenScale}x`,
        `Bridge: ${info.lookinServerVersion}`,
      ].join("\n");
    } catch (error) {
      throw new Error(
        `无法连接到 iOS App。\n原因: ${error instanceof Error ? error.message : String(error)}\n\n请确保:\n1. iOS App 正在运行\n2. 已集成 LookinMCPBridge\n3. 端口 ${this.port} 可达`
      );
    }
  }

  async getViewHierarchy(maxDepth?: number, collapseSystem: boolean = true, maxNodes = 500): Promise<string> {
    // 默认 maxDepth=8，防止超大层级
    const depth = maxDepth ?? 8;
    const skipSystem = collapseSystem ? "true" : "false";
    const data = await this.request<{ windows: ViewNode[]; budgetExceeded?: boolean }>(
      `/hierarchy?maxDepth=${depth}&skipSystem=${skipSystem}&maxNodes=${maxNodes}`
    );
    const nodes = data.windows;
    if (!nodes || nodes.length === 0) return "当前没有可见的 UIWindow。";

    const total = countAllNodes(nodes);
    let result = `=== View Hierarchy (depth≤${depth}, ${total} nodes) ===\n\n`;
    result += this.formatHierarchy(nodes);

    if (data.budgetExceeded) result += `\n已达到节点预算（${maxNodes}），可用 get_children 分页展开。\n`;
    if (total > 200) {
      result += `\n提示: 共 ${total} 个节点。可用 inspect_view 查看详情，或用 find_views 搜索特定视图。`;
    }
    return result;
  }

  async getChildren(address: string, offset = 0, limit = 100): Promise<string> {
    const data = await this.request<{ address: string; childCount: number; children: ViewNode[]; nextOffset?: number }>(
      `/children?address=${encodeURIComponent(address)}&offset=${offset}&limit=${limit}`
    );
    if (data.childCount === 0) return `该视图没有子视图。`;

    let result = `=== ${address} 的子视图 (${data.childCount} 个) ===\n\n`;
    for (const child of data.children) {
      const f = this.parseFrame(child.frame);
      let line = `${child.cls} (${child.addr}) [${f.x},${f.y} ${f.w}x${f.h}]`;
      if (child.hidden) line += " HIDDEN";
      if (child.text) line += ` "${truncate(child.text, 30)}"`;
      if (child.vc) line += ` vc=${child.vc}`;
      line += ` (${child.subCount} children)`;
      result += line + "\n";
    }
    if (data.nextOffset !== undefined) result += `\n下一页：offset=${data.nextOffset}\n`;
    return result;
  }

  async inspectView(address: string): Promise<string> {
    const detail = await this.request<ViewDetail>(`/inspect?address=${encodeURIComponent(address)}`);
    return this.formatViewDetail(detail);
  }

  async findViews(className: string, onlyVisible: boolean = true, limit: number = 50): Promise<string> {
    const data = await this.request<{ results: FindResult[]; total: number; limited: boolean }>(
      `/find?className=${encodeURIComponent(className)}&onlyVisible=${onlyVisible}&limit=${limit}`
    );
    const results = data.results;
    if (!results || results.length === 0) return `未找到类名包含 "${className}" 的视图。`;

    let result = `找到 ${data.total} 个匹配 "${className}" 的视图${data.limited ? `（已限制前 ${limit} 个）` : ""}:\n\n`;
    for (const v of results) {
      const f = this.parseFrame(v.frame);
      result += `${v.cls} (${v.addr}) [${f.x},${f.y} ${f.w}x${f.h}]\n`;
      result += `  Path: ${v.path}\n\n`;
    }
    return result;
  }

  async getConstraints(address: string): Promise<string> {
    const data = await this.request<{ constraints: ConstraintInfo[] }>(
      `/constraints?address=${encodeURIComponent(address)}`
    );
    const constraints = data.constraints;
    if (!constraints || constraints.length === 0) return "该视图没有约束。";

    let result = `共 ${constraints.length} 个约束:\n\n`;
    for (const c of constraints) {
      const flag = c.active ? "" : " [INACTIVE]";
      const pri = c.priority < 1000 ? ` @${c.priority}` : "";
      result += `${c.desc}${pri}${flag}\n`;
    }
    return result;
  }

  async diagnoseView(address: string): Promise<string> {
    const d = await this.request<{
      view: ViewNode;
      issues: string[];
      suggestions: string[];
      issueCount: number;
    }>(`/diagnose?address=${encodeURIComponent(address)}`);

    let result = `=== 诊断: ${d.view.cls} (${d.view.addr}) ===\n`;
    result += `Frame: ${d.view.frame}\n\n`;

    if (d.issueCount === 0) {
      result += "未发现明显问题。\n";
    } else {
      result += `发现 ${d.issueCount} 个问题:\n`;
      for (const issue of d.issues) result += `  ⚠ ${issue}\n`;
      if (d.suggestions.length > 0) {
        result += "\n建议:\n";
        for (const s of d.suggestions) result += `  → ${s}\n`;
      }
    }
    return result;
  }

  async getVCHierarchy(): Promise<string> {
    const data = await this.request<{ vcs: VCNode[] }>("/vcHierarchy");
    if (!data.vcs || data.vcs.length === 0) return "未找到 ViewController。";
    let result = "=== ViewController Hierarchy ===\n\n";
    result += this.formatVCHierarchy(data.vcs);
    return result;
  }
}

// ============================================================
// 工具函数
// ============================================================

function truncate(str: string, maxLen: number): string {
  return str.length <= maxLen ? str : str.substring(0, maxLen) + "...";
}

function countAllNodes(nodes: ViewNode[]): number {
  let count = nodes.length;
  for (const node of nodes) {
    if (node.subs) count += countAllNodes(node.subs);
    // 被截断或折叠的节点，加上子视图计数
    else if (node.truncated) count += node.subCount;
  }
  return count;
}

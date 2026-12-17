/**
 * USB Proxy Manager - 通过 iproxy 实现 USB 端口转发
 */

import { spawn, execFileSync, type ChildProcess } from "node:child_process";

export interface USBProxyOptions {
  localPort: number;
  devicePort: number;
  udid?: string;
}

export class USBProxy {
  private process: ChildProcess | null = null;
  private localPort: number;
  private devicePort: number;
  private udid?: string;
  private _isRunning = false;

  constructor(options?: Partial<USBProxyOptions>) {
    this.localPort = options?.localPort ?? 56780;
    this.devicePort = options?.devicePort ?? 56780;
    this.udid = options?.udid;
  }

  static isAvailable(): boolean {
    try {
      execFileSync("which", ["iproxy"], { stdio: "pipe", timeout: 1500 });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 检查是否有 USB 设备
   * 注意：idevice_id 在某些 iOS 版本上不可靠，
   * 所以这个方法仅作为参考，不作为决定性判断
   */
  static hasUSBDevice(): boolean {
    try {
      const output = execFileSync("idevice_id", ["-l"], { timeout: 1500,
        encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
      }).trim();
      return output.length > 0;
    } catch {
      return false;
    }
  }

  static listDevices(): Array<{ udid: string; name: string }> {
    try {
      const output = execFileSync("idevice_id", ["-l"], { timeout: 1500,
        encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
      }).trim();
      if (!output) return [];
      return output.split("\n").filter(l => l.trim()).map(udid => {
        let name = "Unknown";
        try {
          name = execFileSync("idevicename", ["-u", udid.trim()], { encoding: "utf-8", timeout: 1500, stdio: ["ignore", "pipe", "pipe"] }).trim();
        } catch {}
        return { udid: udid.trim(), name };
      });
    } catch {
      return [];
    }
  }

  async start(): Promise<string> {
    if (this.process) throw new Error("USB 转发已启动或正在启动");
    const args = [`${this.localPort}:${this.devicePort}`];
    if (this.udid) args.unshift("-u", this.udid);

    return new Promise((resolve, reject) => {
      const proc = spawn("iproxy", args, { stdio: ["ignore", "ignore", "pipe"] });
      this.process = proc;
      let stderr = "";
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else {
          this._isRunning = true;
          resolve(`USB 转发进程已启动 (localhost:${this.localPort} → device:${this.devicePort})`);
        }
      };
      const clearOwner = () => {
        if (this.process === proc) {
          this.process = null;
          this._isRunning = false;
        }
      };
      proc.stderr?.on("data", (data: Buffer) => {
        stderr = (stderr + data.toString()).slice(-2048);
      });
      proc.once("error", (err: NodeJS.ErrnoException) => {
        clearOwner();
        done(new Error(err.code === "ENOENT"
          ? "未找到 iproxy → brew install libimobiledevice"
          : `iproxy 启动失败: ${err.message}`));
      });
      proc.once("close", (code) => {
        clearOwner();
        done(new Error(`iproxy 退出 (code=${code})${stderr.trim() ? ": " + stderr.trim() : "；请检查端口是否被占用"}`));
      });
      // 进程存活不等于 App 可达，调用方随后验证连接。
      const timer = setTimeout(() => {
        if (this.process === proc && proc.exitCode === null) done();
        else done(new Error("iproxy 启动取消或失败"));
      }, 400);
    });
  }

  stop(): string {
    if (this.process) {
      try { this.process.kill("SIGTERM"); } catch {}
      this.process = null;
      this._isRunning = false;
      return "USB 转发已停止";
    }
    this._isRunning = false;
    return "USB 转发未在运行";
  }

  async restart(): Promise<string> {
    this.stop();
    await new Promise(r => setTimeout(r, 300));
    return this.start();
  }

  get isRunning(): boolean {
    if (this._isRunning && this.process && this.process.exitCode !== null) {
      this._isRunning = false;
      this.process = null;
    }
    return this._isRunning;
  }

  getStatus(): string {
    return this.isRunning
      ? `运行中 (localhost:${this.localPort} → device:${this.devicePort}, PID:${this.process?.pid})`
      : "未运行";
  }

  cleanup(): void { this.stop(); }
}

/**
 * USB Proxy Manager - 通过 iproxy 实现 USB 端口转发
 */

import { spawn, execSync, type ChildProcess } from "node:child_process";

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
      execSync("which iproxy", { stdio: "pipe" });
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
      const output = execSync("idevice_id -l 2>/dev/null || true", {
        encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
      }).trim();
      return output.length > 0;
    } catch {
      return false;
    }
  }

  static listDevices(): Array<{ udid: string; name: string }> {
    try {
      const output = execSync("idevice_id -l 2>/dev/null || true", {
        encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"],
      }).trim();
      if (!output) return [];
      return output.split("\n").filter(l => l.trim()).map(udid => {
        let name = "Unknown";
        try {
          name = execSync(`idevicename -u ${udid} 2>/dev/null`, { encoding: "utf-8" }).trim();
        } catch {}
        return { udid: udid.trim(), name };
      });
    } catch {
      return [];
    }
  }

  private killPortProcess(): void {
    try {
      execSync(`lsof -i :${this.localPort} -t 2>/dev/null | xargs kill -9 2>/dev/null || true`);
    } catch {}
  }

  async start(): Promise<string> {
    if (this._isRunning || this.process) {
      this.stop();
      await new Promise(r => setTimeout(r, 300));
    }

    if (!USBProxy.isAvailable()) {
      throw new Error("未找到 iproxy → brew install libimobiledevice");
    }

    this.killPortProcess();
    await new Promise(r => setTimeout(r, 200));

    const args = [`${this.localPort}:${this.devicePort}`];
    if (this.udid) args.unshift("-u", this.udid);

    return new Promise((resolve, reject) => {
      const proc = spawn("iproxy", args, { stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";
      let resolved = false;

      const done = (success: boolean, msg: string) => {
        if (resolved) return;
        resolved = true;
        if (success) {
          this.process = proc;
          this._isRunning = true;
          resolve(msg);
        } else {
          reject(new Error(msg));
        }
      };

      proc.stderr?.on("data", (data: Buffer) => {
        stderr += data.toString();
        if (stderr.includes("Creating") || stderr.includes("waiting")) {
          done(true, `USB 转发已启动 (localhost:${this.localPort} → device:${this.devicePort})`);
        }
      });

      proc.on("error", (err) => done(false, `iproxy 启动失败: ${err.message}`));
      proc.on("exit", (code) => {
        this._isRunning = false;
        this.process = null;
        done(false, `iproxy 退出 (code=${code})\n${stderr}`);
      });

      setTimeout(() => {
        if (proc.exitCode === null) {
          done(true, `USB 转发已启动 (localhost:${this.localPort} → device:${this.devicePort})`);
        } else {
          done(false, `iproxy 启动超时\n${stderr}`);
        }
      }, 1000);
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

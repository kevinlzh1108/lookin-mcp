import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { USBProxy } from "../dist/usb-proxy.js";

const token = "test-fixture-only-000000000000000000";
const node = { cls: "UILabel", addr: "test-id", frame: "0,0,20,10", subCount: 0 };

test("MCP stdio forwards auth and limits, and reports a stale view as a tool error", async (t) => {
  let session = "first-session";
  let lastHierarchy, lastChildren;
  const http = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (data, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (req.headers.authorization !== `Bearer ${token}`) return send({ error: "missing test token" }, 401);
    if (url.pathname === "/appInfo") return send({
      sessionId: session, uptime: 1, appName: "Fixture", bundleId: "test.fixture",
      deviceName: "Fixture", osVersion: "Fixture", screenSize: { w: 100, h: 100 }, screenScale: 1
    });
    if (url.pathname === "/hierarchy") {
      lastHierarchy = Object.fromEntries(url.searchParams);
      return send({ windows: [node], budgetExceeded: true });
    }
    if (url.pathname === "/children") {
      lastChildren = Object.fromEntries(url.searchParams);
      if (url.searchParams.get("address") !== "test-id") return send({ error: "View ID 已失效" }, 400);
      return send({ address: "test-id", childCount: 3, children: [node], nextOffset: 2 });
    }
    return send({ error: "Unknown test route" }, 404);
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const client = new Client({ name: "lookin-test", version: "1.0.0" });
  t.after(async () => {
    try { await client.close(); } finally {
      http.closeAllConnections();
      await new Promise((resolve, reject) => http.close((err) => err ? reject(err) : resolve()));
    }
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    stderr: "ignore",
    env: { ...process.env, LOOKIN_HOST: "127.0.0.1", LOOKIN_PORT: String(http.address().port), LOOKIN_USB: "false", LOOKIN_TOKEN: token },
  }));
  const hierarchy = await client.callTool({ name: "get_view_hierarchy", arguments: { maxDepth: 3, maxNodes: 10 } });
  assert.equal(hierarchy.isError, undefined);
  assert.match(hierarchy.content[0].text, /节点预算（10）/);
  assert.deepEqual(lastHierarchy, { maxDepth: "3", maxNodes: "10", skipSystem: "true" });
  const page = await client.callTool({ name: "get_children", arguments: { address: "test-id", offset: 1, limit: 1 } });
  assert.match(page.content[0].text, /offset=2/);
  assert.deepEqual(lastChildren, { address: "test-id", offset: "1", limit: "1" });
  const stale = await client.callTool({ name: "get_children", arguments: { address: "stale-id" } });
  assert.equal(stale.isError, true);
  assert.match(stale.content[0].text, /已失效/);
  session = "second-session";
  const connection = await client.callTool({ name: "check_connection" });
  assert.match(connection.content[0].text, /App 重启: 是/);
});

test("USB reports a bind failure without stopping an unrelated local listener", async (t) => {
  const server = createServer((_req, res) => res.end("still running"));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const dir = await mkdtemp(path.join(os.tmpdir(), "lookin-iproxy-"));
  const oldPath = process.env.PATH;
  t.after(async () => {
    process.env.PATH = oldPath;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  // Test double only: no USB device or installed iproxy is used.
  await writeFile(path.join(dir, "iproxy"), "#!/bin/sh\necho 'Address already in use' >&2\nexit 1\n", { mode: 0o700 });
  process.env.PATH = `${dir}${path.delimiter}${oldPath ?? ""}`;
  const port = server.address().port;
  const proxy = new USBProxy({ localPort: port });
  await assert.rejects(proxy.start(), /Address already in use/);
  assert.equal(proxy.isRunning, false);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), "still running");
});

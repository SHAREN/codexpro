import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import net from "node:net";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "codexpro-native-windows-"));
const native = process.platform === "win32";
const common = {
  ...process.env,
  CODEXPRO_ROOT: root,
  CODEXPRO_ALLOWED_ROOTS: root,
  CODEXPRO_TOOL_MODE: "full",
  CODEXPRO_WRITE_MODE: "workspace",
  CODEXPRO_BASH_MODE: "off",
  CODEXPRO_BASH_RUNTIME: "wsl",
  CODEXPRO_POWERSHELL_MODE: "full",
  CODEXPRO_CONNECTION_TEST: "0",
  CODEXPRO_REQUIRE_BASH_SESSION: "1",
  CODEXPRO_BASH_SESSION_ID: "native-smoke",
  CODEXPRO_INHERIT_ENV: "1",
  CODEXPRO_NATIVE_SMOKE_SECRET: "synthetic-canary-value",
  CODEXPRO_EXPOSE_ABSOLUTE_PATHS: "1",
  CODEXPRO_MAX_OUTPUT_BYTES: "4096"
};
// Use the current Node executable directly. No Bash/WSL is used to launch MCP.
async function withClient(overrides, test) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(project, "dist/stdio.js")],
    cwd: project,
    env: { ...common, ...overrides },
    stderr: "pipe"
  });
  const client = new Client({ name: "native-windows-smoke", version: "1" });
  try {
    await client.connect(transport);
    const tools = (await client.listTools()).tools.map(t => t.name);
    const call = (name, args = {}) => client.callTool({ name, arguments: args });
    const good = async (name, args = {}) => {
      const result = await call(name, args);
      assert.notEqual(result.isError, true, JSON.stringify(result.content));
      return result.structuredContent;
    };
    await test({ tools, call, good });
  } finally { await client.close(); }
}

// Authenticated loopback HTTP uses the same protocol as the ChatGPT connector.
// No production credentials, port, or process are touched.
async function httpDiscovery() {
  const port = await new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const port = listener.address().port;
      listener.close(error => error ? reject(error) : resolve(port));
    });
  });
  const token = randomBytes(32).toString("hex");
  const child = spawn(process.execPath, [path.join(project, "dist/http.js")], {
    cwd: project,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...common, CODEXPRO_HOST: "127.0.0.1", CODEXPRO_PORT: String(port), CODEXPRO_HTTP_TOKEN: token, CODEXPRO_REQUIRE_HTTP_TOKEN: "1" }
  });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr = (stderr + String(chunk)).slice(-2000); });
  child.stdout.resume();
  const url = "http://127.0.0.1:" + port;
  const headers = { Authorization: "Bearer " + token };
  const client = new Client({ name: "native-windows-http-smoke", version: "1" });
  try {
    let ready = false;
    for (let i = 0; i < 50; i++) {
      if (child.exitCode !== null) throw new Error("isolated HTTP server exited: " + stderr);
      try {
        const response = await fetch(url + "/healthz", { headers, signal: AbortSignal.timeout(1000) });
        await response.arrayBuffer();
        if (response.ok) { ready = true; break; }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.ok(ready, "isolated HTTP MCP not ready");
    await client.connect(new StreamableHTTPClientTransport(new URL(url + "/mcp"), { requestInit: { headers } }));
    const listed = (await client.listTools()).tools.map(tool => tool.name);
    assert.equal(listed.includes("windows_control"), native);
    assert.equal(listed.includes("powershell"), native);
    assert.equal(listed.includes("bash"), false);
    if (native) {
      const result = await client.callTool({ name: "powershell", arguments: { command: "Write-Output http-native", session_id: "native-smoke" } });
      assert.notEqual(result.isError, true);
      assert.equal(result.structuredContent.exitCode, 0);
      assert.match(result.structuredContent.stdout, /http-native/);
      const disk = await client.callTool({ name: "windows_control", arguments: { action: "disk_space" } });
      assert.equal(disk.structuredContent.ok, true);
    }
    console.log("authenticated HTTP tools/list and native call PASS (" + process.platform + ")");
  } finally {
    await client.close().catch(() => {});
    if (child.exitCode === null) {
      child.kill();
      await new Promise(resolve => { child.once("close", resolve); setTimeout(resolve, 2000).unref(); });
    }
  }
}

try {
  await fs.writeFile(path.join(root, "probe.txt"), "native file access", "utf8");
  await withClient({}, async ({ tools, call, good }) => {
    assert.equal(tools.includes("bash"), false);
    assert.equal(tools.includes("powershell"), native);
    assert.equal(tools.includes("windows_control"), native);
    const cfg = await good("server_config");
    assert.equal(cfg.powershellAvailable, native);
    assert.deepEqual([...cfg.registeredTools].sort(), [...tools].sort());
    const opened = await good("open_current_workspace", { include_skills: false });
    const read = await call("read", { path: "probe.txt" });
    assert.notEqual(read.isError, true);
    assert.match(JSON.stringify(read), /native file access/);
    if (!native) return;
    const disk = await good("windows_control", { action: "disk_space" });
    assert.equal(disk.ok, true);
    assert.equal(disk.commands.length, 0);
    const status = await good("windows_control", { action: "status" });
    assert.equal(status.ok, true);
    assert.ok(status.commands.every(c => !/wsl\.exe$/i.test(c.executable)), "status must not invoke WSL");
    const probe = async (command, extra = {}) => good("powershell", {
      command, session_id: "native-smoke", ...extra
    });
    const unicode = await probe("Write-Output 'Привет, 世界'; Write-Output (Get-Location).Path");
    assert.equal(unicode.exitCode, 0);
    assert.match(unicode.stdout, /Привет, 世界/);
    assert.ok(unicode.stdout.toLowerCase().includes(root.toLowerCase()));
    assert.equal(unicode.shell, "powershell");
    const code = await probe(String.raw`& "$env:SystemRoot\System32\cmd.exe" /d /c 'exit /b 7'`);
    assert.equal(code.exitCode, 7);
    assert.equal((await probe("exit 9")).exitCode, 9);
    const pwshPath = path.join(process.env.ProgramW6432 || process.env.ProgramFiles || "C:\\Program Files", "PowerShell", "7", "pwsh.exe");
    if (await fs.stat(pwshPath).then(() => true, () => false)) {
      const pwsh = await probe("Write-Output 'PS7'; exit 11", { engine: "pwsh" });
      assert.equal(pwsh.exitCode, 11);
      assert.match(pwsh.stdout, /PS7/);
    }
    const env = await probe("if (Test-Path Env:CODEXPRO_NATIVE_SMOKE_SECRET) { exit 91 } else { Write-Output 'env-isolated' }");
    assert.equal(env.exitCode, 0);
    assert.match(env.stdout, /env-isolated/);
    assert.equal((await call("powershell", { command: "Write-Output ok" })).isError, true);
    assert.equal((await call("powershell", { command: "Write-Output ok", session_id: "native-smoke", cwd: ".." })).isError, true);
    assert.equal((await call("windows_control", { action: "wsl_shutdown" })).isError, true);
    const timeout = await probe("Start-Sleep -Seconds 30", { timeout_ms: 1000 });
    assert.equal(timeout.timedOut, true);
    assert.ok(timeout.durationMs < 12000, "native timeout was not bounded");
    const capped = await probe("Write-Output ('x' * 20000)");
    assert.equal(capped.truncated, true);
    const redacted = await probe("Write-Output ('Authorization: Bearer ' + ('x' * 30))");
    assert.match(redacted.stdout, /REDACTED_SECRET/);
    assert.ok(!redacted.stdout.includes("x".repeat(30)));
    const wrapped = await good("codexpro", { action: "powershell", args: { command: "Write-Output wrapped", session_id: "native-smoke" } });
    assert.match(wrapped.stdout, /wrapped/);
  });
  if (native) {
    // Fault isolation: the explicit WSL launcher is a native Node executable
    // which deterministically rejects the Linux shell arguments. No real WSL
    // shutdown or WSL startup is necessary for this negative path.
    await withClient({ CODEXPRO_BASH_MODE: "full", CODEXPRO_BASH_EXECUTABLE: process.execPath },
      async ({ tools, call, good }) => {
        assert.ok(tools.includes("bash"));
        const failed = await call("bash", { command: "echo never", session_id: "native-smoke", timeout_ms: 2000 });
        assert.ok(failed.isError || failed.structuredContent.exitCode !== 0);
        const healthy = await good("powershell", { command: "Write-Output still-native", session_id: "native-smoke" });
        assert.match(healthy.stdout, /still-native/);
        assert.equal((await good("windows_control", { action: "disk_space" })).ok, true);
      });
  }
  for (const overrides of [
    { CODEXPRO_POWERSHELL_MODE: "off" },
    { CODEXPRO_WRITE_MODE: "handoff" },
    { CODEXPRO_TOOL_MODE: "standard" },
    { CODEXPRO_CONNECTION_TEST: "1" }
  ]) {
    await withClient(overrides, async ({ tools, call }) => {
      assert.equal(tools.includes("powershell"), false);
      if (tools.includes("codexpro")) {
        const denied = await call("codexpro", { action: "powershell", args: { command: "Write-Output denied" } });
        assert.equal(denied.isError, true);
      }
      if (overrides.CODEXPRO_WRITE_MODE === "handoff" && tools.includes("windows_control")) {
        const denied = await call("windows_control", { action: "wsl_shutdown", session_id: "native-smoke" });
        assert.equal(denied.isError, true);
      }
    });
  }
  await httpDiscovery();
  console.log("native-windows-smoke PASS (" + process.platform + "; Bash disabled, WSL configured, no WSL start/stop)");
} finally {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(error => console.error("fixture cleanup:", error.message));
}


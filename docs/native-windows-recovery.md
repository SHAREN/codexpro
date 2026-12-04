# Windows-native operation and emergency recovery

Tracking: SHAREN/codexpro issue #16 — native Home PC PowerShell and Windows recovery without WSL.

## Architecture and configuration

Run the MCP server itself as a Windows Node.js process with its entrypoint, working directory, logs, configuration and autostart on Windows paths. The MCP transport/tunnel and authentication must remain independent of Linux. Keep WSL for Linux workloads; never implement Windows recovery by invoking PowerShell through WSL Bash.

- `windows_control`: Windows-only predefined actions in full tool mode. `status` and `disk_space` do not invoke WSL. `wsl_status` and `wsl_list` explicitly query WSL.
- `powershell`: opt-in **full native shell**, available only on Windows with `CODEXPRO_POWERSHELL_MODE=full`, `CODEXPRO_TOOL_MODE=full`, `CODEXPRO_WRITE_MODE=workspace`, and connection-test mode off. Default engine is Windows PowerShell; set `engine=pwsh` for installed PowerShell 7. Bash may be off or configured for WSL; neither is needed by these Windows tools.
- `bash`: POSIX/Linux, not a generic Windows command transport. Never silently retry a Linux command as PowerShell.
- `server_config` reports the new mode, whether it is available, and registered tools. Verify with a real MCP `tools/list` call as well.

The native full shell is **not a filesystem sandbox** (same trust boundary as full Bash). Workspace path guards validate the working directory; command contents are executable code at the Windows service account's existing privileges. Do not enable on untrusted endpoints. Server authentication, shell-session guard, bounded execution, restricted child environment, output redaction and owner authorization remain required; do not use full shell to bypass protected file tools or access credentials. No automatic elevation. System-changing Windows Control actions additionally require workspace write mode and the configured shell session guard.

## Recovery

Prefer the following dedicated actions, with explicit owner authorization before changing system state.

| Action | Purpose |
| --- | --- |
| status | Windows uptime, disks and WSL/Host Compute service state; does not launch WSL |
| disk_space | C:, D:, E: free/used bytes, if present |
| wsl_status / wsl_list | Explicit WSL status / distributions |
| service_status | Only WslService, LxssManager or vmcompute |
| event_log | Bounded WSL / Hyper-V / System event diagnostics |
| wsl_terminate | Terminate only the named distribution |
| wsl_shutdown | Stop all WSL instances |
| wsl_recover | Bounded shutdown/service recovery; force-kill only a confirmed STOP_PENDING WslService; no disk modifications |
| wsl_start | Start only the named distribution using /bin/true |
| service_restart | Restart an allowlisted Windows service; consider impact before approval |

First inspect free space and logs. A read-only filesystem following I/O errors may need a full shutdown, not merely a distro termination. After recovery verify the named distro starts, the Linux filesystem is writable, and the required runner reconnects. A successful WSL status or start by itself does not prove rootfs health. Do not restart Windows or modify virtual disks during ordinary MCP recovery.

## Tool discovery and release acceptance

1. Build on a separate Home PC worktree; do not overwrite the canonical production dist during tests. Keep the existing authenticated transport, watchdog and rollback path.
2. Run `npm run windows:smoke` from **native Windows**, e.g. a Windows terminal/SSH session, not a Windows Node process launched via WSL interop. The latter can produce misleading Windows PowerShell child-process behavior on this host. The test starts isolated stdio and authenticated loopback HTTP MCPs, exercises real tools/list, Unicode, exit codes, PowerShell 7 if present, timeout, output cap, session guard, redaction, restricted environment, mode gating, and mock Linux launcher failure. It does not stop or start WSL. Linux CI checks that the Windows-only tools are absent.
3. Before deployment compare tool inventory and runtime/source provenance against the running Home PC server; do not replace a newer/divergent live build with older main. Preserve a hashed rollback, validate a restore in an isolated process, and obtain explicit approval for a controlled production MCP restart. No live WSL stop test without separate approval/maintenance window.
4. After the new server starts, verify the authenticated endpoint's real tools/list contains both native tools. If ChatGPT still shows the old list, refresh/reimport the connected MCP tool definitions using the app's available management UI and start a fresh chat if needed. Do not weaken authentication, expose a new public endpoint, or treat a locally registered tool as actually available in ChatGPT. The stable codexpro wrapper may dispatch enabled actions if it is already exposed by the connector; it cannot bypass tool registration policy.
5. Call windows_control/status, disk_space and powershell via the actual ChatGPT Home PC connection. After authorization, stop WSL via the Windows-only tool and verify these read-only native tools still succeed without triggering a distro start. Start WSL via windows_control/wsl_start, verify write and runner online. Keep existing SSH as fallback, not the normal dependency.
6. Confirm all existing Bash and file operations still work. Record exact source commit, release, actual tool list and live evidence; no claim of production acceptance before these checks.

The previously observed live server registered windows_control while the ChatGPT session did not expose it. The isolated protocol test proves server publication, not that an existing ChatGPT connector cache has refreshed. Client-side refresh is a separate acceptance gate.


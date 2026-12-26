import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { connectXcodeMcpServer } from "../src/mcp/xcode-mcp-client.js";

const silentServer = `
require("node:fs").writeFileSync(process.argv[2], String(process.pid));
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, method, params } = JSON.parse(line);
	if (method !== "initialize") return;
	console.log(JSON.stringify({ jsonrpc: "2.0", id, result: {
		protocolVersion: params.protocolVersion,
		capabilities: { tools: {} },
		serverInfo: { name: "silent", version: "1" },
	} }));
});
`;

function isRunning(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

it("stops the server when it never lists its tools", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-xcode-mcp-"));
	const script = join(dir, "server.cjs");
	const pidFile = join(dir, "pid");
	writeFileSync(script, silentServer);
	try {
		await expect(
			connectXcodeMcpServer(
				{
					name: "silent",
					command: process.execPath,
					args: [script, pidFile],
					env: [],
				},
				dir,
				{ enabled: false, log() {}, error() {} },
				50,
			),
		).rejects.toThrow("timed out");
		expect(existsSync(pidFile)).toBe(true);
		const pid = Number(readFileSync(pidFile, "utf8"));
		await vi.waitFor(() => expect(isRunning(pid)).toBe(false), 4000);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

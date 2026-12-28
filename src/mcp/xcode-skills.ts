import type * as acp from "@agentclientprotocol/sdk";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import type { DebugLogger, PiXcodeOptions } from "../types.js";

const run = promisify(execFile);
const SKILLS_TIMEOUT_MS = 10_000;
const PLUGIN_PATH_ARGS = [
	"run-agent",
	"plugin",
	"path",
	"--plugin-format",
	"claude",
];
const skillsPathCache = new Map<string, string[]>();

export function clearXcodeSkillsCache(): void {
	skillsPathCache.clear();
}

export async function findXcodeSkillPaths(
	mcpServers: acp.McpServer[] | undefined,
	options: PiXcodeOptions,
	logger: DebugLogger,
): Promise<string[]> {
	if (options.noXcodeSkills) {
		logger.log("Xcode skills disabled by --no-xcode-skills");
		return [];
	}
	const bridge = findBridge(mcpServers);
	if (!bridge) return [];
	const cacheKey = JSON.stringify([
		bridge.command,
		bridge.args,
		bridge.env.DEVELOPER_DIR ?? "",
		bridge.env.MCP_XCODE_PID ?? "",
	]);
	const cached = skillsPathCache.get(cacheKey);
	if (cached) {
		logger.log("Using cached Xcode skills", { paths: cached });
		return cached;
	}
	try {
		const { stdout, stderr } = await run(
			bridge.command,
			[...bridge.args, ...PLUGIN_PATH_ARGS],
			{ env: { ...process.env, ...bridge.env }, timeout: SKILLS_TIMEOUT_MS },
		);
		const path = join(stdout.trim(), "skills");
		const found = stdout.trim() !== "" && existsSync(path);
		logger.log(found ? "Found Xcode skills" : "Xcode gave no skills", {
			path,
			stderr: stderr.trim() || undefined,
		});
		const resolved = found ? [path] : [];
		skillsPathCache.set(cacheKey, resolved);
		return resolved;
	} catch (error) {
		logger.error("Failed to get Xcode skills", error);
		return [];
	}
}

function findBridge(
	mcpServers: acp.McpServer[] | undefined,
): { command: string; args: string[]; env: Record<string, string> } | undefined {
	for (const server of mcpServers ?? []) {
		if (!("command" in server)) continue;
		const words = [server.command, ...server.args];
		const index = words.findIndex((word) => basename(word) === "mcpbridge");
		if (index === -1) continue;
		return {
			command: server.command,
			args: server.args.slice(0, index),
			env: Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
		};
	}
	return undefined;
}

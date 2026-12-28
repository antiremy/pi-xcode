import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	clearXcodeSkillsCache,
	findXcodeSkillPaths,
} from "../src/mcp/xcode-skills.js";

const logger = { enabled: true, log: vi.fn(), error: vi.fn() };
let dir: string;
let skills: string;

beforeEach(() => {
	vi.clearAllMocks();
	clearXcodeSkillsCache();
	dir = mkdtempSync(join(tmpdir(), "pi-xcode-skills-"));
	skills = join(dir, "skills");
	mkdirSync(skills);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function script(name: string, body: string): string {
	const path = join(dir, name);
	writeFileSync(path, `#!/bin/sh\n${body}\n`);
	chmodSync(path, 0o755);
	return path;
}

function server(command: string, args: string[] = []) {
	return {
		name: "xcode-tools",
		command,
		args,
		env: [{ name: "SKILLS_ROOT", value: dir }],
	};
}

const okBody = `[ "$*" = "run-agent plugin path --plugin-format claude" ] && echo "$SKILLS_ROOT"`;

describe("findXcodeSkillPaths", () => {
	it("asks the bridge Xcode launched us with, using its env", async () => {
		const bridge = script("mcpbridge", okBody);
		expect(await findXcodeSkillPaths([server(bridge)], {}, logger)).toEqual([skills]);
	});

	it("works through the older xcrun mcpbridge form", async () => {
		const xcrun = script("xcrun", `[ "$1" = mcpbridge ] && shift && ${okBody}`);
		expect(
			await findXcodeSkillPaths([server(xcrun, ["mcpbridge"])], {}, logger),
		).toEqual([skills]);
	});

	it("does not run anything when turned off or without the bridge", async () => {
		const bridge = script("mcpbridge", okBody);
		const other = script("other", `touch "${dir}/ran"; echo "${dir}"`);
		expect(
			await findXcodeSkillPaths([server(bridge)], { noXcodeSkills: true }, logger),
		).toEqual([]);
		expect(await findXcodeSkillPaths([server(other)], {}, logger)).toEqual([]);
		expect(await findXcodeSkillPaths(undefined, {}, logger)).toEqual([]);
		expect(() => rmSync(join(dir, "ran"))).toThrow();
	});

	it("goes on without skills when the bridge fails or prints nothing", async () => {
		const failing = script("mcpbridge", "exit 1");
		expect(await findXcodeSkillPaths([server(failing)], {}, logger)).toEqual([]);
		expect(logger.error).toHaveBeenCalled();
		const silent = script("mcpbridge", "exit 0");
		expect(await findXcodeSkillPaths([server(silent)], {}, logger)).toEqual([]);
	});

	it("caches discovered skill paths across sessions for the same Xcode process", async () => {
		const counterFile = join(dir, "runs");
		const bridge = script(
			"mcpbridge",
			`echo 1 >> "${counterFile}"; ${okBody}`,
		);
		const session1 = {
			...server(bridge),
			env: [
				{ name: "SKILLS_ROOT", value: dir },
				{ name: "MCP_XCODE_PID", value: "999" },
				{ name: "MCP_XCODE_SESSION_ID", value: "s1" },
			],
		};
		const session2 = {
			...server(bridge),
			env: [
				{ name: "SKILLS_ROOT", value: dir },
				{ name: "MCP_XCODE_PID", value: "999" },
				{ name: "MCP_XCODE_SESSION_ID", value: "s2" },
			],
		};
		expect(await findXcodeSkillPaths([session1], {}, logger)).toEqual([skills]);
		expect(await findXcodeSkillPaths([session2], {}, logger)).toEqual([skills]);
		const { readFileSync } = await import("node:fs");
		expect(readFileSync(counterFile, "utf8").trim().split("\n")).toHaveLength(1);
	});
});

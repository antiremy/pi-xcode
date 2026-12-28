import { describe, expect, it } from "vitest";
import { formatDoctorReport, runDoctor } from "../src/doctor.js";
import { copyToClipboard, setupInstructions } from "../src/extension.js";
import { launcherScript } from "../src/launcher.js";
import {
	formatAdditionalDirectoriesPrompt,
	normalizeAdditionalDirectories,
} from "../src/pi-session-manager.js";

describe("pi-xcode doctor", () => {
	it("passes when Node, launcher, Xcode 27+, mcpbridge, and Pi models are healthy", async () => {
		const launcherPath = "/Users/dev/.pi/agent/pi-xcode/bin/pi-xcode";
		const script = launcherScript({
			nodePath: "/opt/homebrew/bin/node",
			cliPath: "/opt/pi-xcode/dist/cli.js",
			hostPiDir: "/opt/pi",
		});
		const existing = new Set([
			launcherPath,
			"/opt/homebrew/bin/node",
			"/opt/pi-xcode/dist/cli.js",
			"/opt/pi/package.json",
			"/Applications/Xcode.app/Contents/Developer/usr/bin/mcpbridge",
		]);

		const report = await runDoctor({
			platform: "darwin",
			nodeVersion: "24.2.0",
			launcherPath,
			fileExists: (path) => existing.has(path),
			readText: (path) => (path === launcherPath ? script : undefined),
			runCommand: async () => ({
				stdout: "Xcode 27.3\nBuild version 27C100\n",
				stderr: "",
			}),
			listAvailableModels: async () => [
				{ provider: "anthropic", id: "claude-sonnet-4-5" },
				{ provider: "openai", id: "gpt-5.2-codex" },
			],
		});

		expect(report.ok).toBe(true);
		const rendered = formatDoctorReport(report);
		expect(rendered).toContain("[OK] Node.js: v24.2.0");
		expect(rendered).toContain("[OK] Pi launcher");
		expect(rendered).toContain("[OK] Xcode: Xcode 27.3");
		expect(rendered).toContain("[OK] Xcode mcpbridge");
		expect(rendered).toContain("[OK] Pi models: 2 usable models across 2 providers");
	});

	it("fails when Node or Xcode is too old, launcher target is broken, or no Pi models have auth", async () => {
		const launcherPath = "/Users/dev/.pi/agent/pi-xcode/bin/pi-xcode";
		const script = launcherScript({
			nodePath: "/missing/node",
			cliPath: "/missing/cli.js",
			hostPiDir: "/missing/pi",
		});

		const report = await runDoctor({
			platform: "darwin",
			nodeVersion: "20.11.0",
			launcherPath,
			fileExists: (path) => path === launcherPath,
			readText: () => script,
			runCommand: async (cmd) => {
				if (cmd === "xcodebuild") {
					return { stdout: "Xcode 26.2\n", stderr: "" };
				}
				throw new Error("not found");
			},
			listAvailableModels: async () => [],
		});

		expect(report.ok).toBe(false);
		expect(report.checks.filter((c) => c.status === "fail").map((c) => c.name)).toEqual([
			"Node.js",
			"Pi launcher",
			"Xcode",
			"Pi models",
		]);
	});
});

describe("setup instructions and workspace directories", () => {
	it("notes clipboard copy in /xcode-setup instructions when copied", () => {
		expect(setupInstructions("/path/to/pi-xcode", true)).toContain(
			"/path/to/pi-xcode (copied to clipboard)",
		);
		expect(setupInstructions("/path/to/pi-xcode", false)).not.toContain(
			"copied to clipboard",
		);
		expect(copyToClipboard("/path/to/pi-xcode", "linux")).toBe(false);
	});

	it("normalizes additionalDirectories without duplicating cwd", () => {
		const dirs = normalizeAdditionalDirectories("/work/App", [
			"/work/App",
			"../SharedKit",
			"../SharedKit",
			"  /work/CoreDSP  ",
		]);
		expect(dirs).toEqual(["/work/SharedKit", "/work/CoreDSP"]);
		expect(formatAdditionalDirectoriesPrompt(dirs)).toBe(
			"Additional Xcode workspace directories in scope:\n- /work/SharedKit\n- /work/CoreDSP",
		);
		expect(formatAdditionalDirectoriesPrompt([])).toBeUndefined();
	});
});

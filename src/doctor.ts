import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	createAgentSessionServices,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { HOST_PI_ENV } from "./host-pi.js";
import { defaultLauncherPath } from "./launcher.js";

const execFileAsync = promisify(execFile);
const MIN_NODE = [22, 19, 0] as const;
const MIN_XCODE_MAJOR = 27;

export type DoctorCheckStatus = "pass" | "warn" | "fail" | "info";

export interface DoctorCheck {
	name: string;
	status: DoctorCheckStatus;
	detail: string;
}

export interface DoctorReport {
	ok: boolean;
	checks: DoctorCheck[];
}

export interface DoctorDeps {
	platform?: NodeJS.Platform;
	nodeVersion?: string;
	launcherPath?: string;
	developerDir?: string;
	cwd?: string;
	fileExists?(path: string): boolean;
	readText?(path: string): string | undefined;
	runCommand?(
		command: string,
		args: string[],
	): Promise<{ stdout: string; stderr: string }>;
	listAvailableModels?(): Promise<ReadonlyArray<{ provider: string; id: string }>>;
}

export async function runDoctor(deps: DoctorDeps = {}): Promise<DoctorReport> {
	const platform = deps.platform ?? process.platform;
	const nodeVersion = deps.nodeVersion ?? process.versions.node;
	const launcherPath = deps.launcherPath ?? defaultLauncherPath();
	const fileExists = deps.fileExists ?? existsSync;
	const readText =
		deps.readText ??
		((path: string) => {
			try {
				return readFileSync(path, "utf8");
			} catch {
				return undefined;
			}
		});
	const runCommand =
		deps.runCommand ??
		(async (command: string, args: string[]) => {
			const { stdout, stderr } = await execFileAsync(command, args, {
				timeout: 5000,
			});
			return { stdout, stderr };
		});
	const listAvailableModels =
		deps.listAvailableModels ??
		(async () => {
			const cwd = deps.cwd ?? process.cwd();
			const settingsManager = SettingsManager.create(cwd);
			const services = await createAgentSessionServices({
				cwd,
				settingsManager,
			});
			return services.modelRuntime.getAvailable();
		});

	const checks: DoctorCheck[] = [];

	checks.push(checkNodeVersion(nodeVersion));
	checks.push(checkLauncher(launcherPath, fileExists, readText));
	checks.push(
		...(await checkXcodeAndBridge(
			platform,
			deps.developerDir ?? process.env.DEVELOPER_DIR,
			fileExists,
			runCommand,
		)),
	);
	checks.push(await checkPiModels(listAvailableModels));

	const ok = checks.every((check) => check.status !== "fail");
	return { ok, checks };
}

export function formatDoctorReport(report: DoctorReport): string {
	const symbol = (status: DoctorCheckStatus): string => {
		switch (status) {
			case "pass":
				return "[OK]";
			case "warn":
				return "[WARN]";
			case "fail":
				return "[FAIL]";
			case "info":
				return "[INFO]";
		}
	};
	const lines = [
		"pi-xcode doctor",
		"",
		...report.checks.map(
			(check) => `${symbol(check.status)} ${check.name}: ${check.detail}`,
		),
		"",
		report.ok
			? "All required pi-xcode checks passed."
			: "One or more required checks failed.",
	];
	return lines.join("\n");
}

function checkNodeVersion(version: string): DoctorCheck {
	const parts = version
		.replace(/^v/u, "")
		.split(".")
		.map((part) => Number.parseInt(part, 10));
	const [maj = 0, min = 0, patch = 0] = parts;
	const supported =
		maj > MIN_NODE[0] ||
		(maj === MIN_NODE[0] && min > MIN_NODE[1]) ||
		(maj === MIN_NODE[0] && min === MIN_NODE[1] && patch >= MIN_NODE[2]);
	return {
		name: "Node.js",
		status: supported ? "pass" : "fail",
		detail: supported
			? `v${version.replace(/^v/u, "")} (>= ${MIN_NODE.join(".")})`
			: `v${version.replace(/^v/u, "")} is too old; Node.js >= ${MIN_NODE.join(".")} is required`,
	};
}

function checkLauncher(
	launcherPath: string,
	fileExists: (path: string) => boolean,
	readText: (path: string) => string | undefined,
): DoctorCheck {
	if (!fileExists(launcherPath)) {
		return {
			name: "Pi launcher",
			status: "info",
			detail: `Not found at ${launcherPath} (run /xcode-setup in Pi, or use global pi-xcode binary)`,
		};
	}
	const script = readText(launcherPath) ?? "";
	const hostMatch = new RegExp(`${HOST_PI_ENV}='([^']+)'`, "u").exec(script);
	const execMatch = /exec '([^']+)' '([^']+)'/u.exec(script);
	const missing: string[] = [];
	if (hostMatch?.[1] && !fileExists(join(hostMatch[1], "package.json"))) {
		missing.push(`Pi install (${hostMatch[1]})`);
	}
	if (execMatch?.[1] && !fileExists(execMatch[1])) {
		missing.push(`Node binary (${execMatch[1]})`);
	}
	if (execMatch?.[2] && !fileExists(execMatch[2])) {
		missing.push(`CLI entrypoint (${execMatch[2]})`);
	}
	if (missing.length > 0) {
		return {
			name: "Pi launcher",
			status: "fail",
			detail: `${launcherPath} points to missing ${missing.join(", ")}. Run /xcode-setup in Pi to refresh it.`,
		};
	}
	return {
		name: "Pi launcher",
		status: "pass",
		detail: launcherPath,
	};
}

async function checkXcodeAndBridge(
	platform: NodeJS.Platform,
	developerDir: string | undefined,
	fileExists: (path: string) => boolean,
	runCommand: (
		command: string,
		args: string[],
	) => Promise<{ stdout: string; stderr: string }>,
): Promise<DoctorCheck[]> {
	if (platform !== "darwin") {
		return [
			{
				name: "Xcode",
				status: "warn",
				detail: `Running on ${platform}; Xcode Intelligence requires macOS with Xcode ${MIN_XCODE_MAJOR}+`,
			},
		];
	}

	const checks: DoctorCheck[] = [];
	try {
		const { stdout } = await runCommand("xcodebuild", ["-version"]);
		const firstLine = stdout.trim().split(/\r?\n/u)[0] ?? "";
		const match = /Xcode\s+(\d+)(?:\.(\d+))?/iu.exec(firstLine);
		if (!match) {
			checks.push({
				name: "Xcode",
				status: "warn",
				detail: `Could not parse xcodebuild version output (${firstLine || "empty"})`,
			});
		} else {
			const major = Number.parseInt(match[1]!, 10);
			checks.push({
				name: "Xcode",
				status: major >= MIN_XCODE_MAJOR ? "pass" : "fail",
				detail:
					major >= MIN_XCODE_MAJOR
						? firstLine
						: `${firstLine} found; custom ACP agents require Xcode ${MIN_XCODE_MAJOR} or newer`,
			});
		}
	} catch {
		checks.push({
			name: "Xcode",
			status: "warn",
			detail:
				"xcodebuild did not report an active Xcode app (check `xcode-select -p`)",
		});
	}

	const defaultBridge = developerDir
		? join(developerDir, "usr", "bin", "mcpbridge")
		: "/Applications/Xcode.app/Contents/Developer/usr/bin/mcpbridge";
	if (fileExists(defaultBridge)) {
		checks.push({
			name: "Xcode mcpbridge",
			status: "pass",
			detail: defaultBridge,
		});
	} else {
		try {
			const { stdout } = await runCommand("xcrun", ["--find", "mcpbridge"]);
			const resolved = stdout.trim();
			checks.push({
				name: "Xcode mcpbridge",
				status: resolved ? "pass" : "warn",
				detail: resolved || "xcrun did not locate mcpbridge",
			});
		} catch {
			checks.push({
				name: "Xcode mcpbridge",
				status: "warn",
				detail: `Not found at ${defaultBridge} or via xcrun`,
			});
		}
	}

	return checks;
}

async function checkPiModels(
	listAvailableModels: () => Promise<
		ReadonlyArray<{ provider: string; id: string }>
	>,
): Promise<DoctorCheck> {
	try {
		const models = await listAvailableModels();
		if (models.length === 0) {
			return {
				name: "Pi models",
				status: "fail",
				detail: "No authenticated Pi models found. Run `pi` then `/login`.",
			};
		}
		const providers = new Set(models.map((model) => model.provider));
		return {
			name: "Pi models",
			status: "pass",
			detail: `${models.length} usable model${models.length === 1 ? "" : "s"} across ${providers.size} provider${providers.size === 1 ? "" : "s"}`,
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			name: "Pi models",
			status: "fail",
			detail: `Failed to inspect Pi models: ${message}`,
		};
	}
}

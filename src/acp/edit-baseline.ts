import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { DebugLogger } from "../types.js";
import { ensureAbsolutePath } from "../util/paths.js";
import type { AcpClient } from "./client.js";
import { isDiffTool } from "./diff-artifacts.js";

const BASELINE_TIMEOUT_MS = 1000;

export interface EditBaselineOptions {
	cwd: string;
	getSessionId(): string | undefined;
	getConnection(): AcpClient | undefined;
	clientCanEditFiles(): boolean;
	logger: DebugLogger;
	timeoutMs?: number;
}

// Xcode snapshots a file when its edit card arrives, and handles messages in
// order. A reply to a later read means the snapshot is done, so Pi can write.
export function createEditBaselineExtension(options: EditBaselineOptions) {
	return (pi: ExtensionAPI): void => {
		pi.on("tool_call", async (event) => {
			if (!isDiffTool(event.toolName)) return;
			const path = (event.input as { path?: unknown }).path;
			if (typeof path !== "string") return;
			await waitForBaseline(options, ensureAbsolutePath(path, options.cwd));
		});
	};
}

async function waitForBaseline(
	options: EditBaselineOptions,
	path: string,
): Promise<void> {
	const sessionId = options.getSessionId();
	const connection = options.getConnection();
	if (!sessionId || !connection?.readTextFile) return;
	if (!options.clientCanEditFiles()) return;

	const startedAt = Date.now();
	const reply = connection.readTextFile({ sessionId, path, line: 1, limit: 1 }).then(
		() => "read",
		() => "refused",
	);
	const outcome = await withTimeout(
		reply,
		options.timeoutMs ?? BASELINE_TIMEOUT_MS,
	);
	options.logger.log("Waited for Xcode edit baseline", {
		path,
		outcome,
		durationMs: Date.now() - startedAt,
	});
}

async function withTimeout(
	reply: Promise<string>,
	timeoutMs: number,
): Promise<string> {
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<string>((resolve) => {
		timer = setTimeout(() => resolve("timeout"), timeoutMs);
	});
	try {
		return await Promise.race([reply, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

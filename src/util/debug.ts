import { mkdirSync, renameSync, statSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import type { DebugLogger } from "../types.js";

const DEFAULT_MAX_LOG_BYTES = 10 * 1024 * 1024;

export interface DebugLoggerOptions {
	maxBytes?: number;
}

export function defaultDebugLogPath(): string {
	return join(homedir(), ".pi", "agent", "pi-xcode", "debug.log");
}

export function createDebugLogger(
	enabled: boolean,
	logPath = defaultDebugLogPath(),
	options?: DebugLoggerOptions,
): DebugLogger {
	const maxBytes = options?.maxBytes ?? DEFAULT_MAX_LOG_BYTES;
	let initialized = false;
	let buffered: string[] = [];
	let scheduled = false;
	let writeChain: Promise<void> = Promise.resolve();

	const initOnce = () => {
		if (initialized) return;
		initialized = true;
		try {
			mkdirSync(dirname(logPath), { recursive: true });
			const stat = statSync(logPath);
			if (stat.isFile() && stat.size >= maxBytes) {
				renameSync(logPath, `${logPath}.1`);
			}
		} catch {
			// Ignore missing file or filesystem issues; never write to stdio.
		}
	};

	const drainBuffer = () => {
		scheduled = false;
		if (buffered.length === 0) return;
		const chunk = buffered.join("");
		buffered = [];
		writeChain = writeChain
			.then(async () => {
				initOnce();
				await appendFile(logPath, chunk, "utf8");
			})
			.catch(() => {
				// ACP uses stdout for protocol messages. Avoid fallback logging that could corrupt stdio.
			});
	};

	const write = (
		level: "debug" | "error",
		message: string,
		details?: unknown,
	) => {
		if (!enabled) return;
		const payload = details === undefined ? "" : ` ${safeStringify(details)}`;
		buffered.push(
			`${new Date().toISOString()} ${level.toUpperCase()} ${message}${payload}\n`,
		);
		if (!scheduled) {
			scheduled = true;
			queueMicrotask(drainBuffer);
		}
	};

	return {
		enabled,
		log: (message, details) => write("debug", message, details),
		error: (message, error) => write("error", message, serializeError(error)),
		flush: async () => {
			drainBuffer();
			await writeChain;
		},
	};
}

function serializeError(error: unknown): unknown {
	if (error instanceof Error) {
		return {
			name: error.name,
			message: error.message,
			stack: error.stack,
		};
	}
	return error;
}

function safeStringify(value: unknown): string {
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

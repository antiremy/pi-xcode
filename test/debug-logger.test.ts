import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDebugLogger } from "../src/util/debug.js";

describe("createDebugLogger", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-xcode-debug-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("batches async writes and flushes them in order", async () => {
		const logPath = join(dir, "nested", "debug.log");
		const logger = createDebugLogger(true, logPath);
		logger.log("first", { n: 1 });
		logger.error("second", new Error("boom"));
		await logger.flush?.();

		const content = readFileSync(logPath, "utf8");
		const lines = content.trim().split("\n");
		expect(lines).toHaveLength(2);
		expect(lines[0]).toContain("DEBUG first {\"n\":1}");
		expect(lines[1]).toContain("ERROR second");
		expect(lines[1]).toContain("boom");
	});

	it("rotates debug.log to debug.log.1 when it exceeds maxBytes", async () => {
		const logPath = join(dir, "debug.log");
		writeFileSync(logPath, "x".repeat(128), "utf8");

		const logger = createDebugLogger(true, logPath, { maxBytes: 64 });
		logger.log("fresh start");
		await logger.flush?.();

		expect(existsSync(`${logPath}.1`)).toBe(true);
		expect(readFileSync(`${logPath}.1`, "utf8")).toBe("x".repeat(128));
		expect(readFileSync(logPath, "utf8")).toContain("DEBUG fresh start");
	});

	it("writes nothing when disabled", async () => {
		const logPath = join(dir, "debug.log");
		const logger = createDebugLogger(false, logPath);
		logger.log("ignored");
		await logger.flush?.();

		expect(existsSync(logPath)).toBe(false);
	});
});

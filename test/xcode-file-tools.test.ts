import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AcpClient } from "../src/acp/client.js";
import { createXcodeFileTools } from "../src/acp/xcode-file-tools.js";

const logger = { enabled: false, log() {}, error() {} };

function setup(connection: Partial<AcpClient> | undefined) {
	const dir = mkdtempSync(join(tmpdir(), "pi-xcode-fs-"));
	const [edit, write, read] = createXcodeFileTools({
		cwd: dir,
		getSessionId: () => "s1",
		getConnection: () => connection as AcpClient | undefined,
		logger,
	});
	const run = (tool: typeof edit, params: unknown) =>
		tool!.execute("call-1", params as never, undefined, undefined, {} as never);
	return { dir, edit: edit!, write: write!, read: read!, run };
}

describe("Xcode file tools", () => {
	it("edits the text Xcode has open and writes back through Xcode", async () => {
		const writes: Array<{ path: string; content: string }> = [];
		const { dir, edit, run } = setup({
			readTextFile: async () => ({ content: "let a = 1 // unsaved\n" }),
			writeTextFile: async ({ path, content }) => {
				writes.push({ path, content });
				return {};
			},
		});
		const path = join(dir, "A.swift");
		writeFileSync(path, "let a = 1\n");

		await run(edit, { path, edits: [{ oldText: "1", newText: "2" }] });

		expect(writes).toEqual([{ path, content: "let a = 2 // unsaved\n" }]);
		expect(readFileSync(path, "utf8")).toBe("let a = 1\n");
	});

	it("writes new files through Xcode", async () => {
		const writes: string[] = [];
		const { dir, write, run } = setup({
			writeTextFile: async ({ path }) => {
				writes.push(path);
				return {};
			},
		});
		await run(write, { path: "New.swift", content: "x" });
		expect(writes).toEqual([join(dir, "New.swift")]);
	});

	it("falls back to disk when Xcode refuses the write", async () => {
		const { dir, write, run } = setup({
			writeTextFile: async () => {
				throw new Error("outside workspace");
			},
		});
		await run(write, { path: "Out.swift", content: "y" });
		expect(readFileSync(join(dir, "Out.swift"), "utf8")).toBe("y");
	});

	it("reads unsaved editor text through Xcode, even before a new buffer exists on disk", async () => {
		const { read, run } = setup({
			readTextFile: async ({ path }) => {
				if (path.endsWith("BufferOnly.swift")) {
					return { content: "struct BufferOnly {}\n" };
				}
				throw new Error("not open");
			},
		});
		const result = await run(read, { path: "BufferOnly.swift" });
		expect(result.content).toEqual([
			{ type: "text", text: "struct BufferOnly {}\n" },
		]);
	});

	it("falls back to disk when Xcode refuses a read or when reading an image", async () => {
		let xcodeReads = 0;
		const { dir, read, run } = setup({
			readTextFile: async () => {
				xcodeReads += 1;
				throw new Error("outside workspace");
			},
		});
		writeFileSync(join(dir, "DiskOnly.swift"), "let disk = true\n");
		const textResult = await run(read, { path: "DiskOnly.swift" });
		expect(textResult.content).toEqual([
			{ type: "text", text: "let disk = true\n" },
		]);
		expect(xcodeReads).toBe(1);

		const pngBytes = Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
			"base64",
		);
		writeFileSync(join(dir, "icon.png"), pngBytes);
		const imgResult = await run(read, { path: "icon.png" });
		expect(imgResult.content.some((c: { type: string }) => c.type === "image")).toBe(
			true,
		);
		expect(xcodeReads).toBe(1);
	});
});

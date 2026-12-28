import { constants } from "node:fs";
import { access, mkdir, open, readFile, writeFile } from "node:fs/promises";
import {
	createEditToolDefinition,
	createReadToolDefinition,
	createWriteToolDefinition,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { DebugLogger } from "../types.js";
import type { AcpClient } from "./client.js";

const IMAGE_SNIFF_BYTES = 32;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export interface XcodeFileToolOptions {
	cwd: string;
	getSessionId(): string | undefined;
	getConnection(): AcpClient | undefined;
	logger: DebugLogger;
}

export function createXcodeFileTools(
	options: XcodeFileToolOptions,
): Array<ToolDefinition<any, any, any>> {
	const readText = (path: string) => readThroughXcode(options, path);
	const writeText = (path: string, content: string) =>
		writeThroughXcode(options, path, content);
	return [
		createEditToolDefinition(options.cwd, {
			operations: {
				readFile: async (path) => Buffer.from(await readText(path), "utf8"),
				writeFile: writeText,
				access: (path) =>
					accessThroughXcode(options, path, constants.R_OK | constants.W_OK),
			},
		}),
		createWriteToolDefinition(options.cwd, {
			operations: {
				writeFile: writeText,
				mkdir: async (dir) => {
					await mkdir(dir, { recursive: true });
				},
			},
		}),
		createReadToolDefinition(options.cwd, {
			operations: {
				readFile: async (path) => {
					const imageMime = await detectImageMimeType(path);
					if (imageMime) return readFile(path);
					return Buffer.from(await readText(path), "utf8");
				},
				access: (path) => accessThroughXcode(options, path, constants.R_OK),
				detectImageMimeType,
			},
		}),
	];
}

async function accessThroughXcode(
	options: XcodeFileToolOptions,
	path: string,
	mode: number,
): Promise<void> {
	try {
		await access(path, mode);
	} catch (diskError) {
		if ((diskError as NodeJS.ErrnoException).code !== "ENOENT") {
			throw diskError;
		}
		const sessionId = options.getSessionId();
		const connection = options.getConnection();
		if (!sessionId || !connection?.readTextFile) throw diskError;
		try {
			await connection.readTextFile({ sessionId, path, line: 1, limit: 1 });
		} catch {
			throw diskError;
		}
	}
}

async function detectImageMimeType(path: string): Promise<string | null> {
	try {
		const handle = await open(path, "r");
		try {
			const buffer = Buffer.alloc(IMAGE_SNIFF_BYTES);
			const { bytesRead } = await handle.read(
				buffer,
				0,
				IMAGE_SNIFF_BYTES,
				0,
			);
			const slice = buffer.subarray(0, bytesRead);
			if (
				slice.length >= 4 &&
				slice[0] === 0xff &&
				slice[1] === 0xd8 &&
				slice[2] === 0xff &&
				slice[3] !== 0xf7
			) {
				return "image/jpeg";
			}
			if (
				slice.length >= PNG_MAGIC.length &&
				PNG_MAGIC.every((byte, idx) => slice[idx] === byte)
			) {
				return "image/png";
			}
			const ascii = slice.toString("ascii");
			if (ascii.startsWith("GIF87a") || ascii.startsWith("GIF89a")) {
				return "image/gif";
			}
			if (
				slice.length >= 12 &&
				ascii.startsWith("RIFF") &&
				ascii.slice(8, 12) === "WEBP"
			) {
				return "image/webp";
			}
			if (slice.length >= 26 && ascii.startsWith("BM")) {
				return "image/bmp";
			}
			return null;
		} finally {
			await handle.close();
		}
	} catch {
		return null;
	}
}

async function readThroughXcode(
	options: XcodeFileToolOptions,
	path: string,
): Promise<string> {
	const sessionId = options.getSessionId();
	const connection = options.getConnection();
	if (!sessionId || !connection?.readTextFile) return readFile(path, "utf8");
	try {
		const response = await connection.readTextFile({ sessionId, path });
		return response.content;
	} catch (error) {
		options.logger.error("Xcode fs/read_text_file failed, reading disk", {
			path,
			error: String(error),
		});
		return readFile(path, "utf8");
	}
}

async function writeThroughXcode(
	options: XcodeFileToolOptions,
	path: string,
	content: string,
): Promise<void> {
	const sessionId = options.getSessionId();
	const connection = options.getConnection();
	if (!sessionId || !connection?.writeTextFile) {
		return writeFile(path, content, "utf8");
	}
	try {
		await connection.writeTextFile({ sessionId, path, content });
		options.logger.log("Wrote file through Xcode", { path });
	} catch (error) {
		options.logger.error("Xcode fs/write_text_file failed, writing disk", {
			path,
			error: String(error),
		});
		await writeFile(path, content, "utf8");
	}
}

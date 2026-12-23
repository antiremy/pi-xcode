import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createAgentSessionFromServices,
	createAgentSessionServices,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import type { AcpClient } from "../src/acp/client.js";
import {
	createEditBaselineExtension,
	type EditBaselineOptions,
} from "../src/acp/edit-baseline.js";
import { PiSessionManager } from "../src/pi-session-manager.js";
import type { PiXcodeOptions } from "../src/types.js";

const logger = { enabled: false, log() {}, error() {} };

type ReadTextFile = NonNullable<AcpClient["readTextFile"]>;

async function setup(
	readTextFile: ReadTextFile,
	overrides: Partial<EditBaselineOptions> = {},
) {
	const cwd = mkdtempSync(join(tmpdir(), "pi-xcode-baseline-"));
	const services = await createAgentSessionServices({
		cwd,
		agentDir: mkdtempSync(join(tmpdir(), "pi-xcode-agent-")),
		settingsManager: SettingsManager.inMemory(),
		resourceLoaderOptions: {
			extensionFactories: [
				createEditBaselineExtension({
					cwd,
					getSessionId: () => "s1",
					getConnection: () => ({ readTextFile }) as unknown as AcpClient,
					clientCanEditFiles: () => true,
					logger,
					...overrides,
				}),
			],
		},
	});
	const { session } = await createAgentSessionFromServices({
		services,
		sessionManager: SessionManager.inMemory(cwd),
	});
	const callTool = (toolName: string, input: Record<string, unknown>) =>
		session.extensionRunner.emitToolCall({
			type: "tool_call",
			toolCallId: "call-1",
			toolName,
			input,
		});
	return { cwd, services, session, callTool };
}

describe("edit baseline", () => {
	it("shows the card, then waits for Xcode, then changes the file", async () => {
		const order: string[] = [];
		let file = "";
		const { cwd, services, session } = await setup(async () => {
			await new Promise((resolve) => setTimeout(resolve, 30));
			order.push(`xcode saw: ${readFileSync(file, "utf8")}`);
			return { content: "" };
		});
		file = join(cwd, "A.swift");
		writeFileSync(file, "old");
		session.subscribe((event) => {
			if (event.type === "tool_execution_start") order.push("card");
			if (event.type === "tool_execution_end") {
				order.push(`done: ${readFileSync(file, "utf8")}`);
			}
		});
		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage(
				fauxToolCall("edit", {
					path: "A.swift",
					edits: [{ oldText: "old", newText: "new" }],
				}),
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("ok"),
		]);
		services.modelRuntime.registerNativeProvider(faux.provider);
		await session.setModel(faux.getModel());
		await session.prompt("edit it");
		expect(order).toEqual(["card", "xcode saw: old", "done: new"]);
	});

	it("is active in sessions made by the session manager", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "pi-xcode-baseline-"));
		const reads: unknown[] = [];
		vi.stubEnv(
			"PI_CODING_AGENT_DIR",
			mkdtempSync(join(tmpdir(), "pi-xcode-agent-")),
		);
		const manager = new PiSessionManager({} as PiXcodeOptions, logger, {
			getConnection: () =>
				({
					readTextFile: async (params: unknown) => {
						reads.push(params);
						return { content: "" };
					},
				}) as unknown as AcpClient,
			clientCanEditFiles: () => true,
			onEnterPlanMode() {},
			onExitPlanApproved() {},
			onExitPlanRejected() {},
		});
		try {
			const { session, acpSessionId } = await manager.createSession(cwd);
			await session.extensionRunner.emitToolCall({
				type: "tool_call",
				toolCallId: "call-1",
				toolName: "edit",
				input: { path: "A.swift", edits: [] },
			});
			expect(reads).toEqual([
				{
					sessionId: acpSessionId,
					path: join(cwd, "A.swift"),
					line: 1,
					limit: 1,
				},
			]);
		} finally {
			await manager.dispose();
			vi.unstubAllEnvs();
		}
	});

	it("holds an edit until Xcode answers", async () => {
		let answer = () => {};
		const reads: unknown[] = [];
		const { cwd, callTool } = await setup((params) => {
			reads.push(params);
			return new Promise((resolve) => {
				answer = () => resolve({ content: "" });
			});
		});
		let released = false;
		const call = callTool("edit", { path: "A.swift", edits: [] }).then(() => {
			released = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(released).toBe(false);
		expect(reads).toEqual([
			{ sessionId: "s1", path: join(cwd, "A.swift"), line: 1, limit: 1 },
		]);
		answer();
		await call;
		expect(released).toBe(true);
	});

	it("lets the write go ahead when Xcode refuses or never answers", async () => {
		const refused = await setup(async () => {
			throw new Error("no such file");
		});
		expect(
			await refused.callTool("write", { path: "New.swift", content: "" }),
		).toBeUndefined();

		const silent = await setup(() => new Promise(() => {}), { timeoutMs: 10 });
		expect(
			await silent.callTool("write", { path: "New.swift", content: "" }),
		).toBeUndefined();
	});

	it("does not wait for other tools or clients without file access", async () => {
		let reads = 0;
		const read: ReadTextFile = async () => {
			reads++;
			return { content: "" };
		};
		const xcode = await setup(read);
		await xcode.callTool("bash", { command: "ls" });
		await xcode.callTool("read", { path: "A.swift" });
		const other = await setup(read, { clientCanEditFiles: () => false });
		await other.callTool("edit", { path: "A.swift", edits: [] });
		expect(reads).toBe(0);
	});
});

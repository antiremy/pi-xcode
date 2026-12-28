import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as acp from "@agentclientprotocol/sdk";
import type { AcpClient } from "../src/acp/client.js";
import type { PiSessionManagerHooks } from "../src/pi-session-manager.js";

class FakePlanSession {
	isStreaming = false;
	state = { messages: [] as Array<Record<string, unknown>> };
	prompts: string[] = [];
	activeTools = [
		"read",
		"edit",
		"write",
		"bash",
		"XcodeRead",
		"XcodeGlob",
		"XcodeGrep",
		"XcodeWrite",
		"XcodeRefreshCodeIssuesInFile",
		"CustomInspectWidget",
		"CustomMutateWidget",
		"EnterPlanMode",
		"ExitPlanMode",
	];
	onPrompt: ((text: string) => Promise<void> | void) | undefined;

	getActiveToolNames() {
		return [...this.activeTools];
	}

	setActiveToolsByName(names: string[]) {
		this.activeTools = [...names];
	}

	async prompt(text: string) {
		this.prompts.push(text);
		await this.onPrompt?.(text);
	}

	async waitForIdle() {}

	subscribe() {
		return () => {};
	}
}

const fake = {
	session: new FakePlanSession(),
	hooks: undefined as PiSessionManagerHooks | undefined,
	readOnlyMcp: new Set<string>(["CustomInspectWidget"]),
	mutatingMcp: new Set<string>(["CustomMutateWidget"]),
};

vi.mock("../src/pi-session-manager.js", () => ({
	PiSessionManager: class {
		constructor(
			_options: unknown,
			_logger: unknown,
			hooks?: PiSessionManagerHooks,
		) {
			fake.hooks = hooks;
		}
		getSession() {
			return {
				acpSessionId: "s1",
				cwd: "/tmp",
				session: fake.session,
				listAvailableModels: () => [],
				mcpManager: {
					takeFailedServers: () => [],
					isReadOnlyTool: (name: string) => fake.readOnlyMcp.has(name),
					isMutatingTool: (name: string) => fake.mutatingMcp.has(name),
				},
			};
		}
		findSession() {
			return this.getSession();
		}
		async abortSession() {}
	},
}));

const { XcodeAgent, getPlanModeToolNames } = await import(
	"../src/xcode-agent.js"
);

const logger = { enabled: false, log() {}, error() {} };

function setupAgent(
	onPermission?: (
		req: acp.RequestPermissionRequest,
	) => Promise<acp.RequestPermissionResponse>,
) {
	const updates: acp.SessionNotification[] = [];
	const permissions: acp.RequestPermissionRequest[] = [];
	const agent = new XcodeAgent({}, logger);
	agent.attachConnection({
		sessionUpdate: async (notification) => {
			updates.push(notification);
		},
		requestPermission: async (req) => {
			permissions.push(req);
			if (onPermission) return onPermission(req);
			return { outcome: { outcome: "selected", optionId: "plan" } };
		},
		createElicitation: async () => ({ action: "cancel" }),
	} as AcpClient);
	return { agent, updates, permissions };
}

describe("XcodeAgent plan mode", () => {
	beforeEach(() => {
		fake.session = new FakePlanSession();
	});

	it("does not send a duplicate approval prompt after ExitPlanMode is approved", async () => {
		const { agent, permissions } = setupAgent();
		fake.session.onPrompt = async () => {
			await fake.hooks?.onExitPlanApproved("s1");
			fake.session.state.messages.push({
				role: "assistant",
				stopReason: "stop",
				content: [
					{
						type: "text",
						text: "Implemented changes:\n1. Updated Foo.swift\n2. Ran checks",
					},
				],
			});
		};

		await agent.prompt({
			sessionId: "s1",
			prompt: [{ type: "text", text: "/plan Add feature" }],
		});

		expect(permissions).toHaveLength(0);
		expect(fake.session.prompts).toHaveLength(1);
	});

	it("does not send a duplicate approval prompt after ExitPlanMode is rejected", async () => {
		const { agent, permissions } = setupAgent();
		fake.session.onPrompt = async () => {
			await fake.hooks?.onExitPlanRejected("s1");
			fake.session.state.messages.push({
				role: "assistant",
				stopReason: "stop",
				content: [
					{
						type: "text",
						text: "# Plan\n1. Draft one\n2. Draft two",
					},
				],
			});
		};

		await agent.prompt({
			sessionId: "s1",
			prompt: [{ type: "text", text: "/plan Add feature" }],
		});

		expect(permissions).toHaveLength(0);
	});

	it("still offers markdown plan approval when ExitPlanMode was not called", async () => {
		const { agent, permissions } = setupAgent(async () => ({
			outcome: { outcome: "selected", optionId: "plan" },
		}));
		fake.session.onPrompt = async () => {
			fake.session.state.messages.push({
				role: "assistant",
				stopReason: "stop",
				content: [
					{
						type: "text",
						text: "# Implementation Plan\n1. Inspect module\n2. Add test",
					},
				],
			});
		};

		await agent.prompt({
			sessionId: "s1",
			prompt: [{ type: "text", text: "/plan Add feature" }],
		});

		expect(permissions).toHaveLength(1);
	});

	it("notifies Xcode when EnterPlanMode switches the session into plan mode", async () => {
		const { updates } = setupAgent();
		await fake.hooks?.onEnterPlanMode("s1");

		expect(
			updates.filter((u) => u.update.sessionUpdate === "current_mode_update"),
		).toEqual([
			{
				sessionId: "s1",
				update: {
					sessionUpdate: "current_mode_update",
					currentModeId: "plan",
				},
			},
		]);
		expect(fake.session.getActiveToolNames()).toContain("XcodeGlob");
		expect(fake.session.getActiveToolNames()).toContain(
			"XcodeRefreshCodeIssuesInFile",
		);
		expect(fake.session.getActiveToolNames()).toContain("CustomInspectWidget");
		expect(fake.session.getActiveToolNames()).not.toContain("XcodeWrite");
		expect(fake.session.getActiveToolNames()).not.toContain(
			"CustomMutateWidget",
		);
	});

	it("keeps read-only Xcode MCP tools and blocks mutating ones in getPlanModeToolNames", () => {
		const filtered = getPlanModeToolNames(
			[
				"read",
				"edit",
				"bash",
				"XcodeRead",
				"XcodeGlob",
				"XcodeGrep",
				"XcodeLS",
				"PlatformInfoLookup",
				"XcodeWrite",
				"XcodeRM",
				"XcodeMV",
				"XcodeMakeDir",
				"RenderPreview",
				"BuildProject",
				"XcodeRefreshCodeIssuesInFile",
				"AnnotatedReadTool",
				"AnnotatedReadNameButMutating",
			],
			{
				isReadOnly: (name) => name === "AnnotatedReadTool",
				isMutating: (name) => name === "AnnotatedReadNameButMutating",
			},
		);

		expect(filtered).toEqual([
			"read",
			"XcodeRead",
			"XcodeGlob",
			"XcodeGrep",
			"XcodeLS",
			"PlatformInfoLookup",
			"XcodeRefreshCodeIssuesInFile",
			"AnnotatedReadTool",
		]);
	});
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { adaptXcodeMcpTools } from "../src/mcp/xcode-mcp-tool-adapter.js";
import {
	withPiMcpXcodeExcluded,
	XcodeMcpManager,
} from "../src/mcp/xcode-mcp-manager.js";

const fake = vi.hoisted(() => ({
	attempts: 0,
	failures: 0,
	delays: {} as Record<string, number>,
}));

vi.mock("../src/mcp/xcode-mcp-client.js", () => ({
	connectXcodeMcpServer: async (server: { name: string }) => {
		const delay = fake.delays[server.name];
		if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
		fake.attempts++;
		if (fake.attempts <= fake.failures) throw new Error("Request timed out");
		return {
			name: server.name,
			client: {},
			tools: [{ name: "BuildProject", inputSchema: { type: "object" } }],
			close: async () => {},
		};
	},
}));

beforeEach(() => {
	fake.attempts = 0;
	fake.failures = 0;
	fake.delays = {};
});

const logger = { log: () => {}, error: () => {} } as never;

describe("withPiMcpXcodeExcluded", () => {
	it("hides the pi-mcp-adapter xcode server when Xcode tools are native", () => {
		expect(withPiMcpXcodeExcluded(["bash"], true)).toEqual([
			"bash",
			"mcp__xcode",
			"mcp__xcode__*",
		]);
	});

	it("leaves the adapter xcode server alone without native Xcode tools", () => {
		expect(withPiMcpXcodeExcluded(undefined, false)).toBeUndefined();
		expect(withPiMcpXcodeExcluded(["bash"], false)).toEqual(["bash"]);
	});
});

describe("XcodeMcpManager tool names", () => {
	it("keeps the first server's tool when two servers share a name, even when the second connects faster", async () => {
		fake.delays = { "xcode-tools": 25, other: 1 };
		const manager = await XcodeMcpManager.connect(
			[
				{ name: "xcode-tools", command: "a", args: [], env: [] },
				{ name: "other", command: "b", args: [], env: [] },
			],
			"/work",
			{} as never,
			logger,
		);
		expect(manager?.getCustomTools()).toHaveLength(1);
		expect(manager?.canonicalToolName("BuildProject")).toBe(
			"mcp__xcode-tools__BuildProject",
		);
		expect(manager?.canonicalToolName("read")).toBeUndefined();
	});
});

describe("XcodeMcpManager connection failures", () => {
	const connect = () =>
		XcodeMcpManager.connect(
			[{ name: "xcode-tools", command: "a", args: [], env: [] }],
			"/work",
			{} as never,
			logger,
		);

	it("tries a failed server once more", async () => {
		fake.failures = 1;
		const manager = await connect();
		expect(fake.attempts).toBe(2);
		expect(manager?.getCustomTools()).toHaveLength(1);
		expect(manager?.takeFailedServers()).toEqual([]);
	});

	it("reports a server that fails twice, one time only", async () => {
		fake.failures = 2;
		const manager = await connect();
		expect(fake.attempts).toBe(2);
		expect(manager?.getCustomTools()).toEqual([]);
		expect(manager?.takeFailedServers()).toEqual(["xcode-tools"]);
		expect(manager?.takeFailedServers()).toEqual([]);
	});
});

describe("Xcode tool prompt snippets", () => {
	const adapt = (description?: string) =>
		adaptXcodeMcpTools(
			"xcode-tools",
			{} as never,
			[{ name: "RunTests", description, inputSchema: { type: "object" } }],
			logger,
		)[0];

	it("keeps the full description but shortens the snippet", () => {
		const description = "Runs tests. Use it often.\n\nMore text.";
		const tool = adapt(description);
		expect(tool?.description).toBe(description);
		expect(tool?.promptSnippet).toBe("Runs tests.");
	});

	it("handles wrapped lines, dots inside words, and missing text", () => {
		expect(adapt("Edits Info.plist and\nother files. Then stops.")?.promptSnippet).toBe(
			"Edits Info.plist and other files.",
		);
		expect(adapt("Runs tests\n\nMore text.")?.promptSnippet).toBe("Runs tests");
		expect(adapt()?.promptSnippet).toBe("Use RunTests through Xcode MCP.");
	});
});

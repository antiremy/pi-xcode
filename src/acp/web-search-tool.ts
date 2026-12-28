import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const WebSearchParams = Type.Object({
	query: Type.String(),
	allowed_domains: Type.Optional(Type.Array(Type.String())),
	blocked_domains: Type.Optional(Type.Array(Type.String())),
});

export interface WebSearchToolDetails {
	query: string;
	allowedDomains?: string[];
	blockedDomains?: string[];
}

export interface WebSearchToolOptions {
	name?: string;
	getDelegate?(): ToolDefinition<any, any, any> | undefined;
}

export function createWebSearchTool(
	options: WebSearchToolOptions = {},
): ToolDefinition<typeof WebSearchParams, WebSearchToolDetails> {
	return {
		name: options.name ?? "WebSearch",
		label: "Web Search",
		description:
			"Claude-compatible alias that forwards web search requests to Pi's native web_search tool.",
		promptSnippet:
			"Prefer the native web_search tool for web research. WebSearch forwards to web_search for Claude-style prompts.",
		parameters: WebSearchParams,
		executionMode: "parallel",
		async execute(toolCallId, params, signal, onUpdate, ctx) {
			const delegate = options.getDelegate?.();
			if (delegate) {
				const delegated = await delegate.execute(
					toolCallId,
					{
						query: params.query,
						...(params.allowed_domains
							? { allowed_domains: params.allowed_domains }
							: {}),
						...(params.blocked_domains
							? { blocked_domains: params.blocked_domains }
							: {}),
					},
					signal,
					onUpdate,
					ctx,
				);
				return {
					content: delegated.content,
					details: {
						query: params.query,
						allowedDomains: params.allowed_domains,
						blockedDomains: params.blocked_domains,
					},
				};
			}
			return {
				content: [
					{
						type: "text",
						text: `Use the native web_search tool to search for: ${params.query}`,
					},
				],
				details: {
					query: params.query,
					allowedDomains: params.allowed_domains,
					blockedDomains: params.blocked_domains,
				},
			};
		},
	};
}

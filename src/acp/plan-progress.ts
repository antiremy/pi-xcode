import type * as acp from "@agentclientprotocol/sdk";

export interface TodoWriteItem {
	content: string;
	status: acp.PlanEntryStatus;
	activeForm: string;
}

export function todoItemsFromToolResult(
	result: unknown,
): TodoWriteItem[] | undefined {
	const details = asRecord(asRecord(result).details);
	if (details.error) return undefined;
	if (!Array.isArray(details.tasks)) return undefined;
	return details.tasks.flatMap((task): TodoWriteItem[] => {
		const record = asRecord(task);
		if (record.status === "deleted") return [];
		const content = extractTaskContent(record);
		if (!content) return [];
		return [
			{
				content,
				status: normalizeStatus(record.status),
				activeForm: firstText(record, ["activeForm"]) ?? content,
			},
		];
	});
}

export function planEntriesFromToolInput(
	toolName: string,
	input: unknown,
): acp.PlanEntry[] | undefined {
	const items = todoItemsFromToolInput(toolName, input);
	return items ? planEntriesFromTodoItems(items, input) : undefined;
}

export function todoItemsFromToolInput(
	toolName: string,
	input: unknown,
): TodoWriteItem[] | undefined {
	if (!isPlanToolName(toolName)) return undefined;
	const todos = extractTodoArray(input);
	if (!todos) return undefined;
	return todos.flatMap((todo): TodoWriteItem[] => {
		const todoRecord = asRecord(todo);
		if (todoRecord.status === "deleted") return [];
		const content = extractContent(todoRecord);
		if (!content) return [];
		return [
			{
				content,
				status: normalizeStatus(todoRecord.status),
				activeForm: firstText(todoRecord, ["activeForm"]) ?? content,
			},
		];
	});
}

export function planEntriesFromTodoItems(
	items: TodoWriteItem[],
	rawInput?: unknown,
): acp.PlanEntry[] {
	const rawTodos = rawInput ? extractTodoArray(rawInput) : undefined;
	let activeIndex = 0;
	const priorities: acp.PlanEntryPriority[] = [];
	if (rawTodos) {
		for (const raw of rawTodos) {
			const record = asRecord(raw);
			if (record.status === "deleted" || !extractContent(record)) continue;
			priorities.push(normalizePriority(record.priority));
		}
	}
	return items.map((item) => ({
		content: item.content,
		priority: priorities[activeIndex++] ?? "medium",
		status: item.status,
	}));
}

function extractTodoArray(input: unknown): unknown[] | undefined {
	const record = asRecord(input);
	if (Array.isArray(record.todos)) return record.todos;
	if (Array.isArray(record.tasks)) return record.tasks;
	return undefined;
}

export function isPlanToolName(toolName: string): boolean {
	if (isTodoResultToolName(toolName)) return false;
	return /^(todo(_?write)?|task(create|update)?|plan(update)?)$/iu.test(
		toolName,
	);
}

export function isTodoResultToolName(toolName: string): boolean {
	return toolName.toLowerCase() === "todo";
}

function extractContent(record: Record<string, unknown>): string | undefined {
	return firstText(record, ["content", "text", "task", "title", "description"]);
}

function extractTaskContent(
	record: Record<string, unknown>,
): string | undefined {
	return firstText(record, ["subject", "description"]);
}

function firstText(
	record: Record<string, unknown>,
	keys: string[],
): string | undefined {
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return undefined;
}

function normalizePriority(value: unknown): acp.PlanEntryPriority {
	return value === "high" || value === "low" ? value : "medium";
}

function normalizeStatus(value: unknown): acp.PlanEntryStatus {
	if (value === "completed" || value === "in_progress") return value;
	if (value === "done" || value === "complete") return "completed";
	if (value === "active" || value === "running") return "in_progress";
	return "pending";
}

function asRecord(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)
		: {};
}

import type { AutocompleteItem } from "@mariozechner/pi-tui";
import type { ExtensionAPI, ExtensionCommandContext } from "@mariozechner/pi-coding-agent";
import { readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";

type Owner = "agent" | "human" | "open";
type Think = "min" | "low" | "med" | "high";

interface TodoItem {
	lineIndex: number;
	indent: number;
	checked: boolean;
	title: string;
	tags: string[];
	subject?: string;
	task?: string;
	owner?: Owner;
	think?: Think;
	active: boolean;
}

const TODO_FILE = "TODO.md";
const OWNER_TAGS = new Set(["#human", "#open"]);
const AGENT_TAG_RE = /^#agent:(min|low|med|high)$/;
const ACTIVE_TAG = "#active";
const ASSIGNMENT_VALUES = ["human", "open", "agent:min", "agent:low", "agent:med", "agent:high"] as const;

function todoPath(ctx: ExtensionCommandContext): string {
	return path.join(ctx.cwd, TODO_FILE);
}

async function loadTodo(ctx: ExtensionCommandContext): Promise<string> {
	return readFile(todoPath(ctx), "utf8");
}

async function saveTodo(ctx: ExtensionCommandContext, content: string): Promise<void> {
	await writeFile(todoPath(ctx), content, "utf8");
}

function parseTags(content: string): string[] {
	return content.match(/#\S+/g) ?? [];
}

function stripTags(content: string): string {
	return content.replace(/\s+#\S+/g, "").trim();
}

function parseTodo(content: string): { lines: string[]; items: TodoItem[] } {
	const lines = content.split(/\r?\n/);
	const items: TodoItem[] = [];
	let currentSubject: string | undefined;
	let currentTask: string | undefined;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const subjectMatch = line.match(/^###\s+(.+)$/);
		if (subjectMatch) {
			currentSubject = subjectMatch[1].trim();
			currentTask = undefined;
			continue;
		}

		const match = line.match(/^(\s*)- \[([ xX])\] (.+)$/);
		if (!match) continue;

		const indent = match[1].length;
		const checked = match[2].toLowerCase() === "x";
		const raw = match[3].trim();
		const tags = parseTags(raw);
		const title = stripTags(raw);
		const agentTag = tags.find((tag) => AGENT_TAG_RE.test(tag));
		const think = agentTag?.match(AGENT_TAG_RE)?.[1] as Think | undefined;
		const owner = think ? "agent" : tags.includes("#human") ? "human" : tags.includes("#open") ? "open" : undefined;
		const active = tags.includes(ACTIVE_TAG);

		if (indent === 0) currentTask = title;

		items.push({
			lineIndex: i,
			indent,
			checked,
			title,
			tags,
			subject: currentSubject,
			task: indent === 0 ? title : currentTask,
			owner,
			think,
			active,
		});
	}

	return { lines, items };
}

function formatItem(item: TodoItem): string {
	const scope = [item.subject, item.task, item.indent > 0 ? item.title : undefined].filter(Boolean).join(" > ");
	const assign = item.owner === "agent" ? `agent:${item.think ?? "?"}` : item.owner ?? "unassigned";
	const active = item.active ? " [active]" : "";
	return `${scope} [${assign}]${active}`;
}

function setActiveTag(tags: string[], active: boolean): string[] {
	const next = tags.filter((tag) => tag !== ACTIVE_TAG);
	if (active) next.push(ACTIVE_TAG);
	return next;
}

function setAssignmentTags(tags: string[], assignment: string): string[] {
	const next = tags.filter((tag) => !OWNER_TAGS.has(tag) && !AGENT_TAG_RE.test(tag) && tag !== "#agent");
	if (assignment === "human") next.push("#human");
	else if (assignment === "open") next.push("#open");
	else next.push(`#${assignment}`);
	return next;
}

function rebuildLine(line: string, tags: string[], checked?: boolean): string {
	const match = line.match(/^(\s*)- \[([ xX])\] (.+)$/);
	if (!match) return line;
	const indent = match[1];
	const mark = checked === undefined ? match[2] : checked ? "x" : " ";
	const title = stripTags(match[3].trim());
	const suffix = tags.length > 0 ? ` ${tags.join(" ")}` : "";
	return `${indent}- [${mark}] ${title}${suffix}`;
}

async function chooseItem(ctx: ExtensionCommandContext, items: TodoItem[], title: string): Promise<TodoItem | undefined> {
	if (items.length === 0) {
		ctx.ui.notify("No matching TODO items", "warning");
		return undefined;
	}
	const labels = items.map(formatItem);
	const selected = await ctx.ui.select(title, labels);
	if (!selected) return undefined;
	return items[labels.indexOf(selected)];
}

function getOpenItems(items: TodoItem[]): TodoItem[] {
	return items.filter((item) => !item.checked);
}

function getActiveItem(items: TodoItem[]): TodoItem | undefined {
	return items.find((item) => item.active);
}

function assignmentCompletions(prefix: string): AutocompleteItem[] | null {
	const values = ASSIGNMENT_VALUES.filter((value) => value.startsWith(prefix));
	return values.length > 0 ? values.map((value) => ({ value, label: value })) : null;
}

export default function todoManager(pi: ExtensionAPI) {
	pi.registerCommand("todo-show", {
		description: "Show open TODO items",
		handler: async (_args, ctx) => {
			const parsed = parseTodo(await loadTodo(ctx));
			const openItems = getOpenItems(parsed.items);
			if (openItems.length === 0) {
				ctx.ui.notify("No open TODO items", "info");
				return;
			}
			await ctx.ui.select("Open TODO items", openItems.map(formatItem));
		},
	});

	pi.registerCommand("todo-pick", {
		description: "Pick active TODO item",
		handler: async (_args, ctx) => {
			const content = await loadTodo(ctx);
			const parsed = parseTodo(content);
			const openItems = getOpenItems(parsed.items);
			const chosen = await chooseItem(ctx, openItems, "Pick active TODO item");
			if (!chosen) return;

			for (const item of parsed.items) {
				const tags = setActiveTag(item.tags, item.lineIndex === chosen.lineIndex);
				parsed.lines[item.lineIndex] = rebuildLine(parsed.lines[item.lineIndex], tags);
			}

			await saveTodo(ctx, parsed.lines.join("\n"));
			ctx.ui.notify(`Active TODO: ${formatItem(chosen)}`, "success");
		},
	});

	pi.registerCommand("todo-next", {
		description: "Pick first open agent/open TODO item",
		handler: async (_args, ctx) => {
			const content = await loadTodo(ctx);
			const parsed = parseTodo(content);
			const next = parsed.items.find((item) => !item.checked && (item.owner === "agent" || item.owner === "open"));
			if (!next) {
				ctx.ui.notify("No open agent/open TODO item", "warning");
				return;
			}

			for (const item of parsed.items) {
				const tags = setActiveTag(item.tags, item.lineIndex === next.lineIndex);
				parsed.lines[item.lineIndex] = rebuildLine(parsed.lines[item.lineIndex], tags);
			}

			await saveTodo(ctx, parsed.lines.join("\n"));
			ctx.ui.notify(`Active TODO: ${formatItem(next)}`, "success");
		},
	});

	pi.registerCommand("todo-assign", {
		description: "Assign active TODO item",
		getArgumentCompletions: assignmentCompletions,
		handler: async (args, ctx) => {
			const assignment = args.trim();
			const content = await loadTodo(ctx);
			const parsed = parseTodo(content);
			let item = getActiveItem(parsed.items);
			if (!item) item = await chooseItem(ctx, getOpenItems(parsed.items), "Pick item to assign");
			if (!item) return;

			let value = assignment;
			if (!ASSIGNMENT_VALUES.includes(value as (typeof ASSIGNMENT_VALUES)[number])) {
				value = (await ctx.ui.select("Assignment", [...ASSIGNMENT_VALUES])) ?? "";
			}
			if (!ASSIGNMENT_VALUES.includes(value as (typeof ASSIGNMENT_VALUES)[number])) return;

			const tags = setAssignmentTags(setActiveTag(item.tags, true), value);
			parsed.lines[item.lineIndex] = rebuildLine(parsed.lines[item.lineIndex], tags);
			for (const other of parsed.items) {
				if (other.lineIndex === item.lineIndex) continue;
				if (!other.active) continue;
				parsed.lines[other.lineIndex] = rebuildLine(parsed.lines[other.lineIndex], setActiveTag(other.tags, false));
			}

			await saveTodo(ctx, parsed.lines.join("\n"));
			ctx.ui.notify(`Assigned: ${value}`, "success");
		},
	});

	pi.registerCommand("todo-done", {
		description: "Mark active TODO item done",
		handler: async (_args, ctx) => {
			const content = await loadTodo(ctx);
			const parsed = parseTodo(content);
			let item = getActiveItem(parsed.items);
			if (!item) item = await chooseItem(ctx, getOpenItems(parsed.items), "Pick item to mark done");
			if (!item) return;

			const tags = setActiveTag(item.tags, false);
			parsed.lines[item.lineIndex] = rebuildLine(parsed.lines[item.lineIndex], tags, true);
			await saveTodo(ctx, parsed.lines.join("\n"));
			ctx.ui.notify(`Done: ${formatItem(item)}`, "success");
		},
	});
	
	pi.registerCommand("todo-clear", {
		description: "Clear active TODO marker",
		handler: async (_args, ctx) => {
			const content = await loadTodo(ctx);
			const parsed = parseTodo(content);
			let changed = false;
			for (const item of parsed.items) {
				if (!item.active) continue;
				parsed.lines[item.lineIndex] = rebuildLine(parsed.lines[item.lineIndex], setActiveTag(item.tags, false));
				changed = true;
			}
			if (!changed) {
				ctx.ui.notify("No active TODO item", "info");
				return;
			}
			await saveTodo(ctx, parsed.lines.join("\n"));
			ctx.ui.notify("Cleared active TODO", "success");
		},
	});
}

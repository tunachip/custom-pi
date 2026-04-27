import type { AutocompleteItem } from "@mariozechner/pi-tui";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { readFile, writeFile } from "node:fs/promises";
import * as path from "node:path";

type Owner = "agent" | "human" | "open";
type Think = "min" | "low" | "med" | "high";
type PiThinking = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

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

interface TodoParseResult {
	lines: string[];
	items: TodoItem[];
}

interface TurnCounterState {
	value: number;
}

const TODO_FILE = "TODO.md";
const TARGET_BRANCH = "dev-pi-agent";
const TARGET_REMOTE = "origin";
const TURN_COUNTER_TYPE = "todo-turn-counter";
const OWNER_TAGS = new Set(["#human", "#open"]);
const AGENT_TAG_RE = /^#agent:(min|low|med|high)$/;
const ACTIVE_TAG = "#active";
const ASSIGNMENT_VALUES = ["human", "open", "agent:min", "agent:low", "agent:med", "agent:high"] as const;
const THINKING_MAP: Record<Think, PiThinking> = {
	min: "minimal",
	low: "low",
	med: "medium",
	high: "high",
};

function todoPath(ctx: { cwd: string }): string {
	return path.join(ctx.cwd, TODO_FILE);
}

async function loadTodo(ctx: { cwd: string }): Promise<string> {
	return readFile(todoPath(ctx), "utf8");
}

async function saveTodo(ctx: { cwd: string }, content: string): Promise<void> {
	await writeFile(todoPath(ctx), content, "utf8");
}

function parseTags(content: string): string[] {
	return content.match(/#\S+/g) ?? [];
}

function stripTags(content: string): string {
	return content.replace(/\s+#\S+/g, "").trim();
}

function parseTodo(content: string): TodoParseResult {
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

function sanitizeCommitPart(value: string | undefined, fallback: string): string {
	if (!value) return fallback;
	const cleaned = value.replace(/[|\r\n]+/g, " /").replace(/\s+/g, " ").trim();
	return cleaned.length > 0 ? cleaned : fallback;
}

function buildCommitMessage(item: TodoItem | undefined, turnCounter: number): string {
	if (!item) return `unassigned | work | ${turnCounter}`;
	const task = sanitizeCommitPart(item.task ?? item.title, "work");
	const subtask = sanitizeCommitPart(item.indent > 0 ? item.title : "general", "general");
	return `${task} | ${subtask} | ${turnCounter}`;
}

async function readTodo(ctx: { cwd: string }): Promise<TodoParseResult | undefined> {
	try {
		return parseTodo(await loadTodo(ctx));
	} catch {
		return undefined;
	}
}

export default function todoManager(pi: ExtensionAPI) {
	let turnCounter = 0;
	let branchWarningShown = false;

	async function getCurrentBranch(ctx: ExtensionContext): Promise<string | undefined> {
		const result = await pi.exec("git", ["branch", "--show-current"], { cwd: ctx.cwd, signal: ctx.signal }).catch(() => undefined);
		if (!result || result.code !== 0) return undefined;
		const branch = result.stdout.trim();
		return branch.length > 0 ? branch : undefined;
	}

	async function ensureBranch(ctx: ExtensionContext): Promise<boolean> {
		const branch = await getCurrentBranch(ctx);
		if (branch === TARGET_BRANCH) return true;
		if (!branchWarningShown) {
			ctx.ui.notify(`Git branch must be ${TARGET_BRANCH}. Current: ${branch ?? "unknown"}`, "warning");
			branchWarningShown = true;
		}
		return false;
	}

	async function hasGitChanges(ctx: ExtensionContext): Promise<boolean> {
		const result = await pi.exec("git", ["status", "--porcelain"], { cwd: ctx.cwd, signal: ctx.signal }).catch(() => undefined);
		if (!result || result.code !== 0) return false;
		return result.stdout.trim().length > 0;
	}

	function restoreTurnCounter(ctx: ExtensionContext) {
		turnCounter = 0;
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type !== "custom" || entry.customType !== TURN_COUNTER_TYPE) continue;
			const data = entry.data as TurnCounterState | undefined;
			if (typeof data?.value === "number") turnCounter = data.value;
		}
	}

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

	pi.registerCommand("todo-active", {
		description: "Show active TODO item",
		handler: async (_args, ctx) => {
			const parsed = await readTodo(ctx);
			const active = parsed ? getActiveItem(parsed.items) : undefined;
			if (!active) {
				ctx.ui.notify("No active TODO item", "info");
				return;
			}
			ctx.ui.notify(`Active TODO: ${formatItem(active)}`, "info");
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

	pi.on("session_start", async (_event, ctx) => {
		restoreTurnCounter(ctx);
		branchWarningShown = false;
		await ensureBranch(ctx);
		const parsed = await readTodo(ctx);
		const active = parsed ? getActiveItem(parsed.items) : undefined;
		if (active) {
			ctx.ui.notify(`Active TODO: ${formatItem(active)}`, "info");
		}
	});

	pi.on("session_tree", async (_event, ctx) => {
		restoreTurnCounter(ctx);
	});

	pi.on("before_agent_start", async (event, ctx) => {
		const parsed = await readTodo(ctx);
		const active = parsed ? getActiveItem(parsed.items) : undefined;
		if (!active) return;
		if (active.owner === "agent" && active.think) {
			pi.setThinkingLevel(THINKING_MAP[active.think]);
		}
		const scope = [active.subject, active.task, active.indent > 0 ? active.title : undefined].filter(Boolean).join(" > ");
		return {
			systemPrompt:
				event.systemPrompt +
				`\n\nActive TODO item: ${scope}\nOwner: ${active.owner ?? "unassigned"}\nThinking level from TODO: ${active.think ?? "none"}\nKeep work aligned with active TODO item unless user explicitly changes scope.`,
		};
	});

	pi.on("turn_end", async (_event, ctx) => {
		try {
			if (!(await ensureBranch(ctx))) return;
			if (!(await hasGitChanges(ctx))) return;

			const parsed = await readTodo(ctx);
			const active = parsed ? getActiveItem(parsed.items) : undefined;
			const nextTurn = turnCounter + 1;
			const commitMessage = buildCommitMessage(active, nextTurn);

			const addResult = await pi.exec("git", ["add", "-A"], { cwd: ctx.cwd, signal: ctx.signal });
			if (addResult.code !== 0) {
				ctx.ui.notify("git add failed", "error");
				return;
			}

			const commitResult = await pi.exec("git", ["commit", "-m", commitMessage], { cwd: ctx.cwd, signal: ctx.signal });
			if (commitResult.code !== 0) {
				const changedAfterAdd = await hasGitChanges(ctx);
				if (changedAfterAdd) ctx.ui.notify(`git commit failed: ${commitMessage}`, "error");
				return;
			}

			turnCounter = nextTurn;
			pi.appendEntry<TurnCounterState>(TURN_COUNTER_TYPE, { value: turnCounter });

			const pushResult = await pi.exec("git", ["push", TARGET_REMOTE, TARGET_BRANCH], { cwd: ctx.cwd, signal: ctx.signal });
			if (pushResult.code !== 0) {
				ctx.ui.notify(`Committed but push failed: ${commitMessage}`, "warning");
				return;
			}

			ctx.ui.notify(`Committed + pushed: ${commitMessage}`, "success");
		} catch (error) {
			ctx.ui.notify(`Auto git failed: ${String(error)}`, "error");
		}
	});
}

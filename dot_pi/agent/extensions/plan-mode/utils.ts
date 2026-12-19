/**
 * Pure utility functions for custom Pi Plan Mode.
 * Extracted for testability (zero Pi-TUI runtime imports).
 *
 * 综合借鉴自 OpenCode（.opencode/plans + Harness 硬拦截）、Claude Code（ExitPlanMode + 独立 .md + 干净上下文）
 * 与 Pi 社区实践（同模型思考档位只升不降），并适配本机 bash-guards.ts 与 proxyon 习惯。
 */

import * as os from "node:os";
import * as path from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

export const PLAN_DIR_REL = ".pi/plans";

const THINKING_ORDER: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function thinkingRank(level: ThinkingLevel | undefined): number {
	if (!level) return -1;
	return THINKING_ORDER.indexOf(level);
}

/** Only auto-raise when current thinking level is strictly below target (default: "high"). */
export function shouldAutoRaiseThinking(
	current: ThinkingLevel | undefined,
	target: ThinkingLevel = "high",
): boolean {
	const curRank = thinkingRank(current);
	const targetRank = thinkingRank(target);
	return curRank >= 0 && targetRank >= 0 && curRank < targetRank;
}

/** Check whether rawPath resolves strictly inside `<cwd>/.pi/plans/*.md` (blocks path traversal). */
export function isPlanFilePath(rawPath: string, cwd: string): boolean {
	if (!rawPath || !rawPath.trim()) return false;
	const expanded = rawPath.startsWith("~/") || rawPath === "~" ? path.join(os.homedir(), rawPath.slice(1)) : rawPath;
	const resolved = path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(cwd, expanded);
	const planRoot = path.resolve(cwd, PLAN_DIR_REL);
	const rel = path.relative(planRoot, resolved);
	if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
	return resolved.toLowerCase().endsWith(".md");
}

// Destructive commands blocked in plan mode (applied after stripping benign redirects like 2>&1 and >/dev/null)
const DESTRUCTIVE_PATTERNS = [
	/\brm\b/i,
	/\brmdir\b/i,
	/\bmv\b/i,
	/\bcp\b/i,
	/\bmkdir\b/i,
	/\btouch\b/i,
	/\bchmod\b/i,
	/\bchown\b/i,
	/\bchgrp\b/i,
	/\bln\b/i,
	/\btee\b/i,
	/\btruncate\b/i,
	/\bdd\b/i,
	/\bshred\b/i,
	/(^|[^<])>(?!>)/,
	/>>/,
	/\bnpm\s+(install|uninstall|update|ci|link|publish)/i,
	/\byarn\s+(add|remove|install|publish)/i,
	/\bpnpm\s+(add|remove|install|publish)/i,
	/\bpip3?\s+(install|uninstall)/i,
	/\bapt(-get)?\s+(install|remove|purge|update|upgrade)/i,
	/\bbrew\s+(install|uninstall|upgrade)/i,
	/\bgit\s+(add|commit|push|pull|merge|rebase|reset|checkout|branch\s+-[dD]|stash|cherry-pick|revert|tag|init|clone)/i,
	/\bsudo\b/i,
	/\bsu\b/i,
	/\bkill\b/i,
	/\bpkill\b/i,
	/\bkillall\b/i,
	/\breboot\b/i,
	/\bshutdown\b/i,
	/\bsystemctl\s+(start|stop|restart|enable|disable)/i,
	/\bservice\s+\S+\s+(start|stop|restart)/i,
	/\b(vim?|nano|emacs|code|subl)\b/i,
	/\bcurl\b[^\n]*(?:\s-(?:X|request)\s+(?:POST|PUT|DELETE|PATCH)\b|\s-(?:d|F|T|o|O)\b|--(?:data|form|upload-file|output|remote-name)\b)/i,
];

// Safe read-only commands allowed in plan mode (checked per segment after stripping leading comments)
const SAFE_PATTERNS = [
	/^\s*cat\b/,
	/^\s*head\b/,
	/^\s*tail\b/,
	/^\s*less\b/,
	/^\s*more\b/,
	/^\s*grep\b/,
	/^\s*find\b/,
	/^\s*ls\b/,
	/^\s*pwd\b/,
	/^\s*echo\b/,
	/^\s*printf\b/,
	/^\s*wc\b/,
	/^\s*sort\b/,
	/^\s*uniq\b/,
	/^\s*diff\b/,
	/^\s*file\b/,
	/^\s*stat\b/,
	/^\s*du\b/,
	/^\s*df\b/,
	/^\s*tree\b/,
	/^\s*which\b/,
	/^\s*whereis\b/,
	/^\s*type\b/,
	/^\s*env\b/,
	/^\s*printenv\b/,
	/^\s*uname\b/,
	/^\s*whoami\b/,
	/^\s*id\b/,
	/^\s*date\b/,
	/^\s*cal\b/,
	/^\s*uptime\b/,
	/^\s*ps\b/,
	/^\s*top\b/,
	/^\s*htop\b/,
	/^\s*free\b/,
	/^\s*git\s+(status|log|diff|show|branch|remote|config\s+--get)/i,
	/^\s*git\s+ls-/i,
	/^\s*npm\s+(list|ls|view|info|search|outdated|audit)/i,
	/^\s*yarn\s+(list|info|why|audit)/i,
	/^\s*node\s+--version/i,
	/^\s*python3?\s+--version/i,
	/^\s*curl\s/i,
	/^\s*wget\s+-O\s*-/i,
	/^\s*jq\b/,
	/^\s*sed\s+-n/i,
	/^\s*awk\b/,
	/^\s*rg\b/,
	/^\s*fd\b/,
	/^\s*bat\b/,
	/^\s*eza\b/,
	/^\s*cd\b/,
	/^\s*proxyon\s*$/,
];

function stripCommentsAndEmptyLines(command: string): string {
	return command
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !line.startsWith("#"))
		.join("\n");
}

function stripBenignRedirects(command: string): string {
	return command.replace(/\b[12]?>&[12]\b/g, "").replace(/\b[12]?>\s*\/dev\/null\b/g, "");
}

function splitTopLevelSegments(command: string): string[] {
	const segments: string[] = [];
	let current = "";
	let inSingle = false;
	let inDouble = false;
	let escaped = false;

	for (let i = 0; i < command.length; i++) {
		const ch = command[i]!;
		if (escaped) {
			current += ch;
			escaped = false;
			continue;
		}
		if (ch === "\\" && !inSingle) {
			current += ch;
			escaped = true;
			continue;
		}
		if (ch === "'" && !inDouble) {
			inSingle = !inSingle;
			current += ch;
			continue;
		}
		if (ch === '"' && !inSingle) {
			inDouble = !inDouble;
			current += ch;
			continue;
		}

		if (!inSingle && !inDouble) {
			const two = command.slice(i, i + 2);
			if (two === "&&" || two === "||") {
				if (current.trim()) segments.push(current.trim());
				current = "";
				i++;
				continue;
			}
			if (ch === ";" || ch === "|" || ch === "\n") {
				if (current.trim()) segments.push(current.trim());
				current = "";
				continue;
			}
		}

		current += ch;
	}

	if (current.trim()) segments.push(current.trim());
	return segments;
}

function unwrapProxyonShell(segment: string): string | undefined {
	const m = segment.match(/^(?:\/bin\/)?zsh\s+-[a-z]*c[a-z]*\s+(['"])([\s\S]+)\1$/);
	if (!m) return undefined;
	const inner = m[2]!.trim();
	if (!/^proxyon\s*&&/.test(inner)) return undefined;
	return inner;
}

export function isSafeCommand(command: string): boolean {
	const body = stripCommentsAndEmptyLines(command);
	if (!body) return false;
	if (/\$\(|`/.test(body)) return false;

	const segments = splitTopLevelSegments(body);
	if (segments.length === 0) return false;

	for (const seg of segments) {
		const unwrapped = unwrapProxyonShell(seg);
		if (unwrapped !== undefined) {
			if (!isSafeCommand(unwrapped)) return false;
			continue;
		}

		const sanitized = stripBenignRedirects(seg);
		if (DESTRUCTIVE_PATTERNS.some((p) => p.test(sanitized))) return false;
		if (!SAFE_PATTERNS.some((p) => p.test(sanitized))) return false;
	}

	return true;
}

export interface TodoItem {
	step: number;
	text: string;
	completed: boolean;
}

export function cleanStepText(text: string): string {
	let cleaned = text
		.replace(/\*{1,2}([^*]+)\*{1,2}/g, "$1")
		.replace(/`([^`]+)`/g, "$1")
		.replace(/\s+/g, " ")
		.trim();
	if (cleaned.length > 0 && /^[a-z]/.test(cleaned)) {
		cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
	}
	return cleaned;
}

/**
 * Extract checklist steps from a `.pi/plans/*.md` file.
 * Priority 1: Markdown checkboxes (`- [ ] ...` / `- [x] ...`).
 * Priority 2: Numbered list items under a Plan/计划/步骤 header (or anywhere in the file).
 */
export function extractTodoItemsFromPlanMarkdown(markdown: string): TodoItem[] {
	const checkboxItems: TodoItem[] = [];
	for (const match of markdown.matchAll(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/gm)) {
		const completed = match[1]!.toLowerCase() === "x";
		const cleaned = cleanStepText(match[2]!);
		if (cleaned.length > 1) {
			checkboxItems.push({ step: checkboxItems.length + 1, text: cleaned, completed });
		}
	}
	if (checkboxItems.length > 0) return checkboxItems;

	return extractTodoItems(markdown);
}

/** Bilingual fallback extractor for numbered plan lists (English + Chinese headers). */
export function extractTodoItems(message: string): TodoItem[] {
	const items: TodoItem[] = [];
	const headers = [
		...message.matchAll(/(?:^|\n)\s*(?:#{1,4}\s*|\*{0,2})(?:Plan|实施计划|执行计划|计划|步骤|Steps)\s*[:：]?\*{0,2}\s*\n/gi),
	];
	const planSection =
		headers.length > 0
			? message.slice((headers[headers.length - 1]!.index ?? 0) + headers[headers.length - 1]![0].length)
			: message;

	const numberedPattern = /^\s*(\d+)(?:[.)]\s+|、\s*)(.+)$/gm;
	for (const match of planSection.matchAll(numberedPattern)) {
		const text = match[2]!
			.trim()
			.replace(/\*{1,2}$/, "")
			.trim();
		if (text.length > 2 && !text.startsWith("/") && !text.startsWith("-")) {
			const cleaned = cleanStepText(text);
			if (cleaned.length > 1) {
				items.push({ step: items.length + 1, text: cleaned, completed: false });
			}
		}
	}
	return items;
}

export function extractDoneSteps(message: string): number[] {
	const steps: number[] = [];
	// [DONE:1], [DONE: 1], [DONE 1]
	for (const match of message.matchAll(/\[DONE\s*:?\s*(\d+)\]/gi)) {
		steps.push(Number(match[1]));
	}
	// Done: 1
	for (const match of message.matchAll(/\bDone\s*:\s*(\d+)\b/gi)) {
		steps.push(Number(match[1]));
	}
	// Step 1 done / complete / finished
	for (const match of message.matchAll(/\bStep\s*(\d+)\s+(?:is\s+)?(?:done|complete|completed|finished)\b/gi)) {
		steps.push(Number(match[1]));
	}
	// Chinese: 步骤 1 已完成 / 第 1 步完成 / 完成步骤 1
	for (const match of message.matchAll(/(?:步骤|第)\s*(\d+)\s*步?\s*(?:已)?完成/g)) {
		steps.push(Number(match[1]));
	}
	for (const match of message.matchAll(/(?:已)?完成(?:步骤|第)\s*(\d+)\s*步?/g)) {
		steps.push(Number(match[1]));
	}
	return [...new Set(steps)].filter((n) => Number.isFinite(n) && n > 0);
}

export function markCompletedSteps(text: string, items: TodoItem[]): number {
	const doneSteps = extractDoneSteps(text);
	let marked = 0;
	for (const step of doneSteps) {
		const item = items.find((t) => t.step === step && !t.completed);
		if (item) {
			item.completed = true;
			marked++;
		}
	}
	return marked;
}

export function allStepsComplete(message: string): boolean {
	return (
		/(?:all|every)\s+steps?\s+(?:(?:are|is)\s+)?(?:done|complete|completed|finished)/i.test(message) ||
		/\b(?:the\s+)?plan\s+(?:is\s+)?(?:complete|completed|done)\b/i.test(message) ||
		/(?:全部|所有)(?:步骤|计划|任务|修改)(?:均|都)?已完成/.test(message) ||
		/计划(?:已)?全部完成/.test(message)
	);
}

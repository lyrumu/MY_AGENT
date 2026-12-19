/**
 * Custom Plan Mode Extension for Pi
 *
 * 综合借鉴自 OpenCode + Claude Code + Pi 官方/社区最佳实践，零新增斜杠命令：
 * - M1 严格只读：Plan Mode 下禁用 codemode；edit/write 仅对项目内 `.pi/plans/*.md` 放行，其余路径硬拦截；
 *   bash 走逐段只读白名单（兼容 bash-guards.ts 首行 # 注释、proxyon 与 2>&1）。
 * - M2 独立计划文件：计划落盘在项目内 `.pi/plans/<YYYY-MM-DD>-<slug>.md`（自动加入 .git/info/exclude 不污染 git status）。
 * - M3 显式提交工具：`submit_plan` 工具替代脆弱正则，模型写完 .md 后主动提交等待审批。
 * - M4 双轨执行：支持当前会话直接执行，或标记后直接输入 `/new` 在干净新会话开跑并自动删除旧探索会话。
 * - M5 单键干净退出：执行态或待执行态按 Alt+Tab（或 /plan）直接回到正常模式，清空状态不绕进只读。
 * - M6 同模型思考档位自动管理：进 Plan 若档位 < high 自动升至 high，退出恢复原档位；原本已 >= high 或手动改过则不动。
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
	allStepsComplete,
	extractTodoItemsFromPlanMarkdown,
	isPlanFilePath,
	isSafeCommand,
	markCompletedSteps,
	PLAN_DIR_REL,
	shouldAutoRaiseThinking,
	type TodoItem,
} from "./utils.ts";

const PLAN_MODE_REQUIRED_TOOLS = ["read", "bash", "grep", "find", "ls", "write", "edit", "questionnaire", "submit_plan"];
const PLAN_MODE_DISABLED_TOOLS = new Set<string>(["codemode"]);
const NORMAL_MODE_REQUIRED_TOOLS = ["read", "bash", "edit", "write"];
const SESSIONS_ROOT = path.join(os.homedir(), ".pi", "agent", "sessions");

interface PlanModeState {
	enabled: boolean;
	todos?: TodoItem[];
	executing?: boolean;
	planPath?: string;
	toolsBeforePlanMode?: string[];
	savedThinkingLevel?: ThinkingLevel;
}

interface PendingNewSessionPlan {
	planPath: string;
	cwd: string;
	oldSessionFile?: string;
}

const SubmitPlanParams = Type.Object({
	planPath: Type.String({
		description: `Path to the markdown plan file inside ${PLAN_DIR_REL}/ (e.g. "${PLAN_DIR_REL}/2026-12-18-feature.md").`,
	}),
	summary: Type.Optional(Type.String({ description: "Optional one-sentence summary of the plan." })),
});

function isAssistantMessage(m: AgentMessage): m is AssistantMessage {
	return m.role === "assistant" && Array.isArray(m.content);
}

function getTextContent(message: AssistantMessage): string {
	return message.content
		.map((block) => {
			if (block.type === "text") return block.text;
			if (block.type === "thinking") return (block as { thinking?: string }).thinking ?? "";
			return "";
		})
		.join("\n");
}

function resolvePath(rawPath: string, cwd: string): string {
	const expanded = rawPath.startsWith("~/") || rawPath === "~" ? path.join(os.homedir(), rawPath.slice(1)) : rawPath;
	return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(cwd, expanded);
}

/** Add `.pi/plans/` to local `.git/info/exclude` if inside a git repo (never touches tracked .gitignore). */
function ensureLocalGitExclude(cwd: string): void {
	try {
		const excludePath = path.join(cwd, ".git", "info", "exclude");
		if (!fs.existsSync(excludePath)) return;
		const content = fs.readFileSync(excludePath, "utf8");
		if (/^\.pi\/plans\/?$/m.test(content)) return;
		const suffix = content.endsWith("\n") || content.length === 0 ? "" : "\n";
		fs.appendFileSync(excludePath, `${suffix}.pi/plans/\n`, "utf8");
	} catch {
		// Ignore non-git repos or permission issues
	}
}

/** Safely remove an old exploration session file if it lives inside ~/.pi/agent/sessions/. */
function safeDeleteOldSession(oldSessionFile: string | undefined, currentSessionFile: string | undefined): boolean {
	if (!oldSessionFile || oldSessionFile === currentSessionFile) return false;
	try {
		const resolved = path.resolve(oldSessionFile);
		const rel = path.relative(SESSIONS_ROOT, resolved);
		if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
		if (!resolved.endsWith(".jsonl") || !fs.existsSync(resolved)) return false;
		fs.unlinkSync(resolved);
		return true;
	} catch {
		return false;
	}
}

export default function planModeExtension(pi: ExtensionAPI): void {
	let planModeEnabled = false;
	let executionMode = false;
	let activePlanPath: string | undefined;
	let todoItems: TodoItem[] = [];
	let toolsBeforePlanMode: string[] | undefined;
	let savedThinkingLevel: ThinkingLevel | undefined;
	let isAutoChangingThinking = false;
	let pendingNewSessionPlan: PendingNewSessionPlan | undefined;

	pi.registerFlag("plan", {
		description: "Start in plan mode (read-only exploration + structured .pi/plans/*.md)",
		type: "boolean",
		default: false,
	});

	function updateStatus(ctx: ExtensionContext): void {
		if (pendingNewSessionPlan && pendingNewSessionPlan.cwd === ctx.cwd) {
			ctx.ui.setStatus("plan-mode", ctx.ui.theme.fg("accent", "📋 输入 /new 开干净会话执行计划"));
		} else if (executionMode && todoItems.length > 0) {
			const completed = todoItems.filter((t) => t.completed).length;
			ctx.ui.setStatus("plan-mode", ctx.ui.theme.fg("accent", `📋 ${completed}/${todoItems.length}`));
		} else if (executionMode) {
			ctx.ui.setStatus("plan-mode", ctx.ui.theme.fg("accent", "📋 executing"));
		} else if (planModeEnabled) {
			ctx.ui.setStatus("plan-mode", ctx.ui.theme.fg("warning", "⏸ plan"));
		} else {
			ctx.ui.setStatus("plan-mode", undefined);
		}

		if (executionMode && todoItems.length > 0) {
			const lines = todoItems.map((item) => {
				const text = item.text.length > 60 ? `${item.text.slice(0, 57)}...` : item.text;
				if (item.completed) {
					return ctx.ui.theme.fg("success", "☑ ") + ctx.ui.theme.fg("muted", ctx.ui.theme.strikethrough(text));
				}
				return `${ctx.ui.theme.fg("muted", "☐ ")}${text}`;
			});
			ctx.ui.setWidget("plan-todos", lines);
		} else {
			ctx.ui.setWidget("plan-todos", undefined);
		}
	}

	function uniqueToolNames(toolNames: string[]): string[] {
		return [...new Set(toolNames)];
	}

	function enablePlanModeTools(): void {
		if (toolsBeforePlanMode === undefined) {
			toolsBeforePlanMode = pi.getActiveTools();
		}
		const filtered = toolsBeforePlanMode.filter((name) => !PLAN_MODE_DISABLED_TOOLS.has(name));
		pi.setActiveTools(uniqueToolNames([...filtered, ...PLAN_MODE_REQUIRED_TOOLS]));
	}

	function restoreNormalModeTools(): void {
		const base = toolsBeforePlanMode ?? uniqueToolNames([...NORMAL_MODE_REQUIRED_TOOLS, ...pi.getActiveTools()]);
		pi.setActiveTools(base.filter((name) => name !== "submit_plan"));
		toolsBeforePlanMode = undefined;
	}

	function maybeRaiseThinkingForPlan(): void {
		const current = pi.getThinkingLevel();
		if (shouldAutoRaiseThinking(current, "high")) {
			savedThinkingLevel = current;
			isAutoChangingThinking = true;
			try {
				pi.setThinkingLevel("high");
			} finally {
				isAutoChangingThinking = false;
			}
		} else {
			savedThinkingLevel = undefined;
		}
	}

	function maybeRestoreThinking(): void {
		if (savedThinkingLevel === undefined) return;
		const toRestore = savedThinkingLevel;
		savedThinkingLevel = undefined;
		isAutoChangingThinking = true;
		try {
			pi.setThinkingLevel(toRestore);
		} finally {
			isAutoChangingThinking = false;
		}
	}

	function persistState(): void {
		pi.appendEntry("plan-mode", {
			enabled: planModeEnabled,
			todos: todoItems,
			executing: executionMode,
			planPath: activePlanPath,
			toolsBeforePlanMode,
			savedThinkingLevel,
		} satisfies PlanModeState);
	}

	function syncTodosFromDisk(cwd: string): void {
		if (!activePlanPath) return;
		try {
			const abs = resolvePath(activePlanPath, cwd);
			if (!fs.existsSync(abs)) return;
			const diskTodos = extractTodoItemsFromPlanMarkdown(fs.readFileSync(abs, "utf8"));
			if (diskTodos.length === 0) return;
			if (todoItems.length === 0) {
				todoItems = diskTodos;
				return;
			}
			for (let i = 0; i < Math.min(todoItems.length, diskTodos.length); i++) {
				if (diskTodos[i]!.completed) todoItems[i]!.completed = true;
			}
		} catch {
			// Ignore disk read errors
		}
	}

	function buildExecutionPrompt(planPath: string, planContent: string, items: TodoItem[]): string {
		const remaining = items.filter((t) => !t.completed);
		const stepSection =
			remaining.length > 0
				? `待执行步骤：\n${remaining.map((t) => `${t.step}. ${t.text}`).join("\n")}\n\n每完成一步可在计划文件 ${planPath} 中勾选 \`- [x]\` 或在回复中标注 \`[DONE:n]\`。`
				: `请按计划文件 ${planPath} 依次执行并在完成后汇报结果。`;

		return `请严格按照已确认的计划文件执行（\`${planPath}\`）：\n\n${planContent.trim()}\n\n---\n${stepSection}`;
	}

	function togglePlanMode(ctx: ExtensionContext): void {
		// M5: If currently executing or waiting for /new, exit cleanly back to normal mode (do NOT trap in read-only)
		if (executionMode || pendingNewSessionPlan) {
			executionMode = false;
			planModeEnabled = false;
			activePlanPath = undefined;
			todoItems = [];
			pendingNewSessionPlan = undefined;
			restoreNormalModeTools();
			maybeRestoreThinking();
			updateStatus(ctx);
			persistState();
			ctx.ui.notify("已退出计划执行，恢复正常模式。");
			return;
		}

		planModeEnabled = !planModeEnabled;
		todoItems = [];
		activePlanPath = undefined;

		if (planModeEnabled) {
			ensureLocalGitExclude(ctx.cwd);
			enablePlanModeTools();
			maybeRaiseThinkingForPlan();
			const thinkNote = savedThinkingLevel ? `（思考档位已自动升至 high，退出后恢复为 ${savedThinkingLevel}）` : "";
			ctx.ui.notify(`Plan mode 已开启：仅允许写入 ${PLAN_DIR_REL}/*.md，已禁用 codemode。${thinkNote}`);
		} else {
			restoreNormalModeTools();
			maybeRestoreThinking();
			ctx.ui.notify("Plan mode 已关闭，恢复完整写入权限。");
		}
		updateStatus(ctx);
		persistState();
	}

	// Keep only the original 2 commands + Alt+Tab shortcut (zero new slash commands)
	pi.registerCommand("plan", {
		description: "Toggle plan mode (or cleanly exit active plan execution)",
		handler: async (_args, ctx) => togglePlanMode(ctx),
	});

	pi.registerCommand("todos", {
		description: "Show current plan todo list",
		handler: async (_args, ctx) => {
			if (todoItems.length === 0) {
				ctx.ui.notify("当前无待办步骤。按 Alt+Tab 或 /plan 进入 Plan mode。", "info");
				return;
			}
			const header = activePlanPath ? `Plan Progress (${activePlanPath}):` : "Plan Progress:";
			const list = todoItems.map((item, i) => `${i + 1}. ${item.completed ? "✓" : "○"} ${item.text}`).join("\n");
			ctx.ui.notify(`${header}\n${list}`, "info");
		},
	});

	pi.registerShortcut(Key.alt("tab"), {
		description: "Toggle plan mode / exit plan execution",
		handler: async (ctx) => togglePlanMode(ctx),
	});

	// M3: Explicit submit_plan tool (replaces brittle regex extraction)
	pi.registerTool({
		name: "submit_plan",
		label: "Submit Plan",
		description: `Submit a completed markdown plan file inside ${PLAN_DIR_REL}/ for user approval before executing.`,
		parameters: SubmitPlanParams,

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			if (!planModeEnabled) {
				return {
					content: [{ type: "text", text: "Error: submit_plan can only be called while Plan Mode is active." }],
					isError: true,
				};
			}

			const rawPath = params.planPath.trim();
			if (!isPlanFilePath(rawPath, ctx.cwd)) {
				return {
					content: [
						{
							type: "text",
							text: `Error: planPath must be a .md file strictly inside ${PLAN_DIR_REL}/ (got "${rawPath}").`,
						},
					],
					isError: true,
				};
			}

			const absPath = resolvePath(rawPath, ctx.cwd);
			if (!fs.existsSync(absPath)) {
				return {
					content: [{ type: "text", text: `Error: Plan file does not exist yet: ${rawPath}. Write it first.` }],
					isError: true,
				};
			}

			const planContent = fs.readFileSync(absPath, "utf8").trim();
			if (!planContent) {
				return {
					content: [{ type: "text", text: `Error: Plan file is empty: ${rawPath}.` }],
					isError: true,
				};
			}

			const extracted = extractTodoItemsFromPlanMarkdown(planContent);
			activePlanPath = rawPath;
			todoItems = extracted;
			persistState();

			if (!ctx.hasUI) {
				return {
					content: [
						{
							type: "text",
							text: `Plan saved to ${rawPath} (${extracted.length} steps). Non-interactive mode: staying in Plan Mode.`,
						},
					],
				};
			}

			const summaryLine = params.summary ? `\n摘要：${params.summary}` : "";
			const promptTitle = `计划已写入 ${rawPath}（${extracted.length} 步）${summaryLine}\n请选择下一步：`;
			const choice = await ctx.ui.select(promptTitle, [
				"在当前会话执行计划",
				"在 /new 新会话干净执行（自动删除本探索会话）",
				"继续修改计划（对话提意见）",
				"留在 Plan Mode（暂不执行）",
			]);

			if (choice === "在当前会话执行计划") {
				planModeEnabled = false;
				executionMode = true;
				pendingNewSessionPlan = undefined;
				restoreNormalModeTools();
				maybeRestoreThinking();
				updateStatus(ctx);
				persistState();

				const execInstruction = buildExecutionPrompt(rawPath, planContent, todoItems);
				return {
					content: [
						{
							type: "text",
							text: `用户已批准计划并退出 Plan Mode（完整写权限已恢复）。请立即开始执行：\n\n${execInstruction}`,
						},
					],
				};
			}

			if (choice === "在 /new 新会话干净执行（自动删除本探索会话）") {
				const oldSessionFile = ctx.sessionManager.getSessionFile?.();
				planModeEnabled = false;
				executionMode = false;
				pendingNewSessionPlan = {
					planPath: rawPath,
					cwd: ctx.cwd,
					oldSessionFile,
				};
				restoreNormalModeTools();
				maybeRestoreThinking();
				updateStatus(ctx);
				persistState();

				ctx.ui.notify(`计划已锁定：${rawPath}。现在输入 /new 即可在干净新会话自动开跑，并自动删除本探索会话。`, "info");
				return {
					content: [
						{
							type: "text",
							text: `用户选择在干净新会话执行计划（${rawPath}）。请立即停止本轮回复，等待用户输入 /new（新会话启动后会自动加载该计划并删除本探索会话）。`,
						},
					],
				};
			}

			if (choice === "继续修改计划（对话提意见）") {
				return {
					content: [
						{
							type: "text",
							text: "用户希望继续修改计划。请停止操作，等待用户在下一条消息中给出修改意见，然后再编辑该计划文件并重新调用 submit_plan。",
						},
					],
				};
			}

			return {
				content: [{ type: "text", text: "用户选择留在 Plan Mode，暂不执行。" }],
			};
		},
	});

	// M6: Respect manual thinking level changes during Plan Mode
	pi.on("thinking_level_select", async () => {
		if (!isAutoChangingThinking && planModeEnabled) {
			savedThinkingLevel = undefined;
		}
	});

	// M1: Harness-level read-only enforcement in Plan Mode
	pi.on("tool_call", async (event, ctx) => {
		if (!planModeEnabled) return undefined;

		if (event.toolName === "codemode") {
			return {
				block: true,
				reason: "Plan mode 只读保护：已禁用 codemode，请改用 read/grep/find/ls/bash（只读命令）。",
			};
		}

		if (event.toolName === "write" || event.toolName === "edit") {
			const input = event.input as Record<string, unknown> | undefined;
			const rawPath = String(input?.path ?? input?.file_path ?? "");
			if (!isPlanFilePath(rawPath, ctx.cwd)) {
				return {
					block: true,
					reason: `Plan mode 只读保护：仅允许写入/修改 ${PLAN_DIR_REL}/*.md 计划文件，禁止修改 "${rawPath}"。`,
				};
			}
			ensureLocalGitExclude(ctx.cwd);
			return undefined;
		}

		if (event.toolName === "bash") {
			const input = event.input as Record<string, unknown> | undefined;
			const command = String(input?.command ?? "");
			if (!isSafeCommand(command)) {
				return {
					block: true,
					reason: `Plan mode: command blocked (not allowlisted). Use /plan or Alt+Tab to exit plan mode first.\nCommand: ${command}`,
				};
			}
		}

		return undefined;
	});

	// Filter out stale plan mode context when not in plan mode
	pi.on("context", async (event) => {
		if (planModeEnabled) return;

		return {
			messages: event.messages.filter((m) => {
				const msg = m as AgentMessage & { customType?: string };
				if (msg.customType === "plan-mode-context") return false;
				return true;
			}),
		};
	});

	// Inject plan/execution guidance before user prompts
	pi.on("before_agent_start", async (event) => {
		if (event.messageType !== "user") return;

		if (planModeEnabled) {
			const today = new Date().toISOString().slice(0, 10);
			return {
				message: {
					customType: "plan-mode-context",
					content: `[PLAN MODE ACTIVE]
You are in Plan Mode — a strict read-only exploration and design phase.

Rules:
- Source code edits and codemode are blocked; bash is restricted to read-only commands.
- The ONLY files you may create or edit are markdown plan files under \`${PLAN_DIR_REL}/\` (e.g. \`${PLAN_DIR_REL}/${today}-<short-slug>.md\`).
- Clarify ambiguous requirements first using \`questionnaire\`. Use available search tools (\`web_search\` / \`fetch_content\`) if web research is needed.
- When ready, write a self-contained plan file under \`${PLAN_DIR_REL}/\` containing:
  1. 目标与边界（Goal & Non-goals）
  2. 涉及文件与关键取舍（Files & Decisions）
  3. 实施步骤（使用 Markdown 复选框 \`- [ ] ...\`）
  4. 验证方式（Verification）
- After writing or updating the plan file, call \`submit_plan\` so the user can approve, switch to clean execution via /new, or request revisions.`,
					display: false,
				},
			};
		}

		if (executionMode && todoItems.length > 0) {
			const remaining = todoItems.filter((t) => !t.completed);
			const todoList = remaining.map((t) => `${t.step}. ${t.text}`).join("\n");
			const fileNote = activePlanPath ? `（计划文件：${activePlanPath}）` : "";
			return {
				message: {
					customType: "plan-execution-context",
					content: `[EXECUTING PLAN - Full tool access enabled]${fileNote}

Remaining steps:
${todoList}

Execute each step in order. Mark completed steps via \`- [x]\` in the plan file or include \`[DONE:n]\` in your response.`,
					display: false,
				},
			};
		}
	});

	// Track progress after each turn
	pi.on("turn_end", async (event, ctx) => {
		if (!executionMode) return;
		if (!isAssistantMessage(event.message)) return;

		syncTodosFromDisk(ctx.cwd);
		markCompletedSteps(getTextContent(event.message), todoItems);
		updateStatus(ctx);
		persistState();
	});

	// Handle plan completion on agent_end
	pi.on("agent_end", async (event, ctx) => {
		if (!executionMode) return;

		syncTodosFromDisk(ctx.cwd);
		const lastAssistant = [...event.messages].reverse().find(isAssistantMessage);
		if (lastAssistant && todoItems.length > 0 && allStepsComplete(getTextContent(lastAssistant))) {
			for (const t of todoItems) t.completed = true;
		}

		if (todoItems.length > 0 && todoItems.every((t) => t.completed)) {
			const completedList = todoItems.map((t) => `~~${t.text}~~`).join("\n");
			const header = activePlanPath ? `**Plan Complete!** ✓（${activePlanPath}）` : "**Plan Complete!** ✓";
			pi.sendMessage(
				{ customType: "plan-complete", content: `${header}\n\n${completedList}`, display: true },
				{ deliverAs: "nextTurn" },
			);
			executionMode = false;
			activePlanPath = undefined;
			todoItems = [];
			updateStatus(ctx);
			persistState();
		}
	});

	// Restore state on session start/resume, and handle /new clean handoff + deleting old exploration session
	pi.on("session_start", async (event, ctx) => {
		const hadToolsBefore = toolsBeforePlanMode;

		// M4: Seamless /new handoff when user chose clean execution
		if (event.reason === "new" && pendingNewSessionPlan && pendingNewSessionPlan.cwd === ctx.cwd) {
			const handoff = pendingNewSessionPlan;
			pendingNewSessionPlan = undefined;
			planModeEnabled = false;
			toolsBeforePlanMode = undefined;
			savedThinkingLevel = undefined;

			const absPath = resolvePath(handoff.planPath, ctx.cwd);
			let planContent = "";
			try {
				planContent = fs.readFileSync(absPath, "utf8");
			} catch {
				ctx.ui.notify(`无法读取计划文件：${handoff.planPath}`, "warning");
				updateStatus(ctx);
				return;
			}

			const deleted = safeDeleteOldSession(
				handoff.oldSessionFile ?? event.previousSessionFile,
				ctx.sessionManager.getSessionFile?.(),
			);

			activePlanPath = handoff.planPath;
			todoItems = extractTodoItemsFromPlanMarkdown(planContent);
			executionMode = true;
			restoreNormalModeTools();
			updateStatus(ctx);
			persistState();

			if (ctx.hasUI) {
				ctx.ui.notify(
					`已在干净新会话加载计划 ${handoff.planPath}${deleted ? "（已自动删除旧探索会话）" : ""}`,
					"info",
				);
			}

			const execPrompt = buildExecutionPrompt(handoff.planPath, planContent, todoItems);
			pi.sendMessage(
				{ customType: "plan-mode-execute", content: execPrompt, display: true },
				{ triggerTurn: true },
			);
			return;
		}

		// Normal reset to prevent state leaking across /new
		planModeEnabled = pi.getFlag("plan") === true;
		executionMode = false;
		activePlanPath = undefined;
		todoItems = [];
		toolsBeforePlanMode = undefined;
		savedThinkingLevel = undefined;

		const entries = ctx.sessionManager.getEntries();
		const planModeEntry = entries
			.filter((e: { type: string; customType?: string }) => e.type === "custom" && e.customType === "plan-mode")
			.pop() as { data?: PlanModeState } | undefined;

		if (planModeEntry?.data) {
			planModeEnabled = planModeEntry.data.enabled ?? planModeEnabled;
			todoItems = planModeEntry.data.todos ?? [];
			executionMode = planModeEntry.data.executing ?? false;
			activePlanPath = planModeEntry.data.planPath;
			toolsBeforePlanMode = planModeEntry.data.toolsBeforePlanMode;
			savedThinkingLevel = planModeEntry.data.savedThinkingLevel;
		}

		if (executionMode) {
			syncTodosFromDisk(ctx.cwd);
		}

		if (planModeEnabled) {
			enablePlanModeTools();
		} else if (hadToolsBefore !== undefined) {
			pi.setActiveTools(hadToolsBefore.filter((name) => name !== "submit_plan"));
		}
		updateStatus(ctx);
	});
}

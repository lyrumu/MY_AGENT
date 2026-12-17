/**
 * 规则溯源：由 ~/.pi/agent/APPEND_SYSTEM.md 以下原规则转化而来
 *   - 「terminal 命令都要注释表明这是在做什么」→ 长/复杂/敏感命令强制首行 # 注释，短命令放行
 *   - 「涉及国外网络访问的终端命令，使用 /bin/zsh -ic 'proxyon && <实际命令>'」→ 仅在失败后追加提示，不误伤直连诊断
 *   - 「本地用于诊断、测试等的服务进程在使用过后要及时关闭」→ 追踪后台/开发服务启动并在 agent_end 提醒
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const SHORT_CMD_LIMIT = 80;
const COMPLEX_SYNTAX_RE = /(&&|\|\||;|\||>>?|\$\(|`)/;
const SENSITIVE_CMD_RE =
	/(\brm\s+(-rf?|--recursive)|\bsudo\b|\b(chmod|chown)\b.*777|\b(pip3?\s+install|npm\s+(i|install|ci)|pnpm\s+(i|install|add)|yarn\s+(add|install)|bun\s+(add|install)|brew\s+(install|upgrade|uninstall)|launchctl\s+(load|unload|bootstrap|bootout))\b)/i;

const FOREIGN_NET_RE =
	/(github\.com|githubusercontent\.com|npmjs\.org|registry\.npmjs|pypi\.org|huggingface\.co|openai\.com|anthropic\.com|claude\.|google\.com|googleapis\.com|x\.com|twitter\.com|reddit\.com|dev\.to|brew\.sh|(?:^|[;&|]\s*)gh\s+)/im;
const LOCAL_ADDR_RE = /(127\.0\.0\.1|localhost|0\.0\.0\.0|::1)/i;
const NET_ERROR_RE =
	/(timed out|timeout|could not resolve|connection refused|failed to connect|tls|ssl|reset by peer|unexpected eof|curl:\s*\(\d+\)|http_code.*000|\b443\b)/i;

const SERVER_START_RE =
	/(?:^|[;&|]\s*)(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?dev\b|vite\b|next\s+dev\b|python3?\s+-m\s+http\.server\b|uvicorn\b|flask\s+run\b|nohup\s+)/im;
const BG_AMP_RE = /(?<![&>])&(?!&)\s*$/m;
const SERVER_STOP_RE = /(?:^|[;&|]\s*)(?:kill|pkill|killall)\s+(?:-\S+\s+)*[\w$%-]/im;

function needsComment(command: string): boolean {
	const trimmed = command.trim();
	if (!trimmed) return false;
	const nonEmptyLines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
	if (nonEmptyLines.length > 1) return true;
	if (trimmed.length > SHORT_CMD_LIMIT) return true;
	if (COMPLEX_SYNTAX_RE.test(trimmed)) return true;
	if (SENSITIVE_CMD_RE.test(trimmed)) return true;
	return false;
}

function hasLeadingComment(command: string): boolean {
	const firstLine = command
		.split(/\r?\n/)
		.map((l) => l.trim())
		.find((l) => l.length > 0);
	return Boolean(firstLine && /^#\s*\S/.test(firstLine));
}

function isServerStart(command: string): boolean {
	return SERVER_START_RE.test(command) || BG_AMP_RE.test(command);
}

export default function (pi: ExtensionAPI) {
	const startedServices = new Set<string>();

	pi.on("session_start", async () => {
		startedServices.clear();
	});

	pi.on("tool_call", async (event) => {
		if (event.toolName !== "bash") return undefined;

		const input = event.input as Record<string, unknown> | undefined;
		const command = String(input?.command ?? "");
		if (needsComment(command) && !hasLeadingComment(command)) {
			return {
				block: true,
				reason: "复杂、长命令或敏感操作必须在首行添加 `# 简短说明` 注释（便于权限审查），请补充首行注释后重试。",
			};
		}
		return undefined;
	});

	pi.on("tool_result", async (event) => {
		if (event.toolName !== "bash") return undefined;

		const input = event.input as Record<string, unknown> | undefined;
		const command = String(input?.command ?? "");

		if (!event.isError && isServerStart(command)) {
			const summary = command.split(/\r?\n/).find((l) => l.trim().length > 0) ?? command.slice(0, 60);
			startedServices.add(summary.slice(0, 80));
		}
		if (SERVER_STOP_RE.test(command)) {
			startedServices.clear();
		}

		if (FOREIGN_NET_RE.test(command) && !LOCAL_ADDR_RE.test(command) && !/\bproxyon\b/.test(command)) {
			const textOutput = (event.content ?? [])
				.filter((c): c is { type: "text"; text: string } => c?.type === "text")
				.map((c) => c.text)
				.join("\n");

			if (event.isError || NET_ERROR_RE.test(textOutput)) {
				const hint =
					"\n[Proxy Hint] 该外网命令未启用 proxyon 且连接异常；若需走本机代理（而非故意测直连），请改用 `/bin/zsh -ic 'proxyon && <原命令>'` 重试（proxyon 定义在 ~/.zshrc，需交互式 zsh 同次调用加载）。";
				return {
					content: [...(event.content ?? []), { type: "text", text: hint }],
				};
			}
		}

		return undefined;
	});

	pi.on("agent_end", async (_event, ctx) => {
		if (startedServices.size > 0 && ctx.hasUI) {
			const list = Array.from(startedServices)
				.map((s) => `- ${s}`)
				.join("\n");
			ctx.ui.notify(`提醒：本轮曾启动后台/测试服务：\n${list}\n请确认进程与端口已关闭`, "warning");
		}
		startedServices.clear();
	});
}

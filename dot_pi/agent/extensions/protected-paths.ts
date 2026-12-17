/**
 * Protected Paths Extension
 *
 * 规则溯源：由 ~/.pi/agent/APPEND_SYSTEM.md 本机安全纪律转化而来
 *   - 硬拦截 write/edit 写入 .env、.git/、node_modules/、~/.pi/agent/auth.json、~/.ssh/
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	const protectedPaths = [".env", ".git/", "node_modules/", ".pi/agent/auth.json", "/.ssh/"];

	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "write" && event.toolName !== "edit") {
			return undefined;
		}

		const input = event.input as Record<string, unknown> | undefined;
		const path = String(input?.path ?? "");
		const isProtected = protectedPaths.some((p) => path.includes(p));

		if (isProtected) {
			if (ctx.hasUI) {
				ctx.ui.notify(`Blocked write to protected path: ${path}`, "warning");
			}
			return { block: true, reason: `Path "${path}" is protected` };
		}

		return undefined;
	});
}

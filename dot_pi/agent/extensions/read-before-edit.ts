/**
 * 规则溯源：由 ~/.pi/agent/AGENTS.md 原规则转化而来
 *   - 「先读懂代码再修改具体文件」
 *
 * 强制机制（Claude Code 同款）：
 *   1. 对磁盘已存在的文件调用 edit/write 前，必须在本会话内先成功 read 过；纯新建文件直接放行。
 *   2. 使用 bigint mtimeNs + size 校验防盲覆写：文件若在读取后被外部或 bash 改动，拦截并要求重读。
 *   3. session_start 时从当前分支回放历史 read/write/edit 路径（注：相对路径按当前 ctx.cwd 解析；
 *      部分/截断 read 视为已读）。
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

interface FileSnapshot {
	mtimeNs: bigint;
	size: bigint;
}

function resolveFileState(
	rawPath: string,
	cwd: string,
): { resolved: string; exists: boolean; snapshot?: FileSnapshot } {
	const expanded = rawPath.startsWith("~/") || rawPath === "~" ? path.join(os.homedir(), rawPath.slice(1)) : rawPath;
	const abs = path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(cwd, expanded);

	try {
		const real = fs.realpathSync(abs);
		const stat = fs.statSync(real, { bigint: true });
		return { resolved: real, exists: true, snapshot: { mtimeNs: stat.mtimeNs, size: stat.size } };
	} catch {
		return { resolved: abs, exists: false };
	}
}

function extractRawPath(input: unknown): string | undefined {
	if (!input || typeof input !== "object") return undefined;
	const rec = input as Record<string, unknown>;
	const val = rec.path ?? rec.file_path;
	return typeof val === "string" && val.trim() ? val : undefined;
}

export default function (pi: ExtensionAPI) {
	const readSnapshots = new Map<string, FileSnapshot>();

	function recordPath(input: unknown, cwd: string) {
		const rawPath = extractRawPath(input);
		if (!rawPath) return;
		const info = resolveFileState(rawPath, cwd);
		if (info.exists && info.snapshot) {
			readSnapshots.set(info.resolved, info.snapshot);
		}
	}

	function hydrateFromSession(ctx: ExtensionContext) {
		readSnapshots.clear();
		const sm = ctx.sessionManager as { getBranch?: () => unknown[] } | undefined;
		if (!sm || typeof sm.getBranch !== "function") return;

		let branch: unknown[] = [];
		try {
			branch = sm.getBranch() ?? [];
		} catch {
			return;
		}

		for (const entry of branch) {
			const e = entry as {
				type?: string;
				message?: {
					role?: string;
					content?: Array<{ type?: string; name?: string; arguments?: unknown }>;
				};
			};
			if (e?.type !== "message" || e.message?.role !== "assistant" || !Array.isArray(e.message.content)) continue;
			for (const part of e.message.content) {
				if (part?.type !== "toolCall") continue;
				if (part.name === "read" || part.name === "write" || part.name === "edit") {
					recordPath(part.arguments, ctx.cwd);
				}
			}
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		hydrateFromSession(ctx);
	});

	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "edit" && event.toolName !== "write") return undefined;

		const rawPath = extractRawPath(event.input);
		if (!rawPath) return undefined;

		const info = resolveFileState(rawPath, ctx.cwd);
		if (!info.exists || !info.snapshot) return undefined;

		const last = readSnapshots.get(info.resolved);
		if (!last) {
			return {
				block: true,
				reason: `File "${rawPath}" has not been read yet in this session. Call \`read\` on it first before using \`${event.toolName}\`.`,
			};
		}

		if (info.snapshot.mtimeNs !== last.mtimeNs || info.snapshot.size !== last.size) {
			return {
				block: true,
				reason: `File "${rawPath}" was modified on disk since it was last read. Re-read it before using \`${event.toolName}\`.`,
			};
		}

		return undefined;
	});

	pi.on("tool_result", async (event, ctx) => {
		if (event.isError) return undefined;
		if (event.toolName === "read" || event.toolName === "write" || event.toolName === "edit") {
			recordPath(event.input, ctx.cwd);
		}
		return undefined;
	});
}

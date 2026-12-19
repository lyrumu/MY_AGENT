/**
 * Upstream Watch Extension
 *
 * 用途：在 Pi 启动时纯本地检查官方示例扩展（plan-mode、permission-gate、protected-paths、
 * questionnaire）的上游原版是否随 Pi 升级发生变化；无变化时完全静默，有变化时仅列出更新文件名。
 * 合并修改后由 Agent 或手动更新同目录 `.upstream-lock.json` 即可。
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

interface UpstreamLock {
	piVersion: string;
	updatedAt: string;
	files: Record<string, string>;
}

const AGENT_DIR = path.join(os.homedir(), ".pi", "agent");
const RELEASES_DIR = path.join(AGENT_DIR, "install", "releases");
const LOCK_PATH = path.join(AGENT_DIR, "extensions", ".upstream-lock.json");

function compareSemver(a: string, b: string): number {
	const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
	const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
	const len = Math.max(pa.length, pb.length);
	for (let i = 0; i < len; i++) {
		const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

function getLatestUpstreamInfo(): { version: string; dir: string } | undefined {
	try {
		const entries = fs
			.readdirSync(RELEASES_DIR, { withFileTypes: true })
			.filter((d) => d.isDirectory() && /^\d+\.\d+\.\d+/.test(d.name))
			.map((d) => d.name)
			.sort(compareSemver);

		for (let i = entries.length - 1; i >= 0; i--) {
			const version = entries[i]!;
			const dir = path.join(
				RELEASES_DIR,
				version,
				"node_modules",
				"@earendil-works",
				"pi-coding-agent",
				"examples",
				"extensions",
			);
			if (fs.existsSync(dir)) return { version, dir };
		}
	} catch {
		return undefined;
	}
	return undefined;
}

function sha256File(filePath: string): string | undefined {
	try {
		return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
	} catch {
		return undefined;
	}
}

export function checkUpstreamChanges(): {
	ok: boolean;
	lockVersion?: string;
	latestVersion?: string;
	changed: string[];
	missing: string[];
} {
	let lock: UpstreamLock | undefined;
	try {
		lock = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8")) as UpstreamLock;
	} catch {
		return { ok: false, changed: [], missing: [] };
	}
	if (!lock?.files || typeof lock.files !== "object") {
		return { ok: false, changed: [], missing: [] };
	}

	const latest = getLatestUpstreamInfo();
	if (!latest) return { ok: false, changed: [], missing: [] };

	const changed: string[] = [];
	const missing: string[] = [];

	for (const [rel, expectedHash] of Object.entries(lock.files)) {
		const currentHash = sha256File(path.join(latest.dir, rel));
		if (!currentHash) {
			missing.push(rel);
		} else if (currentHash !== expectedHash) {
			changed.push(rel);
		}
	}

	return {
		ok: true,
		lockVersion: lock.piVersion,
		latestVersion: latest.version,
		changed,
		missing,
	};
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (event, ctx) => {
		if (event.reason !== "startup" || !ctx.hasUI) return;

		const res = checkUpstreamChanges();
		if (!res.ok || (res.changed.length === 0 && res.missing.length === 0)) return;

		const items = [
			...res.changed,
			...res.missing.map((f) => `${f}（上游已移除/改名）`),
		];
		ctx.ui.notify(
			`Pi 上游示例有更新（${res.lockVersion} → ${res.latestVersion}）：${items.join("、")}`,
			"info",
		);
	});
}

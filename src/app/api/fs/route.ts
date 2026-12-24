import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextResponse } from "next/server";
import { BoundaryError } from "@/lib/path-security";
import { apiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

/**
 * 只读的目录枚举，供应用内的工作区选择器用（手机等远程设备）。
 *
 * 只列目录、不读内容：选择器的产出是一个路径，随后仍由 resolveWorkspacePath 校验
 * （必须绝对路径、必须存在、必须是目录）才写进工作区注册表。
 */

/** 单个目录最多返回多少条，避免在手机上拉一个几万项的目录 */
const MAX_ENTRIES = 2000;
async function bounded<T>(operation: Promise<T>, fallback: T, timeoutMs = 2000): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try { return await Promise.race([operation, new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), timeoutMs); })]); }
	finally { clearTimeout(timer); }
}

async function boundedDirectoryRead<T>(operation: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([operation, new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => reject(new BoundaryError("目录读取超时，请检查磁盘或网络连接", "ETIMEDOUT")), 2000);
		})]);
	} finally { clearTimeout(timer); }
}

interface FsEntry {
	name: string;
	path: string;
}

async function isDirectory(target: string): Promise<boolean> {
	try {
		return (await fs.stat(target)).isDirectory();
	} catch {
		return false;
	}
}

/** 设备的起点：Windows 逐个探测盘符，macOS 列 /Volumes，其余从主目录与根开始 */
async function listRoots(): Promise<FsEntry[]> {
	const roots: FsEntry[] = [];
	if (process.platform === "win32") {
		// 26 个盘符一起探：断开的网络盘、没插卡的读卡器一个就能卡上几秒，逐个探会把等待叠加起来
		const drives = Array.from({ length: 26 }, (_, i) => `${String.fromCharCode(65 + i)}:\\`);
		const present = await Promise.all(drives.map((drive) => bounded(isDirectory(drive), false)));
		return drives.filter((_, i) => present[i]).map((drive) => ({ name: drive, path: drive }));
	}
	if (process.platform === "darwin") {
		const volumes = await fs.readdir("/Volumes", { withFileTypes: true }).catch(() => []);
		for (const entry of volumes) {
			if (entry.isDirectory() || entry.isSymbolicLink()) roots.push({ name: entry.name, path: path.join("/Volumes", entry.name) });
		}
	}
	const home = os.homedir();
	if (await isDirectory(home)) roots.push({ name: home, path: home });
	if (await isDirectory("/")) roots.push({ name: "/", path: "/" });
	return roots;
}

function directoryError(error: unknown): Error {
	const code = (error as NodeJS.ErrnoException | undefined)?.code;
	if (code === "ENOENT") return new BoundaryError("目录不存在");
	if (code === "ENOTDIR") return new BoundaryError("这不是一个目录");
	// NUL 字节 / 非法参数在 node:fs 里抛 ERR_INVALID_ARG_VALUE；这是调用方输入错误，不是 500
	if (code === "ERR_INVALID_ARG_VALUE") return new BoundaryError("invalid path");
	if (error instanceof TypeError) return new BoundaryError("invalid path");
	return error instanceof Error ? error : new Error("directory read failed");
}

async function listDirectory(target: unknown) {
	// NUL 字节会让 node:fs 抛 ERR_INVALID_ARG_VALUE（曾收敛成 500）；这里提前按输入错误拒绝。
	if (target !== undefined && (typeof target !== "string" || target.length === 0 || target.length > 4096 || target.includes("\0"))) {
		throw new BoundaryError("invalid path");
	}
	const requested = typeof target === "string" ? target : os.homedir();
	if (!path.isAbsolute(requested)) throw new BoundaryError("path must be absolute");
	// realpath 同时做两件事：解析链接，以及确认目录真的存在
	const resolved = await boundedDirectoryRead(fs.realpath(requested)).catch((error: unknown) => {
		throw directoryError(error);
	});
	let stat;
	try {
		stat = await boundedDirectoryRead(fs.stat(resolved));
	} catch (error) {
		throw directoryError(error);
	}
	if (!stat.isDirectory()) throw new BoundaryError("这不是一个目录");

	const dirents = await boundedDirectoryRead(fs.readdir(resolved, { withFileTypes: true })).catch((error: unknown) => {
		throw directoryError(error);
	});
	const entries: FsEntry[] = [];
	for (const entry of dirents) {
		// 符号链接也列出来（macOS 的 /Volumes 全是链接）；能否进入由下一次 list 决定
		if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
		entries.push({ name: entry.name, path: path.join(resolved, entry.name) });
	}
	entries.sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: "base" }));
	const parent = path.dirname(resolved);
	return {
		path: resolved,
		parent: parent === resolved ? null : parent,
		entries: entries.slice(0, MAX_ENTRIES),
		truncated: entries.length > MAX_ENTRIES,
	};
}

export async function POST(req: Request) {
	let body: unknown;
	try {
		body = await req.json();
	} catch (error) {
		return NextResponse.json({ success: false, ...apiError(error) }, { status: error instanceof SyntaxError ? 400 : 500, headers });
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return NextResponse.json({ success: false, error: "expected an object body", errorCode: "VALIDATION_ERROR" }, { status: 400, headers });
	}
	const { action, path: target } = body as { action?: unknown; path?: unknown };
	try {
		if (action === "roots") return NextResponse.json({ success: true, data: { roots: await listRoots() } }, { headers });
		if (action === "list") return NextResponse.json({ success: true, data: await listDirectory(target) }, { headers });
		return NextResponse.json({ success: false, error: "unknown action", errorCode: "VALIDATION_ERROR" }, { status: 400, headers });
	} catch (error) {
		return NextResponse.json(
			{ success: false, ...apiError(error, "目录暂时无法读取，请稍后重试。") },
			{ status: error instanceof BoundaryError ? 400 : 500, headers },
		);
	}
}

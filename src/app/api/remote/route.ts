/**
 * 「远程连接」内置插件的控制接口。
 *
 * GET    当前连接状态
 * POST   { action: "connect" } 自动准备局域网与公网；旧控制动作保留兼容。
 * DELETE 全停
 *
 * 「谁能调这个接口」由 proxy.ts 把关；但「现在能不能开入口」必须在这里再看一次：
 * 认证没开时 proxy 一律放行，这时开出去的局域网 / 公网入口就是一个免密 shell。
 */
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { applyLanStyle, ensureRemoteAccess, refreshPublicStatus, remoteBlocked, remoteLanEnabled, remoteStatus, setRemotePluginEnabled, startLan, startPublic, stopAll, stopLan, stopPublic } from "@/lib/remote/supervisor";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function respond() {
	return NextResponse.json({ success: true, data: remoteStatus() }, { headers: NO_STORE });
}

function bad(error: string, status = 400) {
	return NextResponse.json({ success: false, error }, { status, headers: NO_STORE });
}

export async function GET() {
	try {
		await refreshPublicStatus();
		return respond();
	} catch (error) {
		return NextResponse.json({ success: false, ...apiError(error, "远程连接状态刷新失败。") }, { status: 500, headers: NO_STORE });
	}
}

export async function POST(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return bad("invalid JSON body");
	}
	const action = typeof body === "object" && body !== null && !Array.isArray(body)
		? (body as { action?: unknown }).action
		: undefined;
	if (action === "connect" || action === "start" || action === "start-lan") {
		const blocked = remoteBlocked();
		if (blocked === "auth") return bad("remote access requires authentication (PI_WEB_AUTH=1)", 409);
		if (blocked === "dev") return bad("remote access is disabled in development mode", 409);
	}
	switch (action) {
		case "connect":
			if (remoteLanEnabled()) await startLan();
			await ensureRemoteAccess({ public: true });
			return respond();
		case "start":
			await startLan();
			await startPublic();
			return respond();
		case "stop":
			await stopPublic();
			return respond();
		case "start-lan":
			await startLan();
			return respond();
		case "stop-lan":
			await stopLan();
			return respond();
		case "set-plugin": {
			// 旧接口只控制手机排版注入；统一连接不再依赖插件开关。
			const enabled = (body as { enabled?: unknown }).enabled;
			if (typeof enabled !== "boolean") return bad("enabled must be a boolean");
			setRemotePluginEnabled(enabled);
			await applyLanStyle(enabled);
			return respond();
		}
		default:
			return bad("unknown action");
	}
}

export async function DELETE() {
	await stopAll();
	return respond();
}

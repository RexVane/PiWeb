import { NextResponse } from "next/server";
import { getAgentDir } from "@/lib/agent-paths";
import { getRuntimeVersions } from "@/lib/version";

export const dynamic = "force-dynamic";

export async function GET() {
	return NextResponse.json({ success: true, data: { ...await getRuntimeVersions(), node: process.version, agentDir: getAgentDir() } }, { headers: { "Cache-Control": "no-store" } });
}

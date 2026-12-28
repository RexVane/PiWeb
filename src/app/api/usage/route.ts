import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { isSafeOrigin } from "@/lib/auth";
import { getUsageReport } from "@/lib/usage-stats";
import { buildUsageCsv, usageExportSuffix } from "@/lib/usage-stats-shared";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };

/**
 * Pi 用量统计接口：GET /api/usage?range=1|7|30|90|365|all[&from=YYYY-MM-DD&to=YYYY-MM-DD][&format=csv|json][&force=1]
 *
 * - 不带 format：返回 { success: true, data: UsageStatsPayload }；
 * - format=csv：返回带 UTF-8 BOM 的 CSV 附件（text/csv; charset=utf-8）；
 * - format=json：返回 { success: true, data: payload } 的 JSON 附件。
 * 与 /api/board、/api/git 一样做同源校验（无 Origin 的服务端/curl 调用照常放行）。
 */
export async function GET(req: Request) {
	if (!isSafeOrigin(req)) {
		return NextResponse.json({ success: false, error: "cross-origin request rejected" }, { status: 403, headers });
	}
	try {
		const url = new URL(req.url);
		const format = (url.searchParams.get("format") ?? "").toLowerCase();
		const report = await getUsageReport({
			range: url.searchParams.get("range"),
			from: url.searchParams.get("from"),
			to: url.searchParams.get("to"),
			force: url.searchParams.get("force") === "1",
		});
		const suffix = usageExportSuffix(report.payload);
		if (format === "csv") {
			const csv = buildUsageCsv(report.records);
			return new Response(csv, {
				status: 200,
				headers: {
					"Content-Type": "text/csv; charset=utf-8",
					"Content-Disposition": `attachment; filename="piweb-usage-${suffix}.csv"`,
					"Cache-Control": "private, no-store",
				},
			});
		}
		if (format === "json") {
			return new Response(JSON.stringify({ success: true, data: report.payload }), {
				status: 200,
				headers: {
					"Content-Type": "application/json; charset=utf-8",
					"Content-Disposition": `attachment; filename="piweb-usage-${suffix}.json"`,
					"Cache-Control": "private, no-store",
				},
			});
		}
		return NextResponse.json({ success: true, data: report.payload }, { headers });
	} catch (err: unknown) {
		return NextResponse.json({ success: false, ...apiError(err) }, { status: 500, headers });
	}
}

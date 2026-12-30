import { listSystemFonts } from "@/lib/system-fonts";
import { jsonOk } from "@/lib/terminal-http";

export const dynamic = "force-dynamic";

/** Read-only catalog of installed host fonts for typography settings. */
export async function GET() {
	return jsonOk(await listSystemFonts());
}

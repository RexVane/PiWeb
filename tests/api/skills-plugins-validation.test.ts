import { describe, expect, it, vi } from "vitest";
import { POST as plugins } from "@/app/api/plugins/route";
import { POST as skills } from "@/app/api/skills/route";
import { resolveWorkspacePath } from "@/lib/path-security";

vi.mock("@/lib/pi", () => ({}));
vi.mock("@/lib/agent-manager", () => ({}));
vi.mock("@/lib/path-security", async (original) => ({
	...await original<typeof import("@/lib/path-security")>(),
	resolveWorkspacePath: vi.fn(),
}));

describe.each([{ name: "skills", post: skills }, { name: "plugins", post: plugins }])("POST /api/$name", ({ name, post }) => {
	it.each(["null", "false", "123", '"value"', "[]"])("rejects %s before resolving a workspace", async (body) => {
		const response = await post(new Request(`http://localhost/api/${name}`, { method: "POST", body }));
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ success: false, errorCode: "VALIDATION_ERROR" });
		expect(resolveWorkspacePath).not.toHaveBeenCalled();
	});
});

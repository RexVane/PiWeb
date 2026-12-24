import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ exportSession: vi.fn(), getManaged: vi.fn((sessionPath: string) => ({ sessionPath })) }));
vi.mock("@/lib/agent-manager", () => ({ getManaged: mocks.getManaged, exportSession: mocks.exportSession }));
// allowPending 返回原写法、否则返回 realpath：模拟 ~/.pi 经过 junction 时两种写法不同
vi.mock("@/lib/path-security", () => ({
	BoundaryError: class extends Error {},
	resolveSessionPath: async (id: string, options?: { allowPending?: boolean }) => (options?.allowPending ? `/link/sessions/${id}` : `/real/sessions/${id}`),
}));

import { GET, POST } from "../../src/app/api/sessions/[id]/export/route";

describe("session export download name", () => {
	it("sends the UTF-8 name in filename* with an ASCII fallback", async () => {
		// 回归：只写百分号编码的 filename= 时浏览器不解码，中文名下载下来是 %E9%87%8D%E6%9E%84…
		mocks.exportSession.mockResolvedValue({ filename: "重构 \"登录\"(1).jsonl", content: "{}\n", contentType: "application/jsonl" });
		const response = await GET(new Request("http://localhost/api/sessions/abc/export"), { params: Promise.resolve({ id: "abc" }) });
		const disposition = response.headers.get("Content-Disposition") ?? "";
		expect(disposition).toMatch(/^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
		expect(disposition).not.toMatch(/filename="[^"]*%/);
		const encoded = /filename\*=UTF-8''(.+)$/.exec(disposition)![1];
		expect(encoded).not.toMatch(/['()*\s"]/);
		expect(decodeURIComponent(encoded)).toBe("重构 \"登录\"(1).jsonl");
	});

	it("looks the session up under the same key the agent routes use", async () => {
		// 回归：导出用 realpath 取会话、/api/agent/[id] 用原写法，同一个会话在会话表里成了两份
		mocks.exportSession.mockResolvedValue({ filename: "a.html", content: "<html></html>", contentType: "text/html" });
		await GET(new Request("http://localhost/api/sessions/abc/export?format=html"), { params: Promise.resolve({ id: "abc" }) });
		expect(mocks.getManaged).toHaveBeenLastCalledWith("/link/sessions/abc");
	});

	it("redacts GET exports and requires POST for the raw file", async () => {
		mocks.exportSession.mockResolvedValue({ filename: "a.jsonl", content: "{\"apiKey\":\"***\"}\n", contentType: "application/jsonl" });
		const plain = await GET(new Request("http://localhost/api/sessions/abc/export"), { params: Promise.resolve({ id: "abc" }) });
		expect(mocks.exportSession).toHaveBeenLastCalledWith(expect.anything(), "jsonl", { raw: false });
		expect(plain.headers.get("X-PiWeb-Redacted")).toBe("1");

		const rejected = await GET(new Request("http://localhost/api/sessions/abc/export?raw=1"), { params: Promise.resolve({ id: "abc" }) });
		expect(rejected.status).toBe(405);
		expect(rejected.headers.get("Allow")).toBe("POST");
		const raw = await POST(new Request("http://localhost/api/sessions/abc/export", { method: "POST", body: JSON.stringify({ raw: true }) }), { params: Promise.resolve({ id: "abc" }) });
		expect(mocks.exportSession).toHaveBeenLastCalledWith(expect.anything(), "jsonl", { raw: true });
		expect(raw.headers.get("X-PiWeb-Redacted")).toBeNull();
	});

	it("passes the raw flag through for html exports too", async () => {
		mocks.exportSession.mockResolvedValue({ filename: "a.html", content: "<html></html>", contentType: "text/html" });
		await POST(new Request("http://localhost/api/sessions/abc/export", { method: "POST", body: JSON.stringify({ format: "html", raw: true }) }), { params: Promise.resolve({ id: "abc" }) });
		expect(mocks.exportSession).toHaveBeenLastCalledWith(expect.anything(), "html", { raw: true });
		const plain = await GET(new Request("http://localhost/api/sessions/abc/export?format=html"), { params: Promise.resolve({ id: "abc" }) });
		expect((await plain.text())).toBe("<html></html>");
		expect(plain.headers.get("X-PiWeb-Redacted")).toBe("1");
	});

	it("rejects cross-site exports and invalid raw requests", async () => {
		const context = { params: Promise.resolve({ id: "abc" }) };
		const crossSite = await GET(new Request("http://localhost/api/sessions/abc/export", { headers: { "sec-fetch-site": "cross-site" } }), context);
		expect(crossSite.status).toBe(403);
		const forged = await POST(new Request("http://localhost/api/sessions/abc/export", { method: "POST", headers: { origin: "https://evil.test" }, body: JSON.stringify({ raw: true }) }), context);
		expect(forged.status).toBe(403);
		const invalid = await POST(new Request("http://localhost/api/sessions/abc/export", { method: "POST", body: JSON.stringify({ raw: "true" }) }), context);
		expect(invalid.status).toBe(400);
	});
});

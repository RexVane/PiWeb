import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/memories/route";
import { MEMORY_CONFIG_DEFAULTS } from "@/lib/contracts/memory";
import { recycleGeneratedFixture } from "../fixtures/system-trash";

const endpoint = "http://localhost/api/memories";
const note = { layer: "project", title: "Project rules", description: "Shared preferences", body: "A searchable sentence." };
let root: string;
let cwd: string;

beforeAll(async () => {
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-memory-route-")));
	cwd = path.join(root, "work space");
	await fs.mkdir(cwd);
});

beforeEach(async () => {
	vi.stubEnv("PI_CODING_AGENT_DIR", await fs.mkdtemp(path.join(root, "agent-")));
});

afterAll(async () => {
	vi.unstubAllEnvs();
	await recycleGeneratedFixture(root);
});

function post(body: unknown) {
	return POST(new Request(endpoint, { method: "POST", body: JSON.stringify(body) }));
}

async function success(response: Response) {
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toBe("no-store");
	const result = await response.json();
	expect(result.success).toBe(true);
	return result.data;
}

describe("/api/memories", () => {
	it("returns a no-store list and patches configuration without resetting other fields", async () => {
		const empty = await success(await GET(new Request(endpoint)));
		expect(empty).toMatchObject({ config: MEMORY_CONFIG_DEFAULTS, global: [], projects: [] });
		expect(await success(await post({ action: "config", enabled: false }))).toEqual({ config: { ...MEMORY_CONFIG_DEFAULTS, enabled: false } });
		const config = { enabled: false, writeMode: "confirm", maxEntriesPerLayer: 3 };
		expect(await success(await post({ action: "config", writeMode: "confirm", maxEntriesPerLayer: 3 }))).toEqual({ config });
		expect((await success(await GET(new Request(endpoint)))).config).toEqual(config);
	});

	it("dispatches marketplace and chat mutations with undo tokens, user authorship and scoped search", async () => {
		const created = await success(await post({ action: "remember", cwd, ...note, updatedBy: "pi" }));
		const target = { layer: "project", cwd, id: "project-rules" };
		expect(created).toMatchObject({ entry: { ...note, ...target, updatedBy: "user" }, undoToken: expect.any(String) });
		await success(await post({ action: "remember", ...note, layer: "global", body: "Other text" }));
		const url = `${endpoint}?cwd=${encodeURIComponent(cwd)}&q=SEARCHABLE`;
		const listed = await success(await GET(new Request(url)));
		expect(listed).toMatchObject({ currentCwd: cwd, global: [], projects: [{ cwd, entries: [created.entry] }] });
		const updated = await success(await post({ action: "update", ...target, body: "Revised" }));
		expect(updated).toMatchObject({ entry: { ...note, ...target, body: "Revised" }, undoToken: expect.any(String) });
		const forgotten = await success(await post({ action: "forget", ...target }));
		expect(forgotten).toMatchObject({ removed: updated.entry, undoToken: expect.any(String) });
		const undo = { action: "undo", token: forgotten.undoToken };
		expect(await success(await post(undo))).toEqual({ undone: true, op: "forget", layer: "project", id: target.id, title: note.title, entry: updated.entry });
		const duplicate = await post(undo);
		expect(duplicate.status).toBe(400);
		expect(duplicate.headers.get("cache-control")).toBe("no-store");
	});

	it("rejects invalid JSON, non-object bodies, invalid fields and unknown actions with no writes", async () => {
		const broken = await POST(new Request(endpoint, { method: "POST", body: "{" }));
		expect(broken.status).toBe(400);
		expect(await broken.json()).toMatchObject({ success: false, errorCode: "INVALID_JSON" });
		for (const body of [
			null, false, 77, "text", [], {}, { action: "other" }, { action: "config" }, { action: "config", enabled: "no" },
			{ action: "config", writeMode: "maybe" }, { action: "config", maxEntriesPerLayer: 0 },
			{ action: "remember", ...note, layer: "bogus" }, { action: "remember", ...note, cwd: 3 },
			{ action: "remember", ...note, title: " " }, { action: "remember", ...note, body: null },
			{ action: "update", layer: "global", id: "entry" }, { action: "update", layer: "global", id: "a", title: [] },
			{ action: "forget", layer: "project", cwd, id: "../escape" }, { action: "forget" }, { action: "undo", token: 1 },
		]) {
			const response = await post(body);
			expect(response.status).toBe(400);
			expect(response.headers.get("cache-control")).toBe("no-store");
			expect(await response.json()).toMatchObject({ success: false, errorCode: "VALIDATION_ERROR" });
		}
		expect(await success(await GET(new Request(endpoint)))).toMatchObject({ config: MEMORY_CONFIG_DEFAULTS, global: [], projects: [] });
	});

	it("does not echo secrets or internal paths on errors", async () => {
		const secret = "ghp_" + "z".repeat(30);
		const blocked = await post({ action: "remember", ...note, cwd, description: secret });
		expect(blocked.status).toBe(400);
		expect(await blocked.text()).not.toContain(secret);
		const stat = vi.spyOn(fs, "lstat").mockRejectedValueOnce(Object.assign(new Error(`Access denied: ${root}`), { code: "EACCES" }));
		try {
			const response = await GET(new Request(endpoint));
			expect(response.status).toBe(500);
			expect(response.headers.get("cache-control")).toBe("no-store");
			const failure = await response.json();
			expect(failure).toMatchObject({ success: false, errorCode: "EACCES" });
			expect(failure.error).not.toContain(root);
		} finally { stat.mockRestore(); }
	});
});

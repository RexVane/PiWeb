/** 上传路由自己做鉴权（不经过 proxy 的请求体克隆）：吊销记录读不了时与 proxy 一样答 503，而不是 401。 */
import { afterEach, expect, it, vi } from "vitest";

const revocations = vi.hoisted(() => ({ unavailable: true }));
vi.mock("@/lib/web-secret", () => ({
	loadWebSecret: () => Buffer.alloc(32, 7),
	loadSessionRevocations: () => (revocations.unavailable
		? { notBefore: Number.MAX_SAFE_INTEGER, revoked: new Map(), unavailable: true }
		: { notBefore: 0, revoked: new Map() }),
}));

import { POST } from "@/app/api/files/upload/route";

afterEach(() => vi.unstubAllEnvs());

const upload = (headers: Record<string, string> = {}) => POST(new Request("http://127.0.0.1/api/files/upload?name=a.txt", {
	method: "POST", headers: { "content-length": "1", "x-upload-size": "1", ...headers }, body: "a",
}));

it("answers 503 when session revocations cannot be read, and 401 for a missing cookie on remote requests; skips cookie check on local direct loopback", async () => {
	vi.stubEnv("PI_WEB_AUTH", "1");
	vi.stubEnv("PI_WEB_LISTEN_HOST", "127.0.0.1");
	vi.stubEnv("PI_WEB_PUBLIC_URL", "");
	vi.stubEnv("PI_WEB_REQUIRE_LOCAL_AUTH", "");
	vi.stubEnv("PI_WEB_TRUSTED_HOSTS", "");
	vi.stubEnv("PI_WEB_ALLOWED_HOSTS", "");
	revocations.unavailable = true;
	expect((await upload({ "x-piweb-remote": "1" })).status).toBe(503);
	revocations.unavailable = false;
	expect((await upload({ "x-piweb-remote": "1" })).status).toBe(401);

	const localBadSize = () => POST(new Request("http://127.0.0.1/api/files/upload?name=a.txt", {
		method: "POST", headers: { "x-upload-size": "0" }, body: "",
	}));
	expect((await localBadSize()).status).toBe(400);
	vi.stubEnv("PI_WEB_ALLOWED_HOSTS", "pi.example.com");
	expect((await localBadSize()).status).toBe(401);
});

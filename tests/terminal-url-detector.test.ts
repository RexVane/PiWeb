import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { checkLocalUrlReachable, detectLocalUrls, detectWaitingForInput, isPasswordPrompt, stripAnsi } from "../src/lib/terminal-url-detector";

describe("terminal output detection", () => {
	it("strips color, cursor controls and hidden OSC links while preserving the visible label", () => {
		const text = "\x1b]0;http://localhost:1122\x07\x1b[?25lLocal: \x1b[32mhttp://0.0.0.0:5173/\x1b[0m\r\n"
			+ "\x1b]8;;https://localhost:4321\x1b\\docs\x1b]8;;\x1b\\";
		expect(stripAnsi(text)).toBe("Local: http://0.0.0.0:5173/\r\ndocs");
		expect(detectLocalUrls(text, 23)).toEqual([{ url: "http://127.0.0.1:5173/", display: "127.0.0.1:5173", detectedAt: 23 }]);
	});

	it("normalizes and deduplicates the latest three URLs across updates", () => {
		const first = detectLocalUrls("http://localhost:1 http://0.0.0.0:2 (https://[::1]:3/path?a=1#title).", 10);
		const next = detectLocalUrls("http://LOCALHOST:4 http://127.0.0.1:2/", 20, first);
		expect(next).toEqual([
			{ url: "http://127.0.0.1:2/", display: "127.0.0.1:2", detectedAt: 20 },
			{ url: "http://localhost:4/", display: "localhost:4", detectedAt: 20 },
			{ url: "https://[::1]:3/path?a=1#title", display: "[::1]:3/path?a=1#title", detectedAt: 10 },
		]);
		expect(first.map((item) => item.detectedAt)).toEqual([10, 10, 10]);
		expect(detectLocalUrls("https://[::1]", 30)[0].url).toBe("https://[::1]/");
	});

	it("rejects nonlocal, malformed, ambiguous and credential-bearing authorities", () => {
		const text = [
			"ftp://localhost:4000", "http://localhost.invalid:3000", "http://127.0.0.1@example.org",
			"http://0.0.0.0:8000@evil.test", "http://anything@localhost:80", "http://127.1:2345", "http://[::]",
			"http://[::1].invalid", "http://localhost:bad", "http://localhost:65536", "http://localhost:0", "http://192.168.0.1",
		];
		expect(detectLocalUrls(text.join(" "), 1)).toEqual([]);
	});

	it("recognizes active prompts without treating preceding lines or ordinary logs as pending input", () => {
		for (const prompt of ["\x1b[1mPassword:\x1b[0m ", "[sudo] password for me:", "Enter passphrase for key 'file':", "Enter PIN", "请输入密码："]) {
			expect(isPasswordPrompt(prompt)).toBe(true);
			expect(detectWaitingForInput("previous\r\n" + prompt)).toBe(true);
		}
		for (const prompt of ["Continue? [Y/n] ", "Press any key to continue . . .", "Username:", "Enter name:"]) {
			expect(isPasswordPrompt(prompt)).toBe(false);
			expect(detectWaitingForInput(prompt)).toBe(true);
		}
		for (const text of ["password: \r\nok\r\n$ ", "Password updated", "PIN accepted", "listening on port 8000", ""]) {
			expect(detectWaitingForInput(text)).toBe(false);
		}
	});

	it("checks TCP reachability on loopback without sending HTTP requests", async () => {
		const server = createServer((socket) => socket.end());
		await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("Missing TCP address");
		const url = "https://localhost:" + address.port + "/app";
		try {
			expect(await checkLocalUrlReachable(url)).toBe(true);
			expect(await checkLocalUrlReachable("http://example.org:" + address.port)).toBe(false);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
		expect(await checkLocalUrlReachable(url)).toBe(false);
	});

	it("truncates at CJK punctuation and keeps balanced parentheses while trimming unmatched wrappers", () => {
		const cjk = detectLocalUrls("打开 http://127.0.0.1:30141，然后访问 http://localhost:3000（预览）和 http://localhost:5173、http://localhost:5174！", 10);
		expect(cjk.map((item) => item.url)).toEqual([
			"http://localhost:5174/",
			"http://localhost:5173/",
			"http://localhost:3000/",
		]);
		expect(detectLocalUrls("打开 http://127.0.0.1:30141，然后访问", 11).map((item) => item.url)).toEqual(["http://127.0.0.1:30141/"]);
		expect(detectLocalUrls("地址：http://localhost:8080：就绪", 12).map((item) => item.url)).toEqual(["http://localhost:8080/"]);
		expect(detectLocalUrls("http://localhost:3000/wiki/Foo_(bar)", 13).map((item) => item.url)).toEqual(["http://localhost:3000/wiki/Foo_(bar)"]);
		expect(detectLocalUrls("(http://localhost:3000/wiki/Foo_(bar)).", 14).map((item) => item.url)).toEqual(["http://localhost:3000/wiki/Foo_(bar)"]);
		expect(detectLocalUrls("[http://localhost:3000/a]", 15).map((item) => item.url)).toEqual(["http://localhost:3000/a"]);
		expect(detectLocalUrls("https://[::1]:8080/x", 16).map((item) => item.url)).toEqual(["https://[::1]:8080/x"]);
	});
});

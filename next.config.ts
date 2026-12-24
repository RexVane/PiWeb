import type { NextConfig } from "next";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from "next/constants";
import { resolveBuildOutput } from "./scripts/build-output.mjs";
import { requestGuardInstalled } from "./scripts/http-request-guard.mjs";

/**
 * 让构建期的文件追踪看不到用户主目录。
 *
 * next-trace-entrypoints-plugin 会调 @vercel/nft 静态分析服务端代码，把
 * `fs.readdir()` 的实参求值成绝对路径：prompt-sources / skills-service 里的
 * `path.join(os.homedir(), ".agents")`、以及 `getAgentDir()` 的 `~/.pi/agent` 一类写法
 * 于是变成真实路径，整个 ~/.agents、~/.pi 目录被当成构建资产递归遍历。后果：
 *   1. 目录里任何一个文件读不了（权限/ACL 损坏、被独占）都会让构建以 EPERM 直接失败；
 *   2. 这些绝对路径被写进 .next/**\/*.nft.json，而 .next 随 npm 包一起发布，
 *      等于把构建者的用户名与目录布局发给了所有用户。
 * 构建期把主目录指向一个空目录即可根治：nft 解析出的路径下什么都没有，也就无从追踪。
 *
 * 只在 PHASE_PRODUCTION_BUILD 生效。`next start` 与 `next dev` 必须用真实主目录读取
 * 用户的 pi 配置与会话；dev 也不加载该追踪插件（webpack-config 里限定 !dev）。
 */
function isolateHomeFromTracing(): void {
	try {
		const isolated = path.join(os.tmpdir(), "piweb-build-home");
		fs.mkdirSync(isolated, { recursive: true });
		process.env.HOME = isolated;
		process.env.USERPROFILE = isolated;
	} catch {
		// 建不出隔离目录就维持原样：追踪照旧会扫用户目录，构建可能因不可读文件失败。
	}
}

export default (phase: string): NextConfig => {
	const development = phase === PHASE_DEVELOPMENT_SERVER;
	if ((development || phase === PHASE_PRODUCTION_SERVER) && String(process.env.PI_WEB_AUTH ?? "1").trim() !== "0"
		&& !requestGuardInstalled(process.env.PORT ?? process.env.PIWEB_PORT)) {
		throw new Error("请使用 npm start、npm run dev 或 piweb 启动器启动；它们会自动准备认证和连接，无需额外设置。");
	}
	const devAssetId = process.env.PIWEB_DEV_ASSET_ID ?? "unversioned";
	if (phase === PHASE_PRODUCTION_BUILD) isolateHomeFromTracing();
	const buildDir = development ? ".next-dev-webpack" : resolveBuildOutput(process.cwd(), process.env.PIWEB_BUILD_DIR);
	return {
		async headers() {
			return [{ source: "/:path*", headers: [
				{ key: "Content-Security-Policy", value: "base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'" },
				{ key: "X-Frame-Options", value: "DENY" },
				{ key: "X-Content-Type-Options", value: "nosniff" },
				{ key: "Referrer-Policy", value: "no-referrer" },
				{ key: "Strict-Transport-Security", value: "max-age=31536000" },
			] }];
		},
		// 不要 next dev 再把「This is NOT the Next.js you know」写进 AGENTS.md。
		agentRules: false,
		// Keep dev output separate so `next build` cannot invalidate a running dev server.
		distDir: buildDir,
		// A global installation must not infer its tracing root from a lockfile in the user's home.
		outputFileTracingRoot: process.cwd(),
		typescript: buildDir.startsWith(".next-releases/") ? { tsconfigPath: ".next-releases/tsconfig.json" } : undefined,
		// Webpack's dev chunk names are stable. A per-process prefix prevents an older
		// browser cache entry from hydrating HTML emitted by a newer dev server.
		assetPrefix: development ? `/_piweb-dev/${devAssetId}` : undefined,
		// pi SDK 与其动态加载的扩展都运行在服务端（Node runtime），不对客户端打包。
		// pi-ai 也走运行时加载：打进 .next 的话，服务里会有两份 pi-ai（pi-coding-agent 自己从
		// node_modules 再加载一份），npm 成品包单独更新 pi 后打包的那份还停在旧版本。
		serverExternalPackages: ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai", "@earendil-works/pi-agent-core", "node-pty", "@xterm/headless", "@xterm/addon-serialize"],
		// The launcher admits authenticated, bounded streams before Next clones bodies.
		// TypeScript 7 is native and no longer exposes the legacy JS compiler API.
		// Use Next's CLI checker so builds still run the full type check with the locked TS version.
		experimental: { proxyClientMaxBodySize: "12mb", useTypeScriptCli: true },
	};
};

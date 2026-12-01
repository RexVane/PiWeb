/**
 * Fixed-command update preparation followed by a checked, isolated Next release.
 * Source/node_modules changes are not snapshots: run only in a maintenance window.
 * No serving process is stopped, and a build is selected only on a manual restart.
 */
import fs from "node:fs/promises";
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { installPiUpdate, PI_PACKAGE, prepareRelease } from "../../scripts/release.mjs";
import { installPiRuntime } from "../../scripts/runtime/pi-packages.mjs";
import { assertInstallation, readProductionBuild } from "../../scripts/build-output.mjs";
import { runCommand } from "../../scripts/process-runner.mjs";
import { isNewer } from "./semver";
import { samePath } from "./path-security";
import { getRuntimeVersions } from "./version";
import { APP_ROOT } from "./app-root";
import { exactRegistryVersion, isolatedCommandEnv, OFFICIAL_REGISTRY_ARGS, readHttpProxySetting } from "../../scripts/update-environment.mjs";

export type UpdateTarget = "piweb" | "pi";

export interface UpdateCheck {
	current: string;
	latest: string;
	canUpdate: boolean;
	/** Only piweb: commits behind the branch which the update command pulls. Informational only. */
	behind?: number;
	/**
	 * Whether PiWeb can apply the update itself. False on an npm installation running on
	 * Windows: the live server's own directory is the package being replaced, so npm gets
	 * EBUSY — the UI offers the command instead of a button and the user restarts piweb.
	 */
	selfUpdate: boolean;
	/** The exact command to run when `selfUpdate` is false. */
	command?: string;
}

export interface UpdateResult {
	version: string;
	needsRestart: boolean;
	deferredUpdate?: boolean;
	buildDir: string;
	buildId: string;
}

export class UpdateBusyError extends Error {}

type CommandRunner = typeof runCommand;

interface UpdateServiceOptions {
	root?: string;
	run?: CommandRunner;
	versions?: typeof getRuntimeVersions;
	env?: Record<string, string | undefined>;
	/** Injectable so both the in-place and the instruct-the-user branches stay testable. */
	platform?: NodeJS.Platform;
}

function assertTarget(target: UpdateTarget): void {
	if (target !== "piweb" && target !== "pi") throw new Error("unknown target");
}

/** The published package users install and update through npm. */
const PIWEB_PACKAGE = "@rexvane/piweb";

/**
 * A package installed by npm lives at `<prefix>/node_modules/@rexvane/piweb`, and only
 * that layout can be updated by `npm install -g`. A Git checkout keeps the branch-based
 * flow (`git pull` + local release), which npm would not touch.
 */
function isNpmInstall(root: string): boolean {
	return path.resolve(root).split(/[\\/]/).includes("node_modules");
}

/**
 * Whether an npm-installed PiWeb can replace itself while serving.
 *
 * Windows 不允许改名/删除任何进程的当前工作目录。已用隔离实验确认：同一个目录，
 * 进程工作目录在里面时改名得 EBUSY，在外面时成功——**即使该进程已经加载过目录内的模块**。
 * npm 替换全局包正是先挪走整个包目录，所以工作目录留在安装目录里就必然 EBUSY。
 *
 * 曾试图把服务的工作目录移出安装目录来绕开这一点，但 Next 16 会把 `process.cwd()` 当作
 * 项目根（见 scripts/launcher.mjs 的注释），cwd 一挪，所有路由都报 ENOENT。
 * 所以服务只能带着安装目录当 cwd 运行，Windows 上也就无法在服务运行期间替换自身：
 * 这里据此判 false，界面显示复制命令而不是按钮。
 *
 * 判据是「实际工作目录是否在安装目录之外」，而不是平台写死：将来若有部署真的从别处
 * 起服务，它会自动变回可自更新，不需要再改这里。
 * @param {NodeJS.Platform} [platform]
 * @param {string} [installation] 安装目录；不传时无法核对，按平台保守判断
 */
export function canSelfUpdateNpmInstall(platform: NodeJS.Platform = process.platform, installation?: string): boolean {
	if (!installation) return false;
	// POSIX systems allow replacing an installed npm package directory while serving;
	// only Windows locks the process's current working directory with EBUSY.
	if (platform !== "win32") return true;
	try {
		const cwd = realpathSync(process.cwd());
		const root = realpathSync(installation);
		const relative = path.relative(root, cwd);
		if (relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) return false;
		const runtime = realpathSync(APP_ROOT);
		const runtimeRelative = path.relative(root, runtime);
		return runtimeRelative === ".." || runtimeRelative.startsWith(`..${path.sep}`) || path.isAbsolute(runtimeRelative);
	} catch {
		return false;
	}
}

/**
 * 在 Windows npm 全局安装下，若服务由启动器托管（PIWEB_RESTART_SUPPORTED=1），
 * 可先退出子进程释放包目录 cwd，再由父启动器在目录外完成安装并自动重启。
 */
export function canDeferredLauncherNpmUpdate(
	platform: NodeJS.Platform = process.platform,
	installation?: string,
	env: Record<string, string | undefined> = process.env,
): boolean {
	return Boolean(
		installation
		&& isNpmInstall(installation)
		&& !canSelfUpdateNpmInstall(platform, installation)
		&& env.PIWEB_RESTART_SUPPORTED === "1",
	);
}

/** The one command every install path documents, with the build it should fetch. */
export const PIWEB_INSTALL_COMMAND = `npm install -g ${PIWEB_PACKAGE}@latest`;

async function readPackageVersion(filePath: string): Promise<string> {
	const raw = JSON.parse(await fs.readFile(filePath, "utf8")) as { version?: unknown };
	if (typeof raw.version !== "string" || !raw.version) throw new Error(`no version field in ${filePath}`);
	return exactRegistryVersion(raw.version);
}

/** Injectable process runner/root: tests never contact registries or update this checkout. */
export function createUpdateService({ root = APP_ROOT, run = runCommand, versions = getRuntimeVersions, env = process.env, platform = process.platform }: UpdateServiceOptions = {}) {
	let updateRunning = false;
	function currentCommandEnv(): Record<string, string | undefined> {
		const commandEnv = isolatedCommandEnv(env);
		// The settings page may change this after the service was started. An
		// installer is a new process, so it can use the current setting immediately.
		if (env.PIWEB_PROXY_SOURCE === "settings" || env.PIWEB_PROXY_SOURCE === "direct") {
			for (const [lower, upper, inherited] of [["http_proxy", "HTTP_PROXY", "PIWEB_INHERITED_HTTP_PROXY"], ["https_proxy", "HTTPS_PROXY", "PIWEB_INHERITED_HTTPS_PROXY"]]) {
				delete commandEnv[lower]; delete commandEnv[upper];
				if (env[inherited]?.trim()) commandEnv[lower] = commandEnv[upper] = env[inherited]!.trim();
			}
		}
		const proxy = readHttpProxySetting(env);
		if (proxy === "direct") {
			delete commandEnv.http_proxy; delete commandEnv.HTTP_PROXY;
			delete commandEnv.https_proxy; delete commandEnv.HTTPS_PROXY;
		} else if (proxy) {
			const parsed = new URL(proxy);
			if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("更新所用的代理地址必须是 HTTP 或 HTTPS。");
			commandEnv.http_proxy = commandEnv.HTTP_PROXY = commandEnv.https_proxy = commandEnv.HTTPS_PROXY = proxy;
		}
		return commandEnv;
	}

	async function checkedRoot(): Promise<string> {
		return assertInstallation(root);
	}

	async function checkForUpdate(target: UpdateTarget): Promise<UpdateCheck> {
		assertTarget(target);
		if (updateRunning) throw new UpdateBusyError("an update is already running");
		const installation = await checkedRoot();
		const commandEnv = currentCommandEnv();
		const command = (cmd: string, args: string[], timeoutMs: number) => run(cmd, args, { cwd: installation, env: commandEnv, timeoutMs });
		const { piWeb, piEngine } = await versions();
		if (target === "pi") {
			const latest = exactRegistryVersion(await command("npm", ["view", PI_PACKAGE, "version", ...OFFICIAL_REGISTRY_ARGS], 30_000));
			return { current: piEngine, latest, canUpdate: isNewer(latest, piEngine), selfUpdate: true };
		}
		if (isNpmInstall(installation)) {
			// npm 安装对着 registry（用户自己的 registry 配置）比版本，没有「落后几个提交」的概念。
			const latest = exactRegistryVersion(await command("npm", ["view", PIWEB_PACKAGE, "version", ...OFFICIAL_REGISTRY_ARGS], 30_000));
			if (!latest) throw new Error(`cannot read the published version of ${PIWEB_PACKAGE}`);
			const selfUpdate = canSelfUpdateNpmInstall(platform, installation) || canDeferredLauncherNpmUpdate(platform, installation, env);
			return { current: piWeb, latest, canUpdate: isNewer(latest, piWeb), selfUpdate, ...(selfUpdate ? {} : { command: PIWEB_INSTALL_COMMAND }) };
		}
		await command("git", ["fetch", "origin", "main", "--tags"], 30_000);
		const behind = Number((await command("git", ["rev-list", "--count", "HEAD..origin/main"], 15_000)).trim());
		if (!Number.isSafeInteger(behind) || behind < 0) throw new Error("invalid upstream commit count");
		const remotePkg = JSON.parse(await command("git", ["show", "origin/main:package.json"], 15_000)) as { name?: string; version?: string };
		if (!["piweb", "pi-web", "@rexvane/piweb"].includes(String(remotePkg.name)) || typeof remotePkg.version !== "string" || !remotePkg.version) throw new Error("upstream is not a PiWeb package");
		exactRegistryVersion(remotePkg.version);
		// Do not advertise a tag version that `git pull origin main` will never install.
		// 只有版本号更新才算「有新版本」：main 上多出来的普通提交不再触发更新提醒。
		return { current: piWeb, latest: remotePkg.version, behind, canUpdate: isNewer(remotePkg.version, piWeb), selfUpdate: true };
	}

	/**
	 * Update an npm-installed PiWeb in place with the command its users were told to run.
	 * The published package ships a ready build, so there is nothing to compile; the
	 * running process keeps its old code until the user restarts.
	 */
	async function installFromRegistry(installation: string, assertIdle: () => Promise<void>): Promise<UpdateResult> {
		if (!canSelfUpdateNpmInstall(platform, installation)) {
			if (canDeferredLauncherNpmUpdate(platform, installation, env)) {
				await assertIdle();
				const latest = exactRegistryVersion(
					await run("npm", ["view", `${PIWEB_PACKAGE}@latest`, "version", ...OFFICIAL_REGISTRY_ARGS], { cwd: os.tmpdir(), env: currentCommandEnv(), timeoutMs: 30_000 }),
				);
				await assertIdle();
				return { version: latest, needsRestart: true, deferredUpdate: true, buildDir: ".next", buildId: "" };
			}
			// The UI shows this command instead of a button; keeping the check here means a
			// stale page cannot start an install that is guaranteed to fail.
			throw new Error(`This PiWeb cannot replace itself while serving. Stop piweb, then run: ${PIWEB_INSTALL_COMMAND}`);
		}
		await assertIdle();
		const commandEnv = currentCommandEnv();
		const commandCwd = platform === "win32" ? installation : path.dirname(installation);
		const command = (args: string[], timeoutMs: number) => run("npm", args, { cwd: commandCwd, env: commandEnv, timeoutMs });
		const manifestPath = path.join(installation, "package.json");
		const before = await readPackageVersion(manifestPath);
		await command(["install", "-g", `${PIWEB_PACKAGE}@latest`, "--no-audit", "--no-fund", "--ignore-scripts", ...OFFICIAL_REGISTRY_ARGS], 600_000);
		await assertIdle();
		assertInstallation(installation);
		const version = await readPackageVersion(manifestPath);
		if (version === before) {
			// Either already current, or this PiWeb is not the copy the global prefix owns
			// (e.g. a project dependency): say so instead of reporting a no-op as success.
			const latest = exactRegistryVersion(await command(["view", `${PIWEB_PACKAGE}@latest`, "version", ...OFFICIAL_REGISTRY_ARGS], 30_000));
			if (isNewer(latest, before)) {
				throw new Error(`npm updated a different copy of ${PIWEB_PACKAGE}; this installation is not the global package. Update it the way it was installed.`);
			}
		}
		// Fails loudly if the installed artifact is incomplete, instead of after a restart.
		return { ...readProductionBuild(installation, ".next"), version, needsRestart: true };
	}

	/**
	 * 只换 npm 成品包里的 pi 依赖：成品包没有 devDependencies，跑不了 typecheck / 构建，也不需要——
	 * pi 引擎和 pi-ai 都在 serverExternalPackages 里；配套依赖同步锁到同一版本，重启即用上新版。
	 * Windows 也能做：运行中的服务没加载 pi 的原生模块，pi 目录也不是服务的工作目录，不会 EBUSY。
	 * 图标不用同步：成品包自带 public/provider-icons，清单也和 pi 版本无关。
	 */
	async function installPiIntoPackage(installation: string, assertIdle: () => Promise<void>): Promise<UpdateResult> {
		const commandEnv = currentCommandEnv();
		await installPiRuntime({ root: installation, env: commandEnv, run }, { omitDev: true, assertIdle });
		await assertIdle();
		assertInstallation(installation);
		const version = await readPackageVersion(path.join(installation, "node_modules", PI_PACKAGE, "package.json"));
		return { ...readProductionBuild(installation, ".next"), version, needsRestart: true };
	}

	async function runUpdate(target: UpdateTarget, { assertIdle = async () => {} }: { assertIdle?: () => Promise<void> } = {}): Promise<UpdateResult> {
		assertTarget(target);
		if (updateRunning) throw new UpdateBusyError("an update is already running");
		updateRunning = true;
		try {
			const installation = await checkedRoot();
			const commandEnv = currentCommandEnv();
			// npm 安装：装发布好的成品即可——不需要 Git，也不需要本地构建（成品包自带 .next）；
			// 单独更新 pi 只换依赖，同样不重建。
			if (isNpmInstall(installation)) {
				return target === "piweb" ? await installFromRegistry(installation, assertIdle) : await installPiIntoPackage(installation, assertIdle);
			}
			let version = "";
			const release = await prepareRelease({
				root: installation, env: { ...env, ...commandEnv }, run,
				beforePrepare: async () => {
					await assertIdle();
					if (target === "piweb") {
						const command = (args: string[]) => run("git", args, { cwd: installation, env: commandEnv, timeoutMs: 15_000 });
						const top = (await command(["rev-parse", "--show-toplevel"])).trim();
						// Git may report a differently cased or 8.3-shortened path; compare canonically.
						const realTop = await fs.realpath(top).catch(() => path.resolve(top));
						if (!samePath(realTop, installation)) throw new Error("refusing to update: PiWeb is not the Git installation root");
						if ((await command(["status", "--porcelain", "--untracked-files=no"])).trim()) {
							throw new Error("PiWeb has local tracked changes; preserve them before updating (no files were reset)");
						}
					}
					await assertIdle();
				},
				prepare: async (context) => {
					const { env: releaseEnv, signal } = context;
					const command = (cmd: string, args: string[], timeoutMs: number) => context.run(cmd, args, { cwd: installation, env: isolatedCommandEnv(releaseEnv), timeoutMs, signal });
					if (target === "pi") {
						version = await installPiUpdate(context, assertIdle);
					} else {
						await assertIdle();
						await command("git", ["pull", "--ff-only", "origin", "main"], 120_000);
						assertInstallation(installation);
						await assertIdle();
						await command("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", ...OFFICIAL_REGISTRY_ARGS], 600_000);
						version = await readPackageVersion(path.join(installation, "package.json"));
					}
				},
			});
			return { ...release, version, needsRestart: true };
		} finally { updateRunning = false; }
	}
	return { checkForUpdate, runUpdate };
}

const service = createUpdateService();
export const checkForUpdate = service.checkForUpdate;
export const runUpdate = service.runUpdate;

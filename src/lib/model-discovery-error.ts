export interface ModelDiscoveryErrorDefinition {
	readonly status: number;
	readonly message: string;
}

export const MODEL_DISCOVERY_ERRORS = {
	MODEL_API_URL_MISSING: {
		status: 400,
		message: "缺少 API 地址，请填写以 http 或 https 开头的完整地址。",
	},
	MODEL_API_URL_INVALID: {
		status: 400,
		message: "API 地址无效，请填写以 http 或 https 开头的完整地址。",
	},
	MODEL_API_URL_CREDENTIALS: {
		status: 400,
		message: "API 地址不能包含用户名或密码，请删除地址中的凭据后重试。",
	},
	MODEL_DISCOVERY_PRIVATE_NETWORK: {
		status: 400,
		message: "模型目录地址指向本机或私有网络；勾选「允许访问本机/私有网络地址」后重试，或设置 PI_WEB_ALLOW_PRIVATE_MODEL_DISCOVERY=1。",
	},
	MODEL_DISCOVERY_CREDENTIAL_ENDPOINT_MISMATCH: {
		status: 400,
		message: "已配置的凭证只能用于该 Provider 已配置的 API 地址；新地址请显式填写密钥。",
	},
	MODEL_DISCOVERY_HEADER_ENDPOINT_MISMATCH: {
		status: 400,
		message: "自定义请求头只能用于该 Provider 已配置的 API 地址；新地址请显式填写密钥。",
	},
	MODEL_DISCOVERY_BUILTIN_CATALOG: {
		status: 400,
		message: "OpenAI Codex 的模型目录由 SDK 内置，无需获取；如需自定义请手动添加模型 ID。",
	},
	MODEL_DISCOVERY_UNAUTHORIZED: {
		status: 401,
		message: "模型目录请求失败（HTTP 401）：请先填写 API 密钥；若仍失败，请检查密钥或令牌、确认 /v1 基址，或手动填写模型 ID。",
	},
	MODEL_DISCOVERY_FORBIDDEN: {
		status: 403,
		message: "模型目录请求失败（HTTP 403）：当前凭据无权访问模型目录，请检查密钥权限、确认 /v1 基址，或手动填写模型 ID。",
	},
	MODEL_DISCOVERY_NOT_FOUND: {
		status: 404,
		message: "模型目录请求失败（HTTP 404）：未找到模型目录接口，请检查 API 地址是否缺少或重复 /v1 基址，或手动填写模型 ID。",
	},
	MODEL_DISCOVERY_RATE_LIMITED: {
		status: 429,
		message: "模型目录请求失败（HTTP 429）：请求过于频繁，请稍后重试。",
	},
	MODEL_DISCOVERY_REQUEST_REJECTED: {
		status: 400,
		message: "模型目录接口拒绝了请求，请检查 API 地址、/v1 基址和配置后重试。",
	},
	MODEL_DISCOVERY_UPSTREAM_UNAVAILABLE: {
		status: 502,
		message: "模型目录服务暂时不可用，请稍后重试。",
	},
	MODEL_DISCOVERY_TIMEOUT: {
		status: 504,
		message: "模型目录请求超时，请检查网络或稍后重试。",
	},
	MODEL_DISCOVERY_NETWORK_ERROR: {
		status: 502,
		message: "无法连接模型目录，请检查 API 地址和网络后重试。",
	},
	MODEL_DISCOVERY_INVALID_JSON: {
		status: 502,
		message: "模型目录接口返回的不是有效 JSON，请检查 API 地址是否指向模型目录接口。",
	},
	MODEL_DISCOVERY_EMPTY: {
		status: 400,
		message: "响应中没有可识别的模型 ID，请检查 /v1 基址或手动填写模型 ID。",
	},
	MODEL_DISCOVERY_REDIRECT_BLOCKED: {
		status: 400,
		message: "模型目录不允许重定向，请直接填写最终的 API 地址。",
	},
	MODEL_DISCOVERY_RESPONSE_TOO_LARGE: {
		status: 502,
		message: "模型目录响应过大（上限 4 MiB），请检查 API 地址是否指向模型目录接口。",
	},
} as const satisfies Record<string, ModelDiscoveryErrorDefinition>;

export type ModelDiscoveryErrorCode = keyof typeof MODEL_DISCOVERY_ERRORS;

export interface ModelDiscoveryFailure {
	status: number;
	error: string;
	errorCode: ModelDiscoveryErrorCode;
}

export class ModelDiscoveryError extends Error {
	readonly errorCode: ModelDiscoveryErrorCode;

	constructor(errorCode: ModelDiscoveryErrorCode) {
		super(MODEL_DISCOVERY_ERRORS[errorCode].message);
		this.name = "ModelDiscoveryError";
		this.errorCode = errorCode;
	}
}

export function isModelDiscoveryErrorCode(value: unknown): value is ModelDiscoveryErrorCode {
	return typeof value === "string" && Object.prototype.hasOwnProperty.call(MODEL_DISCOVERY_ERRORS, value);
}

function failureForCode(errorCode: ModelDiscoveryErrorCode): ModelDiscoveryFailure | undefined {
	if (!isModelDiscoveryErrorCode(errorCode)) return undefined;
	const definition = MODEL_DISCOVERY_ERRORS[errorCode];
	return { status: definition.status, error: definition.message, errorCode };
}

/** Build a public failure from a locally defined code only. */
export function modelDiscoveryFailure(errorCode: ModelDiscoveryErrorCode): ModelDiscoveryFailure {
	const failure = failureForCode(errorCode);
	if (!failure) throw new RangeError("unknown model discovery error code");
	return failure;
}

/** Only typed errors built from local definitions may pass their text to the route. */
export function publicModelDiscoveryFailure(error: unknown): ModelDiscoveryFailure | undefined {
	if (!(error instanceof ModelDiscoveryError)) return undefined;
	return failureForCode(error.errorCode);
}

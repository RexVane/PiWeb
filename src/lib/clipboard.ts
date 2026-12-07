import { clientFetch } from "@/lib/client-fetch";

/**
 * 剪贴板工具：优先用异步 Clipboard API，非安全上下文（局域网 http）退回 textarea + execCommand。
 * 从 ChatWindow 抽出来共用（消息操作行与提示词面板都用它）。
 */
export async function copyText(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// Non-secure local-network contexts need the legacy fallback below.
	}
	const field = document.createElement("textarea");
	field.value = text;
	field.style.position = "fixed";
	field.style.opacity = "0";
	document.body.appendChild(field);
	field.select();
	try {
		return document.execCommand("copy");
	} catch {
		return false;
	} finally {
		field.remove();
	}
}

export interface CopyableImage {
	data: string;
	mimeType: string;
	url?: string;
}

function base64ToBlob(base64: string, mimeType: string): Blob {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
	return new Blob([bytes], { type: mimeType || "image/png" });
}

async function resolveImagePngBlob(image: CopyableImage): Promise<Blob> {
	let blob: Blob;
	if (image.data) {
		blob = base64ToBlob(image.data, image.mimeType);
	} else if (image.url && image.url.startsWith("/") && !image.url.startsWith("//") && !/[\\\u0000-\u0020\u007f]/.test(image.url)) {
		const res = await clientFetch(image.url);
		if (!res.ok) throw new Error(`Image fetch failed (${res.status})`);
		blob = await res.blob();
	} else {
		throw new Error("Missing image source");
	}
	if (blob.type === "image/png" || typeof createImageBitmap !== "function") return blob;
	const bitmap = await createImageBitmap(blob);
	try {
		const canvas = document.createElement("canvas");
		canvas.width = Math.max(1, bitmap.width);
		canvas.height = Math.max(1, bitmap.height);
		const ctx = canvas.getContext("2d");
		if (!ctx) return blob;
		ctx.drawImage(bitmap, 0, 0);
		const converted = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
		return converted ?? blob;
	} finally {
		bitmap.close();
	}
}

/**
 * 复制图片到系统剪贴板（供纯图片消息的「复制」按钮使用）。
 * ClipboardItem 统一转成各浏览器都支持的 image/png；优先把 Promise 传给 ClipboardItem 以保留 Safari 的用户激活态。
 */
export async function copyImage(image: CopyableImage): Promise<boolean> {
	if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return false;
	try {
		await navigator.clipboard.write([new ClipboardItem({ "image/png": resolveImagePngBlob(image) })]);
		return true;
	} catch {
		try {
			const blob = await resolveImagePngBlob(image);
			await navigator.clipboard.write([new ClipboardItem({ [blob.type || "image/png"]: blob })]);
			return true;
		} catch {
			return false;
		}
	}
}

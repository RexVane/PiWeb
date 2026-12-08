import { Document, isMap, isScalar, parseDocument } from "yaml";

const FRONTMATTER_RE = /^(\uFEFF?---[^\S\r\n]*)(\r\n|\n|\r)([\s\S]*?)(\r\n|\n|\r)---[^\S\r\n]*(?:(\r\n|\n|\r)([\s\S]*))?$/;
const EMPTY_FRONTMATTER_RE = /^(\uFEFF?---[^\S\r\n]*)(\r\n|\n|\r)---[^\S\r\n]*(?:(\r\n|\n|\r)([\s\S]*))?$/;
const INVALID_NAME_CHARS_RE = /[\s<>:"/\\|?*\u0000-\u001f\u007f]/;
const RESERVED_WINDOWS_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

export const MAX_PROMPT_TEMPLATE_NAME_LENGTH = 80;
export const MAX_PROMPT_TEMPLATE_DESCRIPTION_LENGTH = 1000;
export const MAX_PROMPT_TEMPLATE_ARGUMENT_HINT_LENGTH = 400;

export type PromptTemplateNameError = "empty" | "too-long" | "invalid" | "reserved";

/**
 * Normalize user-typed or filename-derived template name without silently crossing path boundaries.
 * Strips an optional leading "/" or trailing ".md" only when requested (e.g. filename import).
 */
export function normalizePromptTemplateName(raw: string, options?: { stripExtension?: boolean; stripLeadingSlash?: boolean }): string {
	let value = raw.trim();
	if (options?.stripLeadingSlash) value = value.replace(/^\/+/, "");
	if (options?.stripExtension) value = value.replace(/\.md$/i, "");
	return value.trim();
}

export function validatePromptTemplateName(raw: string): { ok: true; name: string } | { ok: false; reason: PromptTemplateNameError } {
	const name = raw.trim();
	if (!name) return { ok: false, reason: "empty" };
	if (name.length > MAX_PROMPT_TEMPLATE_NAME_LENGTH) return { ok: false, reason: "too-long" };
	if (name === "." || name === ".." || name.startsWith(".") || name.endsWith(".") || name.includes("..")) {
		return { ok: false, reason: "invalid" };
	}
	if (INVALID_NAME_CHARS_RE.test(name)) return { ok: false, reason: "invalid" };
	if (RESERVED_WINDOWS_NAME_RE.test(name)) return { ok: false, reason: "reserved" };
	return { ok: true, name };
}

/** Derive a safe initial command name from an uploaded .md filename. */
export function derivePromptTemplateNameFromFilename(filename: string): string {
	const base = filename.split(/[\\/]/).pop() ?? filename;
	const cleaned = normalizePromptTemplateName(base, { stripExtension: true, stripLeadingSlash: true })
		.replace(/[\s<>:"/\\|?*\u0000-\u001f\u007f]+/g, "-")
		.replace(/\.{2,}/g, "-")
		.replace(/^[.-]+|[.-]+$/g, "")
		.slice(0, MAX_PROMPT_TEMPLATE_NAME_LENGTH);
	const checked = validatePromptTemplateName(cleaned);
	return checked.ok ? checked.name : "";
}

export interface ParsedPromptTemplateMarkdown {
	description: string;
	argumentHint: string;
	body: string;
	hasFrontmatter: boolean;
	frontmatterError: boolean;
}

export function parsePromptTemplateMarkdown(source: string): ParsedPromptTemplateMarkdown {
	const text = source.replace(/^\uFEFF/, "");
	const emptyMatch = EMPTY_FRONTMATTER_RE.exec(text);
	if (emptyMatch) {
		return {
			description: "",
			argumentHint: "",
			body: emptyMatch[4] ?? "",
			hasFrontmatter: true,
			frontmatterError: false,
		};
	}
	const match = FRONTMATTER_RE.exec(text);
	if (!match) {
		return {
			description: "",
			argumentHint: "",
			body: text,
			hasFrontmatter: false,
			frontmatterError: false,
		};
	}
	const yamlBlock = match[3];
	const body = match[6] ?? "";
	const doc = parseDocument(yamlBlock);
	if (doc.errors.length > 0 || (doc.contents !== null && !isMap(doc.contents))) {
		return {
			description: "",
			argumentHint: "",
			body,
			hasFrontmatter: true,
			frontmatterError: true,
		};
	}
	const readString = (key: string): string => {
		if (!isMap(doc.contents)) return "";
		const pair = doc.contents.items.find((item) => isScalar(item.key) && item.key.value === key);
		if (!pair || !isScalar(pair.value)) return "";
		return typeof pair.value.value === "string" ? pair.value.value : "";
	};
	return {
		description: readString("description"),
		argumentHint: readString("argument-hint"),
		body,
		hasFrontmatter: true,
		frontmatterError: false,
	};
}

function setOrDeleteYamlKey(doc: ReturnType<typeof parseDocument>, key: string, value: string): void {
	const trimmed = value.trim();
	if (trimmed) doc.set(key, trimmed);
	else doc.delete(key);
}

/**
 * Serialize structured template fields back to standard Pi prompt-template Markdown.
 * When `baseSource` has valid frontmatter, preserves unrelated custom YAML keys and comments.
 */
export function composePromptTemplateMarkdown(input: {
	description: string;
	argumentHint: string;
	body: string;
	baseSource?: string;
}): string {
	const description = input.description.trim();
	const argumentHint = input.argumentHint.trim();
	const body = input.body.replace(/\r\n/g, "\n");
	const base = (input.baseSource ?? "").replace(/^\uFEFF/, "");

	const baseMatch = FRONTMATTER_RE.exec(base);
	if (baseMatch) {
		const doc = parseDocument(baseMatch[3]);
		if (doc.errors.length === 0 && (doc.contents === null || isMap(doc.contents))) {
			if (isMap(doc.contents)) {
				setOrDeleteYamlKey(doc, "description", description);
				setOrDeleteYamlKey(doc, "argument-hint", argumentHint);
				if (doc.contents.items.length === 0) return body;
				const serialized = String(doc).trimEnd();
				return `---\n${serialized}\n---\n${body}`;
			}
		}
	}

	if (!description && !argumentHint) return body;
	const entries: Record<string, string> = {};
	if (description) entries.description = description;
	if (argumentHint) entries["argument-hint"] = argumentHint;
	const doc = new Document(entries);
	const serialized = String(doc).trimEnd();
	return `---\n${serialized}\n---\n${body}`;
}

export function promptTemplateExportFilename(name: string): string {
	const checked = validatePromptTemplateName(name);
	if (checked.ok) return `${checked.name}.md`;
	const derived = derivePromptTemplateNameFromFilename(name);
	return `${derived || "template"}.md`;
}

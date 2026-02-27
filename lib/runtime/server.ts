import http from "node:http";
import type { InputItem } from "../types.js";
import type { CodexClient } from "./client.js";

export interface LocalApiServerOptions {
	client: CodexClient;
	host?: string;
	port?: number;
	apiKey?: string;
}

interface OpenAIChatMessage {
	role?: string;
	content?: unknown;
}

interface OpenAIChatCompletionsRequest {
	model?: string;
	messages?: OpenAIChatMessage[];
	stream?: boolean;
	max_tokens?: number;
	tools?: unknown;
}

interface OpenAICompletionsRequest {
	model?: string;
	prompt?: string;
	stream?: boolean;
	max_tokens?: number;
}

interface OllamaChatMessage {
	role?: string;
	content?: unknown;
}

interface OllamaChatRequest {
	model?: string;
	messages?: OllamaChatMessage[];
	stream?: boolean;
}

interface OllamaGenerateRequest {
	model?: string;
	prompt?: string;
	system?: string;
	stream?: boolean;
}

interface SseEventPayload {
	type?: string;
	response?: unknown;
	delta?: string;
	text?: string;
	part?: { type?: string; text?: string };
}

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 11434;

const SUPPORTED_MODELS = [
	"gpt-5.2-codex",
	"gpt-5.1-codex-max",
	"gpt-5.1-codex",
	"gpt-5.1-codex-mini",
	"gpt-5.2",
	"gpt-5.1",
];

function writeJson(
	res: http.ServerResponse,
	status: number,
	body: Record<string, unknown>,
): void {
	res.statusCode = status;
	res.setHeader("content-type", "application/json; charset=utf-8");
	res.end(JSON.stringify(body));
}

function parseBearerToken(authHeader: string | undefined): string | null {
	if (!authHeader) return null;
	const trimmed = authHeader.trim();
	if (!trimmed.toLowerCase().startsWith("bearer ")) return null;
	const token = trimmed.slice(7).trim();
	return token || null;
}

function requireApiKey(
	req: http.IncomingMessage,
	res: http.ServerResponse,
	apiKey: string | undefined,
): boolean {
	if (!apiKey) return true;
	const incoming = parseBearerToken(
		typeof req.headers.authorization === "string"
			? req.headers.authorization
			: undefined,
	);
	if (incoming === apiKey) return true;

	writeJson(res, 401, {
		error: {
			message: "Unauthorized",
			type: "invalid_request_error",
		},
	});
	return false;
}

async function readRawBody(req: http.IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) {
		chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
	}
	return Buffer.concat(chunks).toString("utf-8");
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
	const raw = (await readRawBody(req)).trim();
	return raw ? JSON.parse(raw) : {};
}

function mapRole(role: string | undefined): "developer" | "user" | "assistant" {
	if (role === "system" || role === "developer") return "developer";
	if (role === "assistant") return "assistant";
	return "user";
}

function normalizeContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return String(content ?? "");
	return content
		.map((part) => {
			if (typeof part === "string") return part;
			if (
				part &&
				typeof part === "object" &&
				typeof (part as { text?: unknown }).text === "string"
			) {
				return (part as { text: string }).text;
			}
			return "";
		})
		.filter(Boolean)
		.join("\n");
}

function messagesToInput(messages: OpenAIChatMessage[] | undefined): InputItem[] {
	if (!Array.isArray(messages)) return [];
	return messages.map((message) => ({
		type: "message",
		role: mapRole(message.role),
		content: normalizeContent(message.content),
	}));
}

function normalizeOpenAiToolsForResponses(tools: unknown): unknown {
	if (!Array.isArray(tools)) return tools;

	return tools.map((tool) => {
		if (!tool || typeof tool !== "object") return tool;
		const item = tool as Record<string, unknown>;

		// Already in Responses-style shape.
		if (typeof item.name === "string") {
			return tool;
		}

		// Chat Completions style:
		// { type: "function", function: { name, description, parameters, strict? } }
		if (
			item.type === "function" &&
			item.function &&
			typeof item.function === "object"
		) {
			const fn = item.function as Record<string, unknown>;
			if (typeof fn.name !== "string") {
				return tool;
			}

			const mapped: Record<string, unknown> = {
				type: "function",
				name: fn.name,
			};

			if (typeof fn.description === "string") {
				mapped.description = fn.description;
			}
			if (fn.parameters !== undefined) {
				mapped.parameters = fn.parameters;
			}
			if (typeof fn.strict === "boolean") {
				mapped.strict = fn.strict;
			}

			return mapped;
		}

		return tool;
	});
}

function generateToInput(body: OllamaGenerateRequest): InputItem[] {
	const input: InputItem[] = [];
	if (typeof body.system === "string" && body.system.trim()) {
		input.push({ type: "message", role: "developer", content: body.system });
	}
	if (typeof body.prompt === "string" && body.prompt.trim()) {
		input.push({ type: "message", role: "user", content: body.prompt });
	}
	return input;
}

function extractOutputText(value: unknown): string {
	if (!value || typeof value !== "object") return "";
	const body = value as Record<string, unknown>;

	if (typeof body.output_text === "string") return body.output_text;

	const output = body.output;
	if (Array.isArray(output)) {
		const texts: string[] = [];
		for (const item of output) {
			if (!item || typeof item !== "object") continue;
			const message = item as Record<string, unknown>;
			if (typeof message.content === "string") {
				texts.push(message.content);
				continue;
			}
			if (Array.isArray(message.content)) {
				for (const part of message.content) {
					if (!part || typeof part !== "object") continue;
					const p = part as Record<string, unknown>;
					if (typeof p.text === "string") {
						texts.push(p.text);
					}
				}
			}
		}
		return texts.join("");
	}

	return "";
}

function extractDelta(payload: SseEventPayload): string {
	const type = (payload.type || "").toLowerCase();
	if (!type.includes("delta")) return "";
	if (typeof payload.delta === "string") return payload.delta;
	if (typeof payload.text === "string") return payload.text;
	return "";
}

async function forwardUpstreamResponse(
	upstream: Response,
	res: http.ServerResponse,
): Promise<void> {
	res.statusCode = upstream.status;
	res.statusMessage = upstream.statusText;
	for (const [key, value] of upstream.headers.entries()) {
		if (key.toLowerCase() === "transfer-encoding") continue;
		res.setHeader(key, value);
	}

	if (!upstream.body) {
		res.end();
		return;
	}

	const reader = upstream.body.getReader();
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		res.write(Buffer.from(value));
	}
	res.end();
}

async function streamResponsesToChatCompletions(
	upstream: Response,
	res: http.ServerResponse,
	model: string,
	id: string,
): Promise<void> {
	if (!upstream.body) {
		writeJson(res, 502, { error: "Upstream response has no body" });
		return;
	}

	res.statusCode = 200;
	res.setHeader("content-type", "text/event-stream; charset=utf-8");
	res.setHeader("cache-control", "no-cache");

	const reader = upstream.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let sentDelta = false;
	const created = Math.floor(Date.now() / 1000);

	const writeChunk = (delta: string, finishReason: string | null = null) => {
		const chunk = {
			id,
			object: "chat.completion.chunk",
			created,
			model,
			choices: [
				{
					index: 0,
					delta: delta ? { content: delta } : {},
					finish_reason: finishReason,
				},
			],
		};
		res.write(`data: ${JSON.stringify(chunk)}\n\n`);
	};

	const writeDone = () => {
		res.write("data: [DONE]\n\n");
		res.end();
	};

	while (true) {
		const { done, value } = await reader.read();
		if (done) break;

		buffer += decoder.decode(value, { stream: true });
		let newlineIndex = buffer.indexOf("\n");
		while (newlineIndex >= 0) {
			const line = buffer.slice(0, newlineIndex).trim();
			buffer = buffer.slice(newlineIndex + 1);

			if (!line.startsWith("data: ")) {
				newlineIndex = buffer.indexOf("\n");
				continue;
			}

			const payloadText = line.slice(6).trim();
			if (!payloadText || payloadText === "[DONE]") {
				newlineIndex = buffer.indexOf("\n");
				continue;
			}

			try {
				const payload = JSON.parse(payloadText) as SseEventPayload;
				const delta = extractDelta(payload);
				if (delta) {
					writeChunk(delta, null);
					sentDelta = true;
				}

				if (
					payload.type === "response.done" ||
					payload.type === "response.completed"
				) {
					if (!sentDelta && payload.response) {
						const finalText = extractOutputText(payload.response);
						if (finalText) {
							writeChunk(finalText, null);
						}
					}
					writeChunk("", "stop");
					writeDone();
					return;
				}
			} catch {
				// Ignore malformed event chunks.
			}

			newlineIndex = buffer.indexOf("\n");
		}
	}

	writeChunk("", "stop");
	writeDone();
}

function buildModelTag(name: string): Record<string, unknown> {
	const now = new Date().toISOString();
	return {
		name,
		model: name,
		modified_at: now,
		size: 0,
		digest: `sha256:${Buffer.from(name).toString("hex").padEnd(64, "0").slice(0, 64)}`,
		details: {
			family: "gpt-5",
			format: "api",
			parameter_size: "unknown",
			quantization_level: "unknown",
		},
	};
}

function buildOpenAiModel(name: string): Record<string, unknown> {
	return {
		id: name,
		object: "model",
		created: Math.floor(Date.now() / 1000),
		owned_by: "openai",
	};
}

async function handleOpenAiResponses(
	client: CodexClient,
	req: http.IncomingMessage,
	res: http.ServerResponse,
): Promise<void> {
	const rawBody = await readRawBody(req);
	const upstream = await client.fetch("/responses", {
		method: "POST",
		headers: { "content-type": req.headers["content-type"] || "application/json" },
		body: rawBody,
	});
	await forwardUpstreamResponse(upstream, res);
}

async function handleOpenAiChatCompletions(
	client: CodexClient,
	body: unknown,
	res: http.ServerResponse,
): Promise<void> {
	const request = (body ?? {}) as OpenAIChatCompletionsRequest;
	const model = request.model || "gpt-5.1";
	const stream = request.stream === true;
	const id = `chatcmpl_${Math.random().toString(36).slice(2, 11)}`;

	const codexBody = {
		model,
		stream,
		input: messagesToInput(request.messages),
		tools: normalizeOpenAiToolsForResponses(request.tools),
		max_output_tokens: request.max_tokens,
	};

	const upstream = await client.fetch("/responses", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(codexBody),
	});

	if (!upstream.ok) {
		const errorText = await upstream.text();
		writeJson(res, upstream.status, { error: errorText || upstream.statusText });
		return;
	}

	if (stream) {
		await streamResponsesToChatCompletions(upstream, res, model, id);
		return;
	}

	const result = await upstream.json();
	writeJson(res, 200, {
		id,
		object: "chat.completion",
		created: Math.floor(Date.now() / 1000),
		model,
		choices: [
			{
				index: 0,
				message: {
					role: "assistant",
					content: extractOutputText(result),
				},
				finish_reason: "stop",
			},
		],
	});
}

async function handleOpenAiCompletions(
	client: CodexClient,
	body: unknown,
	res: http.ServerResponse,
): Promise<void> {
	const request = (body ?? {}) as OpenAICompletionsRequest;
	const model = request.model || "gpt-5.1";
	const stream = request.stream === true;
	const id = `cmpl_${Math.random().toString(36).slice(2, 11)}`;
	const prompt = typeof request.prompt === "string" ? request.prompt : "";

	const upstream = await client.fetch("/responses", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			model,
			stream,
			input: [
				{
					type: "message",
					role: "user",
					content: prompt,
				},
			],
			max_output_tokens: request.max_tokens,
		}),
	});

	if (!upstream.ok) {
		const errorText = await upstream.text();
		writeJson(res, upstream.status, { error: errorText || upstream.statusText });
		return;
	}

	if (stream) {
		await forwardUpstreamResponse(upstream, res);
		return;
	}

	const result = await upstream.json();
	writeJson(res, 200, {
		id,
		object: "text_completion",
		created: Math.floor(Date.now() / 1000),
		model,
		choices: [
			{
				text: extractOutputText(result),
				index: 0,
				logprobs: null,
				finish_reason: "stop",
			},
		],
	});
}

async function streamResponsesToOllama(
	upstream: Response,
	res: http.ServerResponse,
	model: string,
	mode: "chat" | "generate",
): Promise<void> {
	if (!upstream.body) {
		writeJson(res, 502, { error: "Upstream response has no body" });
		return;
	}

	res.statusCode = 200;
	res.setHeader("content-type", "application/x-ndjson");
	res.setHeader("cache-control", "no-cache");

	const reader = upstream.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	const createdAt = new Date().toISOString();

	const writeDelta = (delta: string) => {
		if (!delta) return;
		if (mode === "chat") {
			res.write(
				`${JSON.stringify({
					model,
					created_at: createdAt,
					message: { role: "assistant", content: delta },
					done: false,
				})}\n`,
			);
			return;
		}
		res.write(
			`${JSON.stringify({
				model,
				created_at: createdAt,
				response: delta,
				done: false,
			})}\n`,
		);
	};

	const writeDone = () => {
		if (mode === "chat") {
			res.write(
				`${JSON.stringify({
					model,
					created_at: createdAt,
					message: { role: "assistant", content: "" },
					done: true,
					done_reason: "stop",
				})}\n`,
			);
		} else {
			res.write(
				`${JSON.stringify({
					model,
					created_at: createdAt,
					response: "",
					done: true,
					done_reason: "stop",
				})}\n`,
			);
		}
		res.end();
	};

	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });

		let newlineIndex = buffer.indexOf("\n");
		while (newlineIndex >= 0) {
			const line = buffer.slice(0, newlineIndex).trim();
			buffer = buffer.slice(newlineIndex + 1);

			if (line.startsWith("data: ")) {
				const payloadText = line.slice(6).trim();
				if (!payloadText || payloadText === "[DONE]") {
					newlineIndex = buffer.indexOf("\n");
					continue;
				}
				try {
					const payload = JSON.parse(payloadText) as SseEventPayload;
					writeDelta(extractDelta(payload));
					if (
						payload.type === "response.done" ||
						payload.type === "response.completed"
					) {
						writeDone();
						return;
					}
				} catch {}
			}

			newlineIndex = buffer.indexOf("\n");
		}
	}

	writeDone();
}

async function handleOllamaChat(
	client: CodexClient,
	body: unknown,
	res: http.ServerResponse,
): Promise<void> {
	const request = (body ?? {}) as OllamaChatRequest;
	const stream = request.stream !== false;
	const model = request.model || "gpt-5.1";

	const upstream = await client.fetch("/responses", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			model,
			stream,
			input: messagesToInput(request.messages),
		}),
	});

	if (!upstream.ok) {
		const errorText = await upstream.text();
		writeJson(res, upstream.status, { error: errorText || upstream.statusText });
		return;
	}

	if (stream) {
		await streamResponsesToOllama(upstream, res, model, "chat");
		return;
	}

	const result = await upstream.json();
	writeJson(res, 200, {
		model,
		created_at: new Date().toISOString(),
		message: { role: "assistant", content: extractOutputText(result) },
		done: true,
		done_reason: "stop",
	});
}

async function handleOllamaGenerate(
	client: CodexClient,
	body: unknown,
	res: http.ServerResponse,
): Promise<void> {
	const request = (body ?? {}) as OllamaGenerateRequest;
	const stream = request.stream !== false;
	const model = request.model || "gpt-5.1";

	const upstream = await client.fetch("/responses", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			model,
			stream,
			input: generateToInput(request),
		}),
	});

	if (!upstream.ok) {
		const errorText = await upstream.text();
		writeJson(res, upstream.status, { error: errorText || upstream.statusText });
		return;
	}

	if (stream) {
		await streamResponsesToOllama(upstream, res, model, "generate");
		return;
	}

	const result = await upstream.json();
	writeJson(res, 200, {
		model,
		created_at: new Date().toISOString(),
		response: extractOutputText(result),
		done: true,
		done_reason: "stop",
	});
}

export async function startLocalApiServer({
	client,
	host = DEFAULT_HOST,
	port = DEFAULT_PORT,
	apiKey,
}: LocalApiServerOptions): Promise<http.Server> {
	const server = http.createServer(async (req, res) => {
		try {
			const method = req.method ?? "GET";
			const url = new URL(req.url ?? "/", `http://${host}:${port}`);

			if (method === "GET" && url.pathname === "/health") {
				writeJson(res, 200, { ok: true });
				return;
			}

			if (!requireApiKey(req, res, apiKey)) {
				return;
			}

			if (method === "GET" && url.pathname === "/v1/models") {
				writeJson(res, 200, {
					object: "list",
					data: SUPPORTED_MODELS.map(buildOpenAiModel),
				});
				return;
			}

			if (method === "POST" && url.pathname === "/v1/responses") {
				await handleOpenAiResponses(client, req, res);
				return;
			}

			if (method === "POST" && url.pathname === "/v1/chat/completions") {
				const body = await readJsonBody(req);
				await handleOpenAiChatCompletions(client, body, res);
				return;
			}

			if (method === "POST" && url.pathname === "/v1/completions") {
				const body = await readJsonBody(req);
				await handleOpenAiCompletions(client, body, res);
				return;
			}

			if (method === "GET" && url.pathname === "/api/version") {
				writeJson(res, 200, { version: "0.1.0-codex-proxy" });
				return;
			}

			if (method === "GET" && url.pathname === "/api/tags") {
				writeJson(res, 200, { models: SUPPORTED_MODELS.map(buildModelTag) });
				return;
			}

			if (method === "POST" && url.pathname === "/api/chat") {
				const body = await readJsonBody(req);
				await handleOllamaChat(client, body, res);
				return;
			}

			if (method === "POST" && url.pathname === "/api/generate") {
				const body = await readJsonBody(req);
				await handleOllamaGenerate(client, body, res);
				return;
			}

			writeJson(res, 404, { error: "Not found" });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const status = message.includes("OAuth auth not found") ? 401 : 500;
			writeJson(res, status, {
				error: message,
			});
		}
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, host, () => resolve());
	});

	return server;
}

import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import {
	createAuthorizationFlow,
	decodeJWT,
	exchangeAuthorizationCode,
	parseAuthorizationInput,
	REDIRECT_URI,
} from "../auth/auth.js";
import { openBrowserUrl } from "../auth/browser.js";
import { startLocalOAuthServer } from "../auth/server.js";
import {
	AUTH_LABELS,
	CODEX_BASE_URL,
	ERROR_MESSAGES,
	JWT_CLAIM_PATH,
	LOG_STAGES,
} from "../constants.js";
import { logRequest } from "../logger.js";
import {
	createCodexHeaders,
	extractRequestUrl,
	handleErrorResponse,
	handleSuccessResponse,
	refreshAndUpdateToken,
	rewriteUrlForCodex,
	shouldRefreshToken,
	transformRequestForCodex,
} from "../request/fetch-helpers.js";
import type { Auth, OAuthAuth, TokenSuccess, UserConfig } from "../types.js";
import { startLocalApiServer } from "./server.js";

export const DEFAULT_AUTH_FILE = join(
	homedir(),
	".openai-codex-auth",
	"auth",
	"openai.json",
);

export interface AuthStore {
	getAuth(): Promise<Auth | null>;
	setAuth(auth: OAuthAuth): Promise<void>;
}

export class FileAuthStore implements AuthStore {
	constructor(private readonly authFilePath = DEFAULT_AUTH_FILE) {}

	async getAuth(): Promise<Auth | null> {
		try {
			await access(this.authFilePath);
		} catch {
			return null;
		}

		try {
			const raw = await readFile(this.authFilePath, "utf-8");
			const parsed = JSON.parse(raw) as Partial<Auth>;

			if (
				parsed?.type === "oauth" &&
				typeof parsed.access === "string" &&
				typeof parsed.refresh === "string" &&
				typeof parsed.expires === "number"
			) {
				return {
					type: "oauth",
					access: parsed.access,
					refresh: parsed.refresh,
					expires: parsed.expires,
				};
			}

			if (parsed?.type === "api" && typeof parsed.key === "string") {
				return { type: "api", key: parsed.key };
			}

			return null;
		} catch {
			return null;
		}
	}

	async setAuth(auth: OAuthAuth): Promise<void> {
		await mkdir(dirname(this.authFilePath), { recursive: true });
		await writeFile(this.authFilePath, JSON.stringify(auth, null, 2), "utf-8");
	}

	get path(): string {
		return this.authFilePath;
	}
}

export interface CodexClientOptions {
	authStore?: AuthStore;
	authFilePath?: string;
	userConfig?: Partial<UserConfig>;
	baseURL?: string;
}

export interface LoginOptions {
	manual?: boolean;
}

export interface CodexClient {
	login(options?: LoginOptions): Promise<OAuthAuth>;
	getAuth(): Promise<Auth | null>;
	fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

function normalizeUserConfig(userConfig?: Partial<UserConfig>): UserConfig {
	return {
		global: userConfig?.global ?? {},
		models: userConfig?.models ?? {},
	};
}

function withBaseUrl(baseURL: string, raw: string): string {
	if (/^https?:\/\//i.test(raw)) return raw;
	if (raw.startsWith("/")) return `${baseURL}${raw}`;
	return `${baseURL}/${raw}`;
}

async function prompt(question: string): Promise<string> {
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	try {
		return await rl.question(question);
	} finally {
		rl.close();
	}
}

function ensureOAuthAuth(auth: Auth | null): OAuthAuth {
	if (!auth || auth.type !== "oauth") {
		throw new Error("OAuth auth not found. Run `node dist/main.js login` first.");
	}
	return auth;
}

function getAccountId(accessToken: string): string {
	const decoded = decodeJWT(accessToken);
	const accountId = decoded?.[JWT_CLAIM_PATH]?.chatgpt_account_id;
	if (!accountId) {
		throw new Error(ERROR_MESSAGES.NO_ACCOUNT_ID);
	}
	return accountId;
}

function toOAuthAuth(tokens: TokenSuccess): OAuthAuth {
	return {
		type: "oauth",
		access: tokens.access,
		refresh: tokens.refresh,
		expires: tokens.expires,
	};
}

export function createCodexClient(options: CodexClientOptions = {}): CodexClient {
	const authStore =
		options.authStore ?? new FileAuthStore(options.authFilePath ?? DEFAULT_AUTH_FILE);
	const baseURL = options.baseURL ?? CODEX_BASE_URL;
	const userConfig = normalizeUserConfig(options.userConfig);

	async function login({ manual = false }: LoginOptions = {}): Promise<OAuthAuth> {
		const { pkce, state, url } = await createAuthorizationFlow();

		const doManualFlow = async (): Promise<OAuthAuth> => {
			console.log(`${AUTH_LABELS.INSTRUCTIONS_MANUAL}\n`);
			console.log(url);
			const input = await prompt("\nPaste callback URL/code: ");
			const parsed = parseAuthorizationInput(input);

			if (!parsed.code) {
				throw new Error("Authorization code not found in input.");
			}
			if (parsed.state && parsed.state !== state) {
				throw new Error("OAuth state mismatch.");
			}

			const tokens = await exchangeAuthorizationCode(
				parsed.code,
				pkce.verifier,
				REDIRECT_URI,
			);
			if (tokens.type !== "success") {
				throw new Error("OAuth token exchange failed.");
			}
			const oauthAuth = toOAuthAuth(tokens);
			await authStore.setAuth(oauthAuth);
			return oauthAuth;
		};

		if (manual) return doManualFlow();

		const serverInfo = await startLocalOAuthServer({ state });
		const opened = openBrowserUrl(url);

		if (!serverInfo.ready || !opened) {
			serverInfo.close();
			return doManualFlow();
		}

		console.log(`${AUTH_LABELS.INSTRUCTIONS}\n`);
		console.log(url);

		const result = await serverInfo.waitForCode(state);
		serverInfo.close();
		if (!result?.code) return doManualFlow();

		const tokens = await exchangeAuthorizationCode(
			result.code,
			pkce.verifier,
			REDIRECT_URI,
		);
		if (tokens.type !== "success") {
			throw new Error("OAuth token exchange failed.");
		}
		const oauthAuth = toOAuthAuth(tokens);
		await authStore.setAuth(oauthAuth);
		return oauthAuth;
	}

	async function fetchWithCodex(
		input: Request | string | URL,
		init?: RequestInit,
	): Promise<Response> {
		let currentAuth = ensureOAuthAuth(await authStore.getAuth());
		if (shouldRefreshToken(currentAuth)) {
			currentAuth = ensureOAuthAuth(
				await refreshAndUpdateToken(currentAuth, async (updated) => {
					await authStore.setAuth(updated);
				}),
			);
		}

		const originalUrl = extractRequestUrl(input);
		const url = rewriteUrlForCodex(withBaseUrl(baseURL, originalUrl));
		const accountId = getAccountId(currentAuth.access);

		let isStreaming = false;
		if (typeof init?.body === "string") {
			try {
				const originalBody = JSON.parse(init.body) as { stream?: boolean };
				isStreaming = originalBody.stream === true;
			} catch {}
		}

		const transformation = await transformRequestForCodex(init, url, userConfig);
		const requestInit = transformation?.updatedInit ?? init;
		const headers = createCodexHeaders(requestInit, accountId, currentAuth.access, {
			model: transformation?.body.model,
			promptCacheKey: (transformation?.body as { prompt_cache_key?: string })
				?.prompt_cache_key,
		});

		const response = await fetch(url, {
			...requestInit,
			headers,
		});

		logRequest(LOG_STAGES.RESPONSE, {
			status: response.status,
			ok: response.ok,
			statusText: response.statusText,
			headers: Object.fromEntries(response.headers.entries()),
		});

		if (!response.ok) {
			return await handleErrorResponse(response);
		}
		return await handleSuccessResponse(response, isStreaming);
	}

	return {
		login,
		getAuth: () => authStore.getAuth(),
		fetch: fetchWithCodex,
	};
}

async function parseBodyArg(bodyArg: string | undefined): Promise<string | undefined> {
	if (!bodyArg) return undefined;
	if (!bodyArg.startsWith("@")) return bodyArg;
	return await readFile(bodyArg.slice(1), "utf-8");
}

function printHelp(): void {
	console.log(`Usage:
  node dist/main.js [serve] [--host <host>] [--port <port>] [--api-key <token>]
  node dist/main.js login [--manual]
  node dist/main.js fetch --url <url> [--method <METHOD>] [--body <json-or-@file>]

Examples:
  node dist/main.js
  node dist/main.js serve --host 127.0.0.1 --port 11434
  node dist/main.js serve --api-key secret123
  node dist/main.js login
  node dist/main.js fetch --url /responses --body @request.json

Server contracts:
  OpenAI: POST /v1/responses, POST /v1/chat/completions, POST /v1/completions, GET /v1/models
  Ollama-compatible: POST /api/chat, POST /api/generate, GET /api/tags

Environment:
  CODEX_PROXY_HOST, CODEX_PROXY_PORT, CODEX_PROXY_API_KEY
`);
}

export async function runCli(args: string[]): Promise<void> {
	if (args.includes("--help") || args.includes("-h") || args[0] === "help") {
		printHelp();
		return;
	}

	const first = args[0];
	const command =
		!first || first.startsWith("--") ? "serve" : first.toLowerCase();
	const commandArgs = !first || first.startsWith("--") ? args : args.slice(1);
	const client = createCodexClient();

	if (command === "login") {
		const manual = commandArgs.includes("--manual");
		await client.login({ manual });
		console.log(`OAuth login completed. Token saved to ${DEFAULT_AUTH_FILE}`);
		return;
	}

	if (command === "serve") {
		let host = process.env.CODEX_PROXY_HOST || "127.0.0.1";
		let port = Number.parseInt(process.env.CODEX_PROXY_PORT || "11434", 10);
		let apiKey = process.env.CODEX_PROXY_API_KEY || "";

		for (let i = 0; i < commandArgs.length; i++) {
			const token = commandArgs[i];
			if (token === "--host") {
				host = commandArgs[++i] ?? host;
				continue;
			}
			if (token === "--port") {
				port = Number.parseInt(commandArgs[++i] ?? `${port}`, 10);
				continue;
			}
			if (token === "--api-key") {
				apiKey = commandArgs[++i] ?? apiKey;
			}
		}

		if (!Number.isFinite(port) || port <= 0) {
			throw new Error("Invalid --port value");
		}

		await startLocalApiServer({
			client,
			host,
			port,
			apiKey: apiKey || undefined,
		});
		console.log(`Codex local API server running at http://${host}:${port}`);
		console.log(
			"OpenAI endpoints: POST /v1/responses, POST /v1/chat/completions, POST /v1/completions, GET /v1/models",
		);
		console.log(
			"Ollama-compatible endpoints: POST /api/chat, POST /api/generate, GET /api/tags",
		);
		if (apiKey) {
			console.log("API auth enabled (Bearer token required).");
		}
		await new Promise(() => {});
	}

	if (command === "fetch") {
		let url = "";
		let method = "POST";
		let bodyArg: string | undefined;

		for (let i = 0; i < commandArgs.length; i++) {
			const token = commandArgs[i];
			if (token === "--url") {
				url = commandArgs[++i] ?? "";
				continue;
			}
			if (token === "--method") {
				method = (commandArgs[++i] ?? "POST").toUpperCase();
				continue;
			}
			if (token === "--body") {
				bodyArg = commandArgs[++i];
			}
		}

		if (!url) {
			throw new Error("Missing --url for fetch command.");
		}

		const body = await parseBodyArg(bodyArg);
		const headers = new Headers();
		if (body) headers.set("content-type", "application/json");

		const response = await client.fetch(url, {
			method,
			body,
			headers,
		});
		process.stdout.write(await response.text());
		return;
	}

	throw new Error(`Unknown command: ${command}`);
}

export default createCodexClient;

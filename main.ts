#!/usr/bin/env node

import { runCli } from "./lib/runtime/client.js";

runCli(process.argv.slice(2)).catch((error) => {
	const message = error instanceof Error ? error.message : String(error);
	console.error(`[openai-codex] ${message}`);
	if (process.env.CODEX_PROXY_DEBUG === "1" && error instanceof Error && error.stack) {
		console.error(error.stack);
	}
	process.exitCode = 1;
});

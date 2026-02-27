import { describe, it, expect } from "vitest";
import {
	filterInput,
	getModelConfig,
	normalizeModel,
	transformRequestBody,
} from "../lib/request/request-transformer.js";
import type { InputItem, RequestBody, UserConfig } from "../lib/types.js";

describe("Request Transformer Module", () => {
	describe("normalizeModel", () => {
		it("normalizes legacy GPT-5 codex ids", () => {
			expect(normalizeModel("gpt-5-codex")).toBe("gpt-5.1-codex");
			expect(normalizeModel("openai/gpt-5-codex-low")).toBe("gpt-5.1-codex");
		});

		it("normalizes gpt-5.2 codex family", () => {
			expect(normalizeModel("gpt-5.2-codex-high")).toBe("gpt-5.2-codex");
		});

		it("falls back to gpt-5.1 for unknown models", () => {
			expect(normalizeModel("unknown-model")).toBe("gpt-5.1");
			expect(normalizeModel(undefined)).toBe("gpt-5.1");
		});
	});

	describe("getModelConfig", () => {
		it("merges global and model options", () => {
			const userConfig: UserConfig = {
				global: { textVerbosity: "medium", reasoningEffort: "low" },
				models: {
					"gpt-5-codex-high": {
						options: { reasoningEffort: "high" },
					},
				},
			};

			const cfg = getModelConfig("gpt-5-codex-high", userConfig);
			expect(cfg.textVerbosity).toBe("medium");
			expect(cfg.reasoningEffort).toBe("high");
		});
	});

	describe("filterInput", () => {
		it("drops item_reference and strips ids", () => {
			const input: InputItem[] = [
				{ id: "a", type: "message", role: "user", content: "hello" },
				{ type: "item_reference", role: "assistant", id: "ref-1" },
			];

			const filtered = filterInput(input)!;
			expect(filtered).toHaveLength(1);
			expect(filtered[0].id).toBeUndefined();
			expect(filtered[0].type).toBe("message");
		});
	});

	describe("transformRequestBody", () => {
		it("applies required codex fields and model normalization", async () => {
			const body: RequestBody = {
				model: "gpt-5-codex-low",
				input: [{ id: "m1", type: "message", role: "user", content: "hi" }],
			};

			const result = await transformRequestBody(
				body,
				"system instructions",
				{ global: {}, models: {} },
			);

			expect(result.model).toBe("gpt-5.1-codex");
			expect(result.store).toBe(false);
			expect(result.stream).toBe(true);
			expect(result.instructions).toBe("system instructions");
			expect(result.input?.[0].id).toBeUndefined();
		});

		it("keeps host-provided prompt_cache_key", async () => {
			const body: RequestBody = {
				model: "gpt-5.1",
				prompt_cache_key: "session-123",
			};

			const result = await transformRequestBody(
				body,
				"instructions",
				{ global: {}, models: {} },
			);
			expect(result.prompt_cache_key).toBe("session-123");
		});

		it("defaults text verbosity and include", async () => {
			const body: RequestBody = { model: "gpt-5.1" };
			const result = await transformRequestBody(
				body,
				"instructions",
				{ global: {}, models: {} },
			);

			expect(result.text?.verbosity).toBe("medium");
			expect(result.include).toContain("reasoning.encrypted_content");
		});

		it("normalizes orphaned tool outputs into assistant messages", async () => {
			const body: RequestBody = {
				model: "gpt-5.1-codex",
				input: [
					{
						type: "function_call_output",
						role: "assistant",
						call_id: "missing-call",
						output: "tool output",
					} as InputItem,
				],
			};

			const result = await transformRequestBody(
				body,
				"instructions",
				{ global: {}, models: {} },
			);
			expect(result.input?.[0].type).toBe("message");
			expect(result.input?.[0].role).toBe("assistant");
		});

		it("removes unsupported output token fields", async () => {
			const body: RequestBody = {
				model: "gpt-5.1",
				max_output_tokens: 300,
				max_completion_tokens: 400,
			};

			const result = await transformRequestBody(
				body,
				"instructions",
				{ global: {}, models: {} },
			);
			expect(result.max_output_tokens).toBeUndefined();
			expect(result.max_completion_tokens).toBeUndefined();
		});
	});
});

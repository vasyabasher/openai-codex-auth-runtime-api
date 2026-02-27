/**
 * Public module entrypoint.
 * Runtime implementation lives in `lib/runtime/client.ts`.
 */

export * from "./lib/runtime/client.js";

import { createCodexClient } from "./lib/runtime/client.js";

export default createCodexClient;

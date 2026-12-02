/** Every tool the connector offers. To add a tool file, import its list here and spread it in. */
import type { ToolDefinition } from "../registry";
import { coreTools } from "./core";

export const allTools: ToolDefinition[] = [...coreTools];

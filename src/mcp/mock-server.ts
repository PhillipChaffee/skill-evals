#!/usr/bin/env node
// The public command `skill-evals-mcp-mock <server> <directory> [case-json]`: the mock MCP server of a run, for a
// directory and a case file that a person wrote, so that it checks both before it serves.
import { readServer } from "./contracts.js";
import { start } from "./server.js";

start(readServer);

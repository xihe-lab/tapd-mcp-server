#!/usr/bin/env node

/**
 * TAPD MCP Server Entry Point
 *
 * This is the main entry point for the TAPD MCP server.
 * It initializes the server, registers all tools, and starts
 * the stdio transport for communication with MCP clients.
 */

import { runInit } from '../init.js';
import { start } from '../server.js';
import { allTools } from '@xihe-lab/tapd-core';

/**
 * Start the MCP server, or run the interactive setup wizard (`init` subcommand)
 */
async function main(): Promise<void> {
  try {
    // F18：argv[2] === 'init' 走交互式引导安装；无参数仍启动 stdio MCP server（向后兼容）
    if (process.argv[2] === 'init') {
      process.exitCode = await runInit();
      return;
    }
    await start(allTools);
    // Server is now running and listening for requests via stdio
  } catch (error) {
    console.error('Failed to start TAPD MCP server:', error);
    process.exit(1);
  }
}

// Start the server
main().catch((error) => {
  console.error('Failed to start TAPD MCP server:', error);
  process.exit(1);
});

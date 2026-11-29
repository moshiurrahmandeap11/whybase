import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerWhyBaseResources } from './resources.js';
import { registerWhyBaseTools } from './tools.js';

export function createWhyBaseServer(repoRoot: string): McpServer {
  const server = new McpServer({
    name: 'whybase',
    version: '0.1.0',
  });

  registerWhyBaseTools(server, repoRoot);
  registerWhyBaseResources(server, repoRoot);

  return server;
}

export async function startMcpStdioServer(repoRoot: string): Promise<void> {
  const server = createWhyBaseServer(repoRoot);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

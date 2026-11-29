import { Router, Request, Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { logJson } from './log.ts';
import { createSignalMcpServer } from './signalMcp.ts';

/**
 * Stateless Streamable HTTP MCP endpoint at /mcp/signal.
 * Unauthenticated, read-only Live Signal tools (L0 / A2A / L2).
 */
export function createSignalMcpHttpRouter(options: { appUrl: string }): Router {
  const router = Router();
  const appUrl = options.appUrl.replace(/\/$/, '');

  const handle = async (req: Request, res: Response) => {
    const server = createSignalMcpServer({
      appUrl,
      callMeta: { ua: String(req.get('user-agent') || '') },
    });

    try {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
    } catch (error) {
      logJson('error', 'Signal MCP HTTP handler failed', { error: String(error) });
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null,
        });
      }
    }
  };

  router.post('/', handle);
  router.get('/', (_req, res) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: 'Method not allowed. Use HTTP POST Streamable MCP to /mcp/signal.',
      },
      id: null,
    });
  });
  router.delete('/', (_req, res) => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed.' },
      id: null,
    });
  });

  return router;
}

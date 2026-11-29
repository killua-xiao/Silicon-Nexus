import { isMachineReadableProbe } from './machinePaths.ts';

/** Paths that must never fall through to the production SPA index.html. */
export function isSpaCatchAllExcluded(path: string): boolean {
  return (
    path === '/' ||
    path.startsWith('/wire') ||
    path.startsWith('/topic') ||
    path.startsWith('/entity') ||
    path.startsWith('/api') ||
    path === '/health' ||
    path === '/ready' ||
    path === '/openapi.yaml' ||
    path === '/openapi.json' ||
    path === '/agent.json' ||
    path === '/.well-known/agent.json' ||
    path === '/.well-known/agent-card.json' ||
    path === '/agent-card.json' ||
    path === '/.well-known/llms.txt' ||
    path === '/.well-known/mcp/server-card.json' ||
    path === '/.well-known/mcp/wire/server-card.json' ||
    path === '/.well-known/mcp/signal/server-card.json' ||
    path === '/.well-known/openapi.json' ||
    path === '/.well-known/openapi.yaml' ||
    path === '/robots.txt' ||
    path === '/llms.txt' ||
    path === '/sitemap.xml' ||
    path === '/geo-sitemap.xml' ||
    path === '/feed.json' ||
    path === '/feed.xml' ||
    path === '/signals.json' ||
    path === '/signals.xml' ||
    path === '/mcp' ||
    path.startsWith('/mcp/') ||
    isMachineReadableProbe(path)
  );
}

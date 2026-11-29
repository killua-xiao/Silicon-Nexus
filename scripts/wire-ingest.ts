/**
 * Ingest AI / frontier / silicon digests into Silicon News Wire (bilingual).
 *
 * Usage:
 *   npm run wire:ingest
 *   WIRE_INGEST_LIMIT=5 npm run wire:ingest
 *   npm run wire:ingest -- --dry-run --source=chipsandcheese
 *   npm run wire:ingest -- --dry-run --source=mcp-releases --limit=5
 */
import 'dotenv/config';
import { loadPreservedState, closeStore } from '../src/server/store.ts';
import {
  dryRunWireSource,
  ingestWireFeeds,
  WIRE_FEED_SOURCES,
} from '../src/server/wireIngest.ts';
import { logJson } from '../src/server/log.ts';

function parseArgs(argv: string[]) {
  let dryRun = false;
  let sourceId: string | undefined;
  let limit: number | undefined;
  for (const arg of argv) {
    if (arg === '--dry-run' || arg === '--dryrun') dryRun = true;
    else if (arg.startsWith('--source=')) sourceId = arg.slice('--source='.length).trim();
    else if (arg === '--source') {
      /* next token handled below */
    } else if (arg.startsWith('--limit=')) {
      limit = Number(arg.slice('--limit='.length));
    }
  }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--source' && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      sourceId = argv[i + 1].trim();
    }
    if (argv[i] === '--limit' && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      limit = Number(argv[i + 1]);
    }
  }
  return { dryRun, sourceId, limit };
}

function printDryRun(result: Awaited<ReturnType<typeof dryRunWireSource>>) {
  if (result.error && !result.name) {
    console.error(`[wire:ingest dry-run] ${result.error}`);
    console.error('Known source ids:');
    for (const s of WIRE_FEED_SOURCES) {
      console.error(`  ${s.id.padEnd(28)} ${s.tier}  ${s.defaultCategory}  ${s.name}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(
    `[wire:ingest dry-run] source=${result.sourceId} tier=${result.tier} ` +
      `topicFilter=${result.requireTopicFilter} githubReleases=${result.githubReleases}`
  );
  console.log(`  url=${result.url}`);
  console.log(
    `  fetched=${result.fetched} droppedPrerelease=${result.droppedPrerelease} ` +
      `shown_accepted=${result.accepted} shown_rejected=${result.rejected}`
  );
  if (result.error) {
    console.error(`  error=${result.error}`);
    process.exitCode = 1;
  }
  for (const [i, item] of result.items.entries()) {
    console.log('');
    console.log(`--- #${i + 1} ${item.accepted ? 'ACCEPT' : 'REJECT'} ---`);
    console.log(`title:    ${item.title}`);
    console.log(`tier:     ${item.tier}  category: ${item.category}`);
    console.log(`topic:    ${item.topicGate}${item.topicGateReason ? ` (${item.topicGateReason})` : ''}`);
    console.log(`safety:   ${item.safety}${item.safetyReason ? ` (${item.safetyReason})` : ''}`);
    console.log(`link:     ${item.link}`);
    console.log(`published:${item.published}`);
    console.log(`summary:  ${item.summary || '(empty)'}`);
  }
}

async function main() {
  const { dryRun, sourceId, limit } = parseArgs(process.argv.slice(2));

  if (dryRun) {
    if (!sourceId) {
      console.error('Usage: npm run wire:ingest -- --dry-run --source=<id> [--limit=N]');
      console.error('Example: npm run wire:ingest -- --dry-run --source=chipsandcheese');
      process.exit(1);
    }
    // Dry-run does not open/write the DB.
    const result = await dryRunWireSource({ sourceId, limit });
    printDryRun(result);
    return;
  }

  loadPreservedState();
  const perSource = Number(
    limit != null && Number.isFinite(limit) ? limit : process.env.WIRE_INGEST_LIMIT || 4
  );
  const sources = sourceId
    ? WIRE_FEED_SOURCES.filter((s) => s.id === sourceId)
    : undefined;
  if (sourceId && (!sources || sources.length === 0)) {
    console.error(`[wire:ingest] Unknown source id: ${sourceId}`);
    process.exit(1);
  }
  const { results, created, updated, scrubbed } = await ingestWireFeeds({
    perSource,
    sources,
  });
  logJson('info', 'Wire ingest complete', { created, updated, scrubbed, sources: results });
  console.log(`[wire:ingest] created=${created} updated=${updated} scrubbed=${scrubbed}`);
  closeStore();
}

main().catch((err) => {
  console.error(err);
  try {
    closeStore();
  } catch {
    /* ignore */
  }
  process.exit(1);
});

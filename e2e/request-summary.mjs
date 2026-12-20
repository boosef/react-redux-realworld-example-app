// Summarises the request log written by the browser flow tests (set
// E2E_REQUEST_LOG when running them) and exits non-zero if any request was
// blocked or failed its fixture check, or if no request was logged at all.
import fs from 'node:fs';

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error(`Request log not found: ${file}`);
  process.exit(1);
}

const entries = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
if (entries.length === 0) {
  console.error('The request log is empty.');
  process.exit(1);
}

const counts = {};
for (const entry of entries) {
  const key = `${new URL(entry.url).host}  ${entry.answeredBy}`;
  counts[key] = (counts[key] || 0) + 1;
}
console.log(`${entries.length} requests from ${new Set(entries.map(e => e.test)).size} tests`);
for (const [key, count] of Object.entries(counts).sort()) {
  console.log(`${String(count).padStart(6)}  ${key}`);
}

const bad = entries.filter(e => e.answeredBy === 'blocked' || e.problem);
if (bad.length) {
  console.error(`\n${bad.length} requests were blocked or did not match their fixture:`);
  for (const e of bad) {
    console.error(`  [${e.test}] ${e.method} ${e.url} ${e.problem || ''}`);
  }
  process.exit(1);
}
console.log('\nEvery request was answered by the local build, a local asset copy or the API fixtures.');

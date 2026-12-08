// Wipe local dev data (D1-equivalent SQLite + R2-equivalent folder) and stop there.
// The server re-seeds automatically on next start.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.DATA_DIR || path.resolve(__dirname, '..', 'data');
for (const f of ['goad.db', 'goad.db-wal', 'goad.db-shm']) {
  try { fs.unlinkSync(path.join(DATA, f)); console.log('removed', f); } catch {}
}
try { fs.rmSync(path.join(DATA, 'files'), { recursive: true, force: true }); console.log('removed files/'); } catch {}
console.log('Reset complete — start the server to re-seed demo data.');

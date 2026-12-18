// Run from the repository root using Node 22.19 and the tsx loader (see 验证记录.md).
// In-memory synthetic data only. No application files or network requests.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { registerHooks } from 'node:module';
import { drizzle } from '../../../apps/mobile/node_modules/drizzle-orm/expo-sqlite/driver.js';
import { migrateDatabase } from '../../../apps/mobile/src/db/migrations.ts';
import { readLocalSnapshot, changeLocalLedger, LedgerChangedError, readLedgerCounts } from '../../../apps/mobile/src/db/dataSafetyRepository.ts';
import { readTransactionsBetween, readLedgerSummary, readLedgerDays, readTransactionPage, readLegacyLedgerDates, searchTransactionPage } from '../../../apps/mobile/src/db/ledgerReadRepository.ts';
import { normalizeLedgerSearchFilters } from '../../../apps/mobile/src/features/search/ledgerSearch.ts';
import { previewImport, commitImport } from '../../../apps/mobile/src/features/ledgerImport/storage.ts';
import { resolveVoiceDraftEntries } from '../../../apps/mobile/src/features/voice/voiceMapping.ts';
import { localDateKey, monthRange } from '../../../apps/mobile/src/utils/date.ts';
import { buildBackupDocument, parseBackupText, buildMonthlyReview } from '../../../packages/domain/src/index.ts';
import { normalizeVoiceOccurredAt } from '../../../services/api/src/providers/voiceTime.ts';
import { colors } from '../../../apps/mobile/src/theme/tokens.ts';
import { buildRestoreConfirmation } from '../../../apps/mobile/src/features/dataSafety/dataSafetyMessages.ts';

process.env.TZ = 'Asia/Shanghai';
// The only native crypto call in these repositories is randomUUID.
const hooks = registerHooks({ resolve(specifier, context, next) {
  return specifier === 'expo-crypto' ? { url: 'node:crypto', shortCircuit: true } : next(specifier, context);
} });
const transactions = await import('../../../apps/mobile/src/db/transactionRepository.ts');
const categoriesModule = await import('../../../apps/mobile/src/db/categoryRepository.ts');
hooks.deregister();
const tx = transactions.default ?? transactions;
const categoryRepo = categoriesModule.default ?? categoriesModule;
const month = new Date(2026, 11, 1);
const range = monthRange(month);
const now = '2026-12-17T04:00:00.000Z';
async function ledger() {
  const sql = new DatabaseSync(':memory:');
  let reads = 0;
  let writes = 0;
  const client = {
    prepareSync(query) {
      const stmt = sql.prepare(query);
      return {
        executeForRawResultSync(params) {
          stmt.setReturnArrays(true);
          return { getAllSync: () => stmt.all(...params) };
        },
        executeSync(params) {
          const { changes, lastInsertRowid } = stmt.run(...params);
          return { changes, lastInsertRowId: lastInsertRowid };
        },
      };
    },
    execAsync: async s => sql.exec(s),
    runAsync: async (s, ...p) => { writes++; return sql.prepare(s).run(...p); },
    getFirstAsync: async (s, ...p) => sql.prepare(s).get(...p),
    getAllAsync: async (s, ...p) => { reads++; return sql.prepare(s).all(...p); },
    async withTransactionAsync(f) {
      sql.exec('BEGIN');
      try { await f(); sql.exec('COMMIT'); }
      catch (e) { sql.exec('ROLLBACK'); throw e; }
    },
    async withExclusiveTransactionAsync(f) { return client.withTransactionAsync(() => f(client)); },
  };
  await migrateDatabase(client);
  return { sql, client, db: { $client: client }, reads: () => reads, writes: () => writes };
}
const restoreLocalSnapshot = (db, data) => changeLocalLedger(db.$client, { kind: 'restore', data }, async () => true);
const backup = async db => buildBackupDocument({ data: await readLocalSnapshot(db), appVersion: 'audit', exportedAt: now });
const result = { node: process.version, timezone: process.env.TZ, dateProbe: {}, timing: {} };
const { sql, db, client, writes } = await ledger();
const sample = { row: 2, type: 'expense', amountMinor: 2000, occurredAt: now, note: 'test', category: '餐饮', subcategory: '', externalId: 'synthetic' };
await commitImport(db, [sample], 'sample-file', 'synthetic-source', [2]);
sql.prepare('UPDATE transactions SET deleted_at=?').run(now);
sql.prepare('INSERT INTO voice_batches VALUES (?,?,?,?,?,?)').run('batch', 'synthetic-voice', 1, '[]', now, now);
sql.prepare("INSERT INTO transactions(id,type,amount_minor,category_id,occurred_at,source,voice_batch_id,created_at,updated_at,deleted_at) VALUES ('test','expense',100,'expense-food',?,'voice','batch',?,?,?)").run(now, now, now, now);
const exportDoc = await backup(db);
const writeStart = writes();
await restoreLocalSnapshot(db, parseBackupText(JSON.stringify(exportDoc)).data);
result.deleted = {
  countedInBackup: exportDoc.counts.transactions,
  activeAfterRestore: (await readLedgerSummary(client, range)).count,
  retainsTranscript: exportDoc.data.voiceBatches.some(b => b.transcript === 'synthetic-voice'),
  importKeys: exportDoc.data.appSettings.filter(x => x.key.startsWith('ledger-import.')).length,
  restoreRunCalls: writes() - writeStart,
  reimportStatus: (await previewImport(db, [sample], 'sample-file', 'synthetic-source'))[0]?.status,
};

// Two equally valid date formats straddling the UTC boundary of a local month.
const source = await ledger();
const add = source.sql.prepare("INSERT INTO transactions(id,type,amount_minor,category_id,occurred_at,source,created_at,updated_at) VALUES (?,'expense',?,'expense-food',?,'manual',?,?)");
add.run('early', 500, '2026-12-01T00:10:00+08:00', now, now);
add.run('late', 900, '2026-11-30T23:30:00.000Z', now, now);
add.run('end', 2300, '2026-12-31T23:30:00+08:00', now, now);
const portable = parseBackupText(JSON.stringify(await backup(source.db)));
await restoreLocalSnapshot(db, portable.data);
const page = await readTransactionPage(client, range);
result.dateProbe.summary = await readLedgerSummary(client, range);
result.dateProbe.sortedChronologically = page.rows.every((row, i) => i === 0 || Date.parse(row.occurredAt) <= Date.parse(page.rows[i-1].occurredAt));
// Use the shared ledger query, then the same field mapping used by useMonthlyReview.
const orm = drizzle(client);
async function reviewOf(d) {
  const { startIso, endIso } = monthRange(d);
  const rows = await readTransactionsBetween(client, { startIso, endIso });
  try {
    return buildMonthlyReview({ month: localDateKey(d).slice(0,7), transactions: rows.map(t => ({
      id: t.id, type: t.type, amountMinor: t.amountMinor, categoryId: t.categoryId, categoryName: '餐饮',
      localDate: localDateKey(t.occurredAt), source: t.source,
    })) }).expenseMinor;
  } catch (error) { return error.message; }
}
result.dateProbe.reviewDecember = await reviewOf(month);
result.dateProbe.reviewJanuary = await reviewOf(new Date(2027, 0, 1));
assert.equal(result.dateProbe.summary.expenseMinor, 3700);
assert.equal(result.dateProbe.sortedChronologically, true);
assert.equal(result.dateProbe.reviewDecember, 3700);
assert.equal(result.dateProbe.reviewJanuary, 0);
// A new entry lands during the preview. The write guard must reject the stale decision.
const stale = await ledger();
let shownCount, prompt;
await assert.rejects(changeLocalLedger(stale.client, { kind: 'restore', data: portable.data }, async counts => {
  shownCount = counts.transactionCount;
  prompt = buildRestoreConfirmation(portable, counts);
  await commitImport(stale.db, [sample], 'intervening-file', 'synthetic-source', [2]);
  return true;
}), LedgerChangedError);
result.restoreWindow = { shownCount, prompt: prompt.message,
  after: (await readLedgerSummary(stale.client, range)).count,
  newRecordKept: stale.sql.prepare("SELECT count(*) AS n FROM transactions WHERE amount_minor=2000").get().n > 0 };
assert.equal(result.restoreWindow.newRecordKept, true);
stale.sql.close();
const transcript = '昨天午餐二十，十二月一号打车十元';
result.voiceDates = ['2026-12-16T04:00:00.000Z', '2026-12-01T04:00:00.000Z'].map(occurredAt =>
  normalizeVoiceOccurredAt({ transcript, occurredAt, entryCount: 2, nowIso: now, timezone: 'Asia/Shanghai' }));
categoryRepo.renameCategory(orm, 'expense-other', '杂项');
const cats = categoryRepo.listCategories(orm);
try { result.renamedFallback = resolveVoiceDraftEntries({ entries: [{ amountMinor: 500, type: 'expense' }], transcript: '测试' }, cats)[0].categoryId; }
catch (error) { result.renamedFallback = error.message; }
const food = tx.findTransaction(orm, 'early');
const pair = { requestId: 'local-synthetic', transcript: '合成样本', entries: [food, { ...food, amountMinor: 300 }] };
tx.createVoiceBatch(orm, pair);
result.voiceBatch = { countAfter: (await readLedgerSummary(client, range)).count };
try { tx.createVoiceBatch(orm, pair); } catch { result.voiceBatch.repeatRejected = true; }
result.voiceBatch.countAfterRepeat = (await readLedgerSummary(client, range)).count;
tx.softDeleteVoiceBatch(orm, pair.requestId);
result.voiceBatch.countAfterUndo = (await readLedgerSummary(client, range)).count;
categoryRepo.setCategoryArchived(orm, 'expense-food', true);
try { tx.updateTransaction(orm, 'early', { ...food, note: '仅改备注' }); result.archivedEdit = 'saved'; }
catch (error) { result.archivedEdit = error.message; }
sql.close();
source.sql.close();

function luminance(hex) {
  return hex.slice(1).match(/../g).map(v => parseInt(v, 16) / 255)
    .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((s,v,i) => s + [0.2126, 0.7152, 0.0722][i] * v, 0);
}
result.contrast = Object.fromEntries(['inkTertiary', 'inkSecondary', 'income', 'blushDeep'].map(k => [k,
  ['canvas', 'surface'].map(b => +((luminance(colors[b]) + .05) / (luminance(colors[k]) + .05)).toFixed(2))]));

async function measure(task, n = 21) {
  for (let i = 0; i < 3; i++) await task();
  const samples = [];
  for (let i = 0; i < n; i++) {
    const start = performance.now();
    await task();
    samples.push(performance.now() - start);
  }
  samples.sort((a,b) => a-b);
  return { n, p50: +samples[Math.floor(n/2)].toFixed(3), p95: +samples[Math.ceil(n * .95)-1].toFixed(3) };
}
for (const total of [10000,50000]) {
  const { sql, client, db, reads } = await ledger();
  const insert = sql.prepare("INSERT INTO transactions(id,type,amount_minor,category_id,occurred_at,note,source,created_at,updated_at) VALUES (?,'expense',2500,'expense-food',?,?,'manual',?,?)");
  sql.exec('BEGIN');
  for (let i=0; i<total; i++) {
    const when = new Date(Date.UTC(2026,11,15,0,0) - Math.floor(i/1000)*31*86400000 - i*1000).toISOString();
    insert.run(String(i), when, i%10 ? '普通记录' : '午餐☕', when, when);
  }
  sql.exec('COMMIT');
  const categories = new Map((await readLocalSnapshot(db)).categories.map(c => [c.id, c]));
  const home = async () => {
    const dates = await readLegacyLedgerDates(client);
    const p = await readTransactionPage(client, range, {}, dates);
    const s = await readLedgerSummary(client, range, dates);
    const days = await readLedgerDays(client, month, dates);
    assert.equal(p.rows.length, 60);
    assert.equal(s.count, 1000);
    assert.equal(days.reduce((sum,d) => sum + d.expenseMinor, 0), 2500000);
  };
  const search = query => async () => {
    const p = await searchTransactionPage(client, normalizeLedgerSearchFilters({ query }), categories);
    assert.equal(p.total, total/10);
    assert.equal(p.rows.length, 60);
  };
  const timing = result.timing[total] = {};
  timing.legacy = await measure(() => readLegacyLedgerDates(client));
  timing.home = await measure(home);
  for (const key of ['午餐','☕']) {
    const before = reads();
    await search(key)();
    const calls = reads() - before;
    timing[key] = { calls, ...await measure(search(key)) };
  }
  timing.fullCount = await measure(async () => {
    const snapshot = await readLocalSnapshot(db);
    assert.equal(snapshot.transactions.filter(t => !t.deletedAt).length, total);
    assert.equal(snapshot.categories.length, categories.size);
  });
  timing.sqlCount = await measure(async () => {
    const counts = await readLedgerCounts(client);
    assert.equal(counts.transactionCount, total);
    assert.equal(counts.categoryCount, categories.size);
  });
  const full = await backup(db);
  const serialized = JSON.stringify(full, null, 2);
  timing.jsonMiB = +(Buffer.byteLength(serialized)/1048576).toFixed(2);
  timing.categories = full.counts.categories;
  const restored = await ledger();
  const previousWrites = restored.writes();
  await restoreLocalSnapshot(restored.db, parseBackupText(serialized).data);
  timing.restoreRunCalls = restored.writes() - previousWrites;
  assert.equal((await readLedgerCounts(restored.client)).transactionCount, total);
  // Re-export through the same serializer. sqlite returns null-prototype row objects.
  timing.roundTripMatches = JSON.stringify(await backup(restored.db), null, 2) === serialized;
  assert.equal(timing.roundTripMatches, true);
  restored.sql.close();
  timing.validateAndFormat = await measure(() => JSON.stringify(buildBackupDocument(full), null, 2), 7);
  sql.close();
}
console.log(JSON.stringify(result, null, 2));

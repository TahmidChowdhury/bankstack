// Synthetic records only. Every write is rolled back; never use the app database.
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { PrismaService } = require('../dist/src/prisma/prisma.service');
const {
  FinancialTransactionsService,
} = require('../dist/src/financial-records/financial-records.transactions.service');

const url = new URL(process.env.DATABASE_URL || '');
assert.ok(
  decodeURIComponent(url.pathname).endsWith('_test'),
  'Transaction import tests require a dedicated *_test database.',
);
assert.equal(process.env.FINANCIAL_RECORDS_ENABLED, 'true');

const hash = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const quote = (identifier) => '"' + identifier.replaceAll('"', '""') + '"';
async function snapshot(db) {
  const tables = await db.$queryRawUnsafe(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name",
  );
  const result = {};
  for (const { table_name } of tables) {
    const rows = await db.$queryRawUnsafe(
      `SELECT row_to_json(t)::text AS row FROM ${quote(table_name)} t ORDER BY row_to_json(t)::text`,
    );
    result[table_name] = { count: rows.length, hash: hash(rows) };
  }
  return result;
}

function fixture(marker) {
  const checking = 'checking-' + marker;
  const savings = 'savings-' + marker;
  const card = 'card-' + marker;
  const row = (id, accountId, amount, date, fields = {}) => ({
    account_name: 'Synthetic account',
    item_id: 'synthetic-item-' + marker,
    account_id: accountId,
    transaction_id: id + '-' + marker,
    amount,
    iso_currency_code: 'USD',
    posted_datetime: date,
    datetime: date,
    date,
    name: 'Synthetic purchase',
    merchant_name: 'Synthetic merchant',
    pending: false,
    personal_finance_category_primary: 'dining_drinks',
    personal_finance_category_detailed: 'dining_drinks_restaurants',
    personal_finance_category_confidence_level: 'HIGH',
    normalized_amount: -amount,
    transfer_to_account_id: null,
    transfer_transaction_id: null,
    transfer_counterparty_entity_id: null,
    category: null,
    category_id: null,
    ...fields,
  });
  const rows = [
    row('salary', checking, -800.25, '2026-03-15', {
      name: 'Synthetic Industries Paycheck',
      merchant_name: 'Synthetic Industries',
      personal_finance_category_primary: 'income',
      personal_finance_category_detailed: 'income_salary',
    }),
    row('purchase', checking, 12.34, '2026-03-16', {
      datetime: '2026-03-15T23:45:00-04:00',
      posted_datetime: '2026-03-17T08:15:00Z',
    }),
    row('transfer-out', checking, 60, '2026-03-17', {
      personal_finance_category_primary: 'transfers',
      personal_finance_category_detailed: 'transfers_account_transfer_out',
      transfer_to_account_id: savings,
      transfer_transaction_id: 'transfer-in-' + marker,
    }),
    row('transfer-in', savings, -60, '2026-03-18', {
      personal_finance_category_primary: 'transfers',
      personal_finance_category_detailed: 'transfers_account_transfer_in',
      transfer_to_account_id: checking,
      transfer_transaction_id: 'transfer-out-' + marker,
    }),
    row('pending', card, 19.99, '2026-03-19', { pending: true }),
  ];
  const accounts = [
    [checking, 'Synthetic checking', 'checking', '1001'],
    [savings, 'Synthetic savings', 'savings', '1002'],
    [card, 'Synthetic card', 'credit', '1003'],
  ].map(([provider_account_id, name, type, last_four], index) => {
    const dates = rows
      .filter((r) => r.account_id === provider_account_id)
      .map((r) => r.date)
      .sort();
    return {
      stable_id: `synthetic-${index}-${marker}`,
      institution: 'Synthetic institution',
      name,
      last_four,
      provider_account_id,
      type,
      ledger_balance_usd: 100 + index,
      available_balance_usd: null,
      balance_date: '2026-03-20',
      source: 'Synthetic fixture',
      retrieved_on: '2026-03-20',
      transactions_in_export: dates.length,
      observed_transaction_range: {
        earliest: dates[0],
        latest: dates.at(-1),
      },
    };
  });
  return {
    checking,
    savings,
    card,
    data: {
      schema_version: '1.0',
      generated_at: '2026-03-20',
      timezone: 'America/New_York',
      currency: 'USD',
      accounts,
      transactions: {
        range_start: '2026-03-01',
        range_end: '2026-03-20',
        count: rows.length,
        provider_sign_convention: 'positive=outflow, negative=inflow',
        per_account_windows_only_not_guaranteed_continuous_coverage: true,
        rows,
      },
      coverage_gaps: [
        'Synthetic fixture coverage is intentionally unreviewed.',
      ],
    },
  };
}

const prisma = new PrismaService();
(async () => {
  const before = await snapshot(prisma);
  const readOnlyFixture = fixture(randomUUID());
  const readOnlyPreview = await new FinancialTransactionsService(
    prisma,
  ).preview({
    rawUTF8: JSON.stringify(readOnlyFixture.data),
    mappings: {
      [readOnlyFixture.checking]: { create: true },
      [readOnlyFixture.savings]: { create: true },
      [readOnlyFixture.card]: { create: true },
    },
  });
  assert.equal(readOnlyPreview.canApprove, true);
  assert.equal(readOnlyPreview.counts.sourceRows, 5);
  assert.deepEqual(
    await snapshot(prisma),
    before,
    'normal database READ ONLY preview preserves every table',
  );
  const rollback = new Error('ROLLBACK_SYNTHETIC_TRANSACTION_IMPORT');
  try {
    await prisma.$transaction(
      async (tx) => {
        const marker = randomUUID();
        const f = fixture(marker);
        const bank = await tx.account.create({
          data: {
            name: 'Synthetic checking ' + marker,
            institution: 'Synthetic institution',
            type: 'depository',
            subtype: 'checking',
            currentBalance: null,
          },
        });
        const card = await tx.account.create({
          data: {
            name: 'Synthetic card ' + marker,
            institution: 'Synthetic institution',
            type: 'credit',
            subtype: 'credit card',
            currentBalance: null,
          },
        });
        const legacy = await tx.transaction.create({
          data: {
            accountId: bank.id,
            amount: 7.89,
            date: new Date('2026-02-01T00:00:00Z'),
            description: 'Synthetic legacy transaction',
          },
        });
        // The service still executes its normal transaction and advisory-lock
        // path, while an outer test transaction guarantees complete rollback.
        const nested = new Proxy(tx, {
          get(target, property) {
            if (property === '$transaction') return async (fn) => fn(nested);
            if (property === '$executeRawUnsafe')
              return (query, ...parameters) =>
                // PostgreSQL cannot enable READ ONLY after fixture writes in
                // this outer transaction; table hashes verify preview purity.
                query === 'SET TRANSACTION READ ONLY'
                  ? Promise.resolve(0)
                  : target.$executeRawUnsafe(query, ...parameters);
            return Reflect.get(target, property);
          },
        });
        const service = new FinancialTransactionsService(nested);
        const mappings = {
          [f.checking]: { accountId: bank.id },
          [f.savings]: { create: true },
          [f.card]: { accountId: card.id },
        };
        const rawUTF8 = JSON.stringify(f.data, null, 2);
        const input = { rawUTF8, mappings };
        const protectedBefore = await snapshot(tx);
        let preview = await service.preview(input);
        assert.equal(preview.canApprove, true);
        assert.equal(preview.counts.sourceRows, 5);
        assert.equal(preview.counts.newRows, 5);
        assert.equal(preview.counts.existingRows, 0);
        assert.equal(preview.counts.conflicts, 0);
        assert.deepEqual(
          await snapshot(tx),
          protectedBefore,
          'preview is read-only',
        );

        await assert.rejects(
          service.approve({
            ...input,
            confirm: false,
            expectedRevision: preview.revision,
          }),
        );
        await assert.rejects(
          service.approve({
            ...input,
            confirm: true,
            expectedRevision: 'stale-review',
          }),
        );
        assert.deepEqual(
          await snapshot(tx),
          protectedBefore,
          'unconfirmed/stale approval writes nothing',
        );

        await tx.transaction.create({
          data: {
            accountId: bank.id,
            amount: 1.23,
            date: new Date('2026-02-02T00:00:00Z'),
            description: 'Synthetic intervening transaction',
          },
        });
        const afterInterveningWrite = await snapshot(tx);
        await assert.rejects(
          service.approve({
            ...input,
            confirm: true,
            expectedRevision: preview.revision,
          }),
          /changed after review/i,
        );
        assert.deepEqual(await snapshot(tx), afterInterveningWrite);
        preview = await service.preview(input);

        const applied = await service.approve({
          ...input,
          confirm: true,
          expectedRevision: preview.revision,
        });
        assert.equal(applied.importedRows, 5);
        assert.equal(applied.existingRows, 0);
        assert.equal(applied.createdAccounts.length, 1);
        const sources = await tx.financialTransactionSource.findMany({
          where: { importBatchId: applied.batchId },
          orderBy: { sourceTransactionId: 'asc' },
        });
        const native = await tx.transaction.findMany({
          where: { importedSourceId: { in: sources.map((r) => r.id) } },
          orderBy: { importedSourceId: 'asc' },
        });
        assert.equal(sources.length, 5);
        assert.equal(native.length, 5);
        for (const saved of sources) {
          const raw = f.data.transactions.rows.find(
            (r) => r.transaction_id === saved.sourceTransactionId,
          );
          assert.deepEqual(saved.raw, raw);
          assert.deepEqual(JSON.parse(saved.rawUTF8), raw);
          assert.equal(
            saved.sourceSha256,
            createHash('sha256').update(rawUTF8).digest('hex'),
          );
          assert.equal(saved.amount.toFixed(2), raw.amount.toFixed(2));
          assert.equal(saved.sourceDate, raw.date);
          assert.equal(saved.pending, raw.pending);
          assert.equal(saved.transferAccountId, raw.transfer_to_account_id);
          assert.equal(
            saved.transferTransactionId,
            raw.transfer_transaction_id,
          );
          const projection = native.find(
            (r) => r.importedSourceId === saved.id,
          );
          assert.equal(
            projection.plaidTransactionId,
            null,
            'source IDs must not become Plaid IDs',
          );
          assert.equal(
            projection.amount,
            raw.amount,
            'provider sign convention is retained',
          );
          assert.equal(projection.pending, raw.pending);
          assert.ok(
            projection.category.includes(
              raw.personal_finance_category_detailed,
            ),
            'detailed source categories remain available to planner consumers',
          );
          assert.equal(
            projection.date.toISOString().slice(0, 10),
            raw.date,
            'source transaction day is retained',
          );
        }
        const identities = await tx.financialSourceAccount.findMany({
          where: { importBatchId: applied.batchId },
        });
        assert.equal(identities.length, 3);
        const savingsIdentity = identities.find(
          (r) => r.sourceAccountId === f.savings,
        );
        const savings = await tx.account.findUnique({
          where: { id: savingsIdentity.accountId },
        });
        assert.equal(savings.type, 'depository');
        assert.equal(savings.subtype, 'savings');
        assert.equal(savings.plaidAccountId, null);
        assert.equal(
          savings.currentBalance,
          null,
          'transaction import does not activate account balances',
        );
        assert.equal(savings.availableBalance, null);
        assert.deepEqual(
          await tx.transaction.findUnique({ where: { id: legacy.id } }),
          legacy,
        );
        assert.deepEqual(
          await tx.account.findUnique({ where: { id: bank.id } }),
          bank,
        );
        assert.deepEqual(
          await tx.account.findUnique({ where: { id: card.id } }),
          card,
        );

        const afterFirst = await snapshot(tx);
        const repeated = await service.approve({
          ...input,
          confirm: true,
          expectedRevision: preview.revision,
        });
        assert.equal(repeated.importedRows, 0);
        assert.equal(repeated.existingRows, 5);
        assert.equal(repeated.alreadyApplied, true);
        assert.deepEqual(
          await snapshot(tx),
          afterFirst,
          'identical approval is idempotent',
        );

        const changed = JSON.parse(rawUTF8);
        changed.transactions.rows[1].amount = 12.35;
        changed.transactions.rows[1].normalized_amount = -12.35;
        const conflictInput = { rawUTF8: JSON.stringify(changed), mappings };
        const conflict = await service.preview(conflictInput);
        assert.equal(conflict.canApprove, false);
        assert.ok(
          conflict.counts.conflicts > 0,
          'changed existing source ID must be held',
        );
        await assert.rejects(
          service.approve({
            ...conflictInput,
            confirm: true,
            expectedRevision: conflict.revision,
          }),
        );
        assert.deepEqual(
          await snapshot(tx),
          afterFirst,
          'conflicting evidence cannot overwrite history',
        );

        const duplicate = JSON.parse(rawUTF8);
        duplicate.transactions.rows[1].transaction_id =
          'different-id-' + marker;
        const duplicateInput = { rawUTF8: JSON.stringify(duplicate), mappings };
        const duplicatePreview = await service.preview(duplicateInput);
        assert.equal(duplicatePreview.canApprove, false);
        assert.ok(
          duplicatePreview.counts.possibleDuplicates > 0,
          'new IDs matching existing account/date/amount require review',
        );
        await assert.rejects(
          service.approve({
            ...duplicateInput,
            confirm: true,
            expectedRevision: duplicatePreview.revision,
          }),
        );
        assert.deepEqual(await snapshot(tx), afterFirst);

        await tx.$executeRawUnsafe('SAVEPOINT immutable_source');
        await assert.rejects(
          tx.$executeRawUnsafe(
            'UPDATE "FinancialTransactionSource" SET amount=99 WHERE id=$1',
            sources[0].id,
          ),
          /append-only/i,
        );
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT immutable_source');
        await tx.$executeRawUnsafe('SAVEPOINT immutable_source_delete');
        await assert.rejects(
          tx.$executeRawUnsafe(
            'DELETE FROM "FinancialTransactionSource" WHERE id=$1',
            sources[0].id,
          ),
          /append-only/i,
        );
        await tx.$executeRawUnsafe(
          'ROLLBACK TO SAVEPOINT immutable_source_delete',
        );
        for (const [sql, id] of [
          ['UPDATE "Transaction" SET amount=99 WHERE id=$1', native[0].id],
          ['DELETE FROM "Transaction" WHERE id=$1', native[0].id],
          [
            'UPDATE "FinancialSourceAccount" SET "accountId"="accountId" WHERE id=$1',
            identities[0].id,
          ],
          [
            'DELETE FROM "FinancialSourceAccount" WHERE id=$1',
            identities[0].id,
          ],
        ]) {
          await tx.$executeRawUnsafe('SAVEPOINT immutable_projection');
          await assert.rejects(tx.$executeRawUnsafe(sql, id), /append-only/i);
          await tx.$executeRawUnsafe(
            'ROLLBACK TO SAVEPOINT immutable_projection',
          );
          await tx.$executeRawUnsafe('RELEASE SAVEPOINT immutable_projection');
        }
        assert.deepEqual(await snapshot(tx), afterFirst);
        throw rollback;
      },
      { timeout: 90000 },
    );
    throw new Error('Synthetic import transaction did not roll back.');
  } catch (error) {
    if (error !== rollback) throw error;
  }
  assert.deepEqual(
    await snapshot(prisma),
    before,
    'all public-table rows are restored after rollback',
  );
  console.log(
    'PASS: read-only preview, confirmation/revision checks, lossless source rows, stable identities, null balances, sign/dates/pending/transfers, deduplication, conflicts, immutable history and complete rollback',
  );
})()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

// Run only after SQL review and migration approval, against a disposable *_test DB.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { PrismaService } = require('../dist/src/prisma/prisma.service');
const {
  FinancialRecordsService,
} = require('../dist/src/financial-records/financial-records.service');
const { PlaidService } = require('../dist/src/plaid/plaid.service');
const { ConfigService } = require('@nestjs/config');
(async () => {
  const url = new URL(process.env.DATABASE_URL || '');
  if (!decodeURIComponent(url.pathname).endsWith('_test'))
    throw new Error('Requires a disposable database ending in _test');
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query('BEGIN');
    const account = randomUUID(),
      observation = randomUUID(),
      key = randomUUID();
    await client.query(
      'INSERT INTO "Account" (id,name,type,institution,"currentBalance","updatedAt") VALUES ($1,$2,$3,$4,NULL,NOW())',
      [account, 'Synthetic debt', 'credit', 'Fixture'],
    );
    const sql =
      'INSERT INTO "AccountObservation" (id,"accountId","effectiveAt",source,verification,fields,balance,"idempotencyKey") VALUES ($1,$2,NOW(),$3,$4,$5,$6,$7) ON CONFLICT ("idempotencyKey") DO NOTHING';
    const values = [
      observation,
      account,
      'Fixture',
      'user_reported',
      ['balance'],
      '0.10',
      key,
    ];
    await client.query(sql, values);
    await client.query(sql, values);
    const count = await client.query(
      'SELECT COUNT(*) AS count,MAX(balance)::text AS balance FROM "AccountObservation" WHERE "accountId"=$1',
      [account],
    );
    assert.equal(Number(count.rows[0].count), 1);
    assert.equal(count.rows[0].balance, '0.10');
    for (const mutation of [
      'UPDATE "AccountObservation" SET balance=9 WHERE id=$1',
      'DELETE FROM "AccountObservation" WHERE id=$1',
    ]) {
      await client.query('SAVEPOINT immutable');
      await assert.rejects(
        client.query(mutation, [observation]),
        /append-only/,
      );
      await client.query('ROLLBACK TO SAVEPOINT immutable');
    }
    const balance = await client.query(
      'SELECT "currentBalance" FROM "Account" WHERE id=$1',
      [account],
    );
    assert.equal(balance.rows[0].currentBalance, null);
    const loan = randomUUID();
    await client.query(
      'INSERT INTO "Account" (id,name,type,subtype,institution,"debtKind","currentBalance","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,NULL,NOW())',
      [
        loan,
        'Synthetic student loan',
        'loan',
        'student',
        'Fixture',
        'student_loan',
      ],
    );
    for (let index = 0; index < 12; index++) {
      const group = randomUUID();
      await client.query(
        'INSERT INTO "StudentLoanGroup" (id,"accountId","servicerGroupId","loanType") VALUES ($1,$2,$3,$4)',
        [group, loan, `fixture-${index}`, 'unsubsidized'],
      );
      await client.query(
        'INSERT INTO "StudentLoanGroupObservation" (id,"groupId","effectiveAt",source,verification,fields,balance,apr,"minimumPayment","dueDate","idempotencyKey") VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,NULL,NULL,$8)',
        [
          randomUUID(),
          group,
          '2026-10-10',
          'Synthetic fixture',
          'user_reported',
          ['balance', 'apr', 'minimumPayment', 'dueDate'],
          index >= 10 ? '0.00' : '1.00',
          randomUUID(),
        ],
      );
    }
    const groups = await client.query(
      'SELECT COUNT(*)::int AS count,COUNT(*) FILTER (WHERE o.balance=0)::int AS zeroes,COUNT(*) FILTER (WHERE o.apr IS NULL AND o."minimumPayment" IS NULL AND o."dueDate" IS NULL)::int AS unknowns FROM "StudentLoanGroup" g JOIN "StudentLoanGroupObservation" o ON o."groupId"=g.id WHERE g."accountId"=$1',
      [loan],
    );
    assert.deepEqual(groups.rows[0], { count: 12, zeroes: 2, unknowns: 12 });
    await client.query('SAVEPOINT immutable_groups');
    await assert.rejects(
      client.query(
        'UPDATE "StudentLoanGroupObservation" SET balance=9 WHERE "groupId" IN (SELECT id FROM "StudentLoanGroup" WHERE "accountId"=$1)',
        [loan],
      ),
      /append-only/,
    );
    await client.query('ROLLBACK TO SAVEPOINT immutable_groups');
    const prisma = new PrismaService();
    try {
      const records = new FinancialRecordsService(prisma);
      const identity = await records.createManual({
        name: 'Synthetic account editing',
        institution: 'Fixture',
        debtKind: 'student_loan',
      });
      const accounts = new PlaidService(
        new ConfigService({ PLAID_ENV: 'sandbox' }),
        prisma,
        { takeSnapshotNow: async () => {} },
      );
      const first = await accounts.updateAccount(identity.id, {
        currentBalance: 100,
        apr: null,
        minimumPayment: null,
        dueDayOfMonth: null,
      });
      assert.equal(first.currentBalance, 100);
      assert.equal(first.apr, null);
      assert.equal(first.minimumPayment, null);
      const balanceEvidence = first.fieldSources.currentBalance.observationId;
      const next = await accounts.updateAccount(identity.id, { apr: 0 });
      assert.equal(
        next.fieldSources.currentBalance.observationId,
        balanceEvidence,
      );
      assert.equal(next.apr, 0);
      const cleared = await accounts.updateAccount(identity.id, {
        currentBalance: null,
      });
      assert.equal(cleared.currentBalance, null);
      const history = await records.history(identity.id);
      assert.equal(history.observations.length, 4);
      assert.equal(
        history.observations.filter((o) => o.verification === 'legacy').length,
        1,
      );
      assert.equal(
        history.observations.filter(
          (o) => o.fields.includes('balance') && o.balance !== null,
        ).length,
        1,
      );
    } finally {
      await prisma.$disconnect();
    }
    console.log(
      'PASS: decimal persistence, nullable balances, immutable history, 12 loan groups with two zero balances, account saves and field provenance',
    );
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

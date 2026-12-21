// Synthetic records only. Refuses every database without a *_test name.
require('dotenv/config');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PrismaService } = require('../dist/src/prisma/prisma.service');
const {
  HouseholdPaymentsService,
} = require('../dist/src/household/household.payments.service');
const { HouseholdService } = require('../dist/src/household/household.service');
const {
  HouseholdPlannerService,
} = require('../dist/src/household/household.planner.service');
const { fundingDate } = require('../dist/src/household/household.funding');
const url = new URL(process.env.DATABASE_URL || '');
assert.ok(
  url.pathname.endsWith('_test'),
  'Planner tests require a dedicated *_test database.',
);
assert.equal(process.env.PAYMENT_RECORDS_ENABLED, 'true');
assert.equal(process.env.FINANCIAL_RECORDS_ENABLED, 'true');
const prisma = new PrismaService();
const payments = new HouseholdPaymentsService(prisma);
const household = new HouseholdService(prisma);
const planner = new HouseholdPlannerService(household, payments, prisma);
(async () => {
  const marker = randomUUID();
  const bank = await prisma.account.create({
    data: {
      name: 'Synthetic checking ' + marker,
      type: 'depository',
      subtype: 'checking',
      institution: 'Synthetic',
      currentBalance: 1000,
      availableBalance: 1000,
    },
  });
  const card = await prisma.account.create({
    data: {
      name: 'Synthetic card ' + marker,
      type: 'credit',
      subtype: 'credit card',
      debtKind: 'credit_card',
      institution: 'Synthetic',
      currentBalance: 1200,
      minimumPayment: 100,
      apr: 24,
      // This fixture tests one exact statement occurrence. A recurring day can
      // legitimately add another minimum when the 30-day horizon crosses it.
      dueDayOfMonth: null,
    },
  });
  const now = new Date(),
    today = fundingDate(now),
    due = new Date(today + 'T00:00:00Z');
  due.setUTCDate(due.getUTCDate() + 5);
  const dueOn = due.toISOString().slice(0, 10);
  await prisma.accountObservation.create({
    data: {
      accountId: bank.id,
      effectiveAt: now,
      source: 'manual account edit',
      verification: 'user_reported',
      fields: ['availableBalance'],
      availableBalance: '1000.00',
      idempotencyKey: randomUUID(),
    },
  });
  await prisma.accountObservation.create({
    data: {
      accountId: card.id,
      effectiveAt: now,
      source: 'Synthetic',
      verification: 'user_reported',
      fields: ['balance', 'minimumPayment', 'apr', 'dueDate'],
      balance: '1200.00',
      minimumPayment: '100.00',
      apr: '24.000000',
      dueDate: due,
      idempotencyKey: randomUUID(),
    },
  });
  const evidence = {
    status: 'confirmed',
    observedOn: today,
    source: 'Synthetic integration',
    notes: '',
  };
  const record = {
    id: 'card-' + marker,
    name: 'Synthetic obligation',
    kind: 'debt',
    category: 'credit-card',
    owner: 'Household',
    amount: 100,
    balance: 1200,
    target: null,
    apr: 24,
    promoEndsOn: null,
    day: null,
    payDays: [],
    frequency: 'once',
    startsOn: null,
    endsOn: null,
    occurrenceOn: dueOn,
    dueOn,
    fundingAccount: null,
    fundingAccountId: bank.id,
    accountId: card.id,
    withdrawalOn: dueOn,
    paymentMethod: 'bank',
    autopay: true,
    includeInForecast: true,
    mortgage: null,
    evidence,
    fieldEvidence: {},
  };
  const plan = {
    asOf: today,
    cashflowCoverage: { startsOn: today, endsOn: '2027-12-31', reviewed: true },
    records: [
      record,
      {
        ...record,
        id: 'cash-' + marker,
        name: 'Synthetic cash',
        kind: 'cash',
        category: 'checking',
        accountId: bank.id,
        amount: null,
        balance: 1000,
        minimumBuffer: 100,
        withdrawalOn: null,
        includeInForecast: false,
      },
    ],
  };
  const bankDebit = await prisma.transaction.create({
    data: {
      accountId: bank.id,
      amount: 100,
      date: new Date(today + 'T00:00:00Z'),
      description: 'Synthetic posted debit',
      pending: false,
    },
  });
  const protectedBefore = JSON.stringify([
    await prisma.account.findMany({ orderBy: { id: 'asc' } }),
    await prisma.accountObservation.findMany({ orderBy: { id: 'asc' } }),
    await prisma.transaction.findMany({ orderBy: { id: 'asc' } }),
    await prisma.householdPlanVersion.findMany({ orderBy: { id: 'asc' } }),
  ]);
  const base = {
    plan,
    householdRecordId: record.id,
    creditorAccountId: card.id,
    name: record.name,
    cycleKey: dueOn.slice(0, 7),
    source: 'Synthetic statement',
    observedAt: now.toISOString(),
    confirm: true,
    expectedRevision: null,
    idempotencyKey: randomUUID(),
    facts: {
      minimumDue: '100.00',
      statementBalance: '1200.00',
      dueOn,
      autopay: true,
    },
  };
  const statement = await payments.save(base);
  assert.equal(statement.requirement.minimumDue, '100');
  assert.equal(statement.evidence.minimumDue.verification, 'user_reported');
  await payments.save(base);
  assert.equal(
    await prisma.paymentObservation.count({
      where: { occurrenceId: statement.id },
    }),
    1,
    'identical retry must be idempotent',
  );
  await assert.rejects(
    () =>
      payments.save({
        ...base,
        facts: { ...base.facts, minimumDue: '101.00' },
      }),
    /Idempotency/,
  );
  await assert.rejects(
    () =>
      payments.save({
        ...base,
        idempotencyKey: randomUUID(),
        expectedRevision: null,
      }),
    /changed/,
  );
  const attempt = {
    ...base,
    attemptKey: 'attempt-1',
    expectedRevision: statement.revision,
    idempotencyKey: randomUUID(),
    facts: {
      status: 'scheduled',
      scheduledAmount: '100.00',
      withdrawalOn: dueOn,
      fundingAccountId: bank.id,
    },
  };
  const first = await payments.save(attempt);
  const concurrent = await Promise.allSettled([
    payments.save({
      ...attempt,
      expectedRevision: first.revision,
      idempotencyKey: randomUUID(),
      facts: { status: 'canceled' },
    }),
    payments.save({
      ...attempt,
      expectedRevision: first.revision,
      idempotencyKey: randomUUID(),
      facts: { status: 'pending' },
    }),
  ]);
  assert.equal(concurrent.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(concurrent.filter((r) => r.status === 'rejected').length, 1);
  const latest = (await payments.list()).find((p) => p.id === statement.id);
  const restored = await payments.save({
    ...attempt,
    expectedRevision: latest.revision,
    idempotencyKey: randomUUID(),
    facts: { status: 'scheduled' },
  });
  assert.equal(restored.history.length, 4);
  assert.equal(restored.attempts.length, 1);
  const calculated = await planner.calculate({
    plan,
    options: { asOf: today, horizonDays: 30, fundingAccountId: bank.id },
  });
  assert.equal(
    calculated.accounts.find((a) => a.accountId === bank.id).knownRequired,
    '100.00',
  );
  const simulated = await planner.calculate({
    plan,
    options: {
      mode: 'hypothetical',
      fundingAccountId: bank.id,
      extraPayment: '250',
      unexpectedExpense: '50',
    },
  });
  assert.ok(
    simulated.accounts
      .find((a) => a.accountId === bank.id)
      .timeline.some((e) => e.kind === 'extra'),
  );
  const bankEvidence = await payments.save({
    ...attempt,
    attemptKey: 'reference-check',
    expectedRevision: restored.revision,
    idempotencyKey: randomUUID(),
    facts: {
      status: 'failed',
      fundingAccountId: bank.id,
      bankDebitAmount: '100.00',
      bankDebitOn: today,
      bankTransactionId: bankDebit.id,
    },
  });
  await assert.rejects(
    () =>
      payments.save({
        ...attempt,
        attemptKey: 'duplicate-reference',
        expectedRevision: bankEvidence.revision,
        idempotencyKey: randomUUID(),
        facts: {
          status: 'failed',
          fundingAccountId: bank.id,
          bankDebitAmount: '100.00',
          bankDebitOn: today,
          bankTransactionId: bankDebit.id,
        },
      }),
    /already assigned/,
  );
  const protectedAfter = JSON.stringify([
    await prisma.account.findMany({ orderBy: { id: 'asc' } }),
    await prisma.accountObservation.findMany({ orderBy: { id: 'asc' } }),
    await prisma.transaction.findMany({ orderBy: { id: 'asc' } }),
    await prisma.householdPlanVersion.findMany({ orderBy: { id: 'asc' } }),
  ]);
  assert.equal(
    protectedAfter,
    protectedBefore,
    'Payment observations and simulations must not change financial records or household versions.',
  );
  const {
    HouseholdSupplementService,
  } = require('../dist/src/household/household.supplement.service');
  const supplements = new HouseholdSupplementService(prisma);
  const householdBefore = await household.preview();
  await household.approve({
    plan,
    expectedRevision: householdBefore.revision,
    confirm: true,
  });
  const protectedImport = async () =>
    JSON.stringify([
      await prisma.account.findMany({ orderBy: { id: 'asc' } }),
      await prisma.accountObservation.findMany({ orderBy: { id: 'asc' } }),
      await prisma.transaction.findMany({ orderBy: { id: 'asc' } }),
      await prisma.householdPlanVersion.findMany({ orderBy: { id: 'asc' } }),
    ]);
  const importBefore = await protectedImport();
  const observationsBefore = await prisma.paymentObservation.findMany({
    orderBy: { id: 'asc' },
  });
  const supplement = {
    schemaVersion: 1,
    observations: [
      {
        householdRecordId: record.id,
        creditorAccountId: card.id,
        cycleKey: base.cycleKey,
        attemptKey: null,
        source: 'Synthetic supplement',
        observedAt: new Date().toISOString(),
        facts: { autopay: true, autopayRule: 'minimum', minimumDue: '100.00' },
      },
      {
        householdRecordId: record.id,
        creditorAccountId: card.id,
        cycleKey: base.cycleKey,
        attemptKey: 'attempt-1',
        source: 'Synthetic supplement',
        observedAt: new Date().toISOString(),
        facts: { status: 'unknown' },
      },
    ],
  };
  let review = await supplements.preview(supplement);
  assert.equal(review.appendCount, 2);
  assert.equal(
    review.changes[0].fields.find((f) => f.field === 'minimumDue').action,
    'unchanged',
  );
  assert.equal(
    await prisma.paymentObservation.count(),
    observationsBefore.length,
    'preview must not write',
  );
  await assert.rejects(
    () =>
      supplements.approve({
        supplement,
        expectedPreviewHash: review.expectedPreviewHash,
        confirm: false,
      }),
    /confirm/,
  );
  await assert.rejects(
    () => supplements.preview({ ...supplement, accounts: [] }),
    /complete/,
  );
  await assert.rejects(
    () =>
      supplements.preview({
        ...supplement,
        observations: [
          { ...supplement.observations[0], householdRecordId: 'wrong' },
        ],
      }),
    /identities/,
  );
  await assert.rejects(
    () =>
      supplements.preview({
        ...supplement,
        observations: [
          { ...supplement.observations[0], householdRecordId: null },
        ],
      }),
    /identity/,
  );
  const current = (await payments.list()).find((p) => p.id === statement.id);
  await payments.save({
    ...base,
    facts: { statementBalance: '1190.00' },
    observedAt: new Date().toISOString(),
    expectedRevision: current.revision,
    idempotencyKey: randomUUID(),
  });
  await assert.rejects(
    () =>
      supplements.approve({
        supplement,
        expectedPreviewHash: review.expectedPreviewHash,
        confirm: true,
      }),
    /changed/,
  );
  review = await supplements.preview(supplement);
  const beforeApply = await prisma.paymentObservation.count();
  await Promise.all(
    [1, 2].map(() =>
      supplements.approve({
        supplement,
        expectedPreviewHash: review.expectedPreviewHash,
        confirm: true,
      }),
    ),
  );
  assert.equal(
    await prisma.paymentObservation.count(),
    beforeApply + 2,
    'concurrent repeat import must not duplicate evidence',
  );
  assert.equal((await supplements.preview(supplement)).alreadyImported, true);
  const applied = (await payments.list()).find((p) => p.id === statement.id);
  assert.equal(applied.requirement.autopay, true);
  assert.equal(applied.requirement.autopayRule, 'minimum');
  const calendar = await household.summary(dueOn.slice(0, 7));
  const cardEvent = calendar.events.find((e) => e.recordId === record.id);
  assert.equal(cardEvent.autopay, true);
  assert.equal(cardEvent.autopayRule, 'minimum');
  assert.equal(cardEvent.observedPaymentStatus, 'unknown');
  assert.equal(
    applied.requirement.statementBalance,
    '1190',
    'omitted fields must remain',
  );
  assert.equal(
    applied.attempts.find((a) => a.key === 'attempt-1').facts.status,
    'unknown',
  );
  assert.ok(
    applied.history.some((h) => h.facts.status === 'scheduled'),
    'prior status remains history',
  );
  const reordered = {
    ...supplement,
    observations: [...supplement.observations].reverse(),
  };
  assert.equal(
    (await supplements.preview(reordered)).appendCount,
    0,
    'known fields must not replay even without a matching package receipt',
  );
  const stale = {
    ...supplement,
    observations: [
      {
        ...supplement.observations[0],
        observedAt: '2020-01-01T12:00:00Z',
        facts: { autopay: false },
      },
    ],
  };
  assert.equal(
    (await supplements.preview(stale)).changes[0].fields[0].action,
    'older_evidence',
  );
  const unknownAmount = {
    ...supplement,
    observations: [
      {
        ...supplement.observations[0],
        observedAt: new Date().toISOString(),
        facts: { minimumDue: null },
      },
    ],
  };
  const unknownReview = await supplements.preview(unknownAmount);
  await supplements.approve({
    supplement: unknownAmount,
    expectedPreviewHash: unknownReview.expectedPreviewHash,
    confirm: true,
  });
  assert.equal(
    (await payments.list()).find((p) => p.id === statement.id).requirement
      .minimumDue,
    null,
  );
  await prisma.paymentObservation.create({
    data: {
      occurrenceId: statement.id,
      fields: ['minimumDue'],
      minimumDue: '120.00',
      source: 'Synthetic bank evidence',
      verification: 'bank_verified',
      observedAt: new Date(),
      idempotencyKey: randomUUID(),
    },
  });
  const conflict = {
    ...supplement,
    observations: [
      {
        ...supplement.observations[0],
        observedAt: new Date().toISOString(),
        facts: { minimumDue: '130.00' },
      },
    ],
  };
  const conflictReview = await supplements.preview(conflict);
  assert.equal(conflictReview.blocked, true);
  await assert.rejects(
    () =>
      supplements.approve({
        supplement: conflict,
        expectedPreviewHash: conflictReview.expectedPreviewHash,
        confirm: true,
      }),
    /Conflicting bank/,
  );
  const changedDate = {
    ...supplement,
    observations: [{ ...supplement.observations[0], facts: { dueOn: today } }],
  };
  const anotherDate = {
    ...changedDate,
    observations: [{ ...changedDate.observations[0], facts: { dueOn } }],
  };
  assert.notEqual(
    (await supplements.preview(changedDate)).contentHash,
    (await supplements.preview(anotherDate)).contentHash,
    'date values must participate in the hash',
  );
  assert.equal(
    await protectedImport(),
    importBefore,
    'supplement must not activate household drafts or rewrite account/transaction history',
  );
  const oldRows = await prisma.paymentObservation.findMany({
    where: { id: { in: observationsBefore.map((o) => o.id) } },
    orderBy: { id: 'asc' },
  });
  assert.equal(
    JSON.stringify(oldRows),
    JSON.stringify(observationsBefore),
    'all existing observations must be unchanged',
  );
  console.log(
    'Planner integration passed: immutable payment history, idempotency, conflicting retry rejection, concurrent edits, read-only forecasting/simulation, original record and household-version preservation; reviewed supplements, stale previews, source precedence, stable identities, autopay rules and repeat-import detection.',
  );
})()
  .finally(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });

// Run against a migrated disposable database: DATABASE_URL must end in _test.
require('dotenv/config');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PrismaService } = require('../dist/src/prisma/prisma.service');
const { HouseholdService } = require('../dist/src/household/household.service');
const { fundingDate } = require('../dist/src/household/household.funding');
const fundingAsOf = fundingDate(new Date());
const url = new URL(process.env.DATABASE_URL || '');
assert.ok(
  url.pathname.endsWith('_test'),
  'Integration tests require a dedicated *_test database.',
);
const prisma = new PrismaService();
const service = new HouseholdService(prisma);
(async () => {
  const id = randomUUID();
  const account = await prisma.account.create({
    data: {
      plaidAccountId: `fixture-${id}`,
      name: 'Fixture account',
      type: 'depository',
      institution: 'Test',
      subtype: 'checking',
      currentBalance: 123.45,
    },
  });
  await prisma.accountObservation.create({
    data: {
      accountId: account.id,
      effectiveAt: new Date(),
      source: 'manual account edit',
      verification: 'user_reported',
      fields: ['availableBalance'],
      availableBalance: 100,
      idempotencyKey: randomUUID(),
    },
  });
  await prisma.recurringExpense.create({
    data: {
      accountId: account.id,
      name: 'Fixture historical rent',
      category: 'housing',
      amount: 50,
      dayOfMonth: 1,
    },
  });
  const legacyBefore = JSON.stringify([
    await prisma.account.findMany(),
    await prisma.recurringExpense.findMany(),
    await prisma.incomeSource.findMany(),
    await prisma.transaction.findMany(),
  ]);
  const initial = await service.preview();
  const plan = {
    asOf: '2026-10-10',
    records: [
      {
        id: 'fixture',
        name: 'Fixture cash',
        kind: 'cash',
        category: 'checking',
        owner: 'Household',
        amount: null,
        balance: null,
        target: null,
        apr: null,
        promoEndsOn: null,
        day: null,
        payDays: [],
        frequency: 'monthly',
        startsOn: null,
        endsOn: null,
        occurrenceOn: null,
        fundingAccount: null,
        paymentMethod: 'unknown',
        autopay: null,
        includeInForecast: false,
        mortgage: null,
        evidence: {
          status: 'unknown',
          observedOn: null,
          source: 'Synthetic integration fixture',
          notes: '',
        },
        fieldEvidence: {},
      },
    ],
  };
  const versionsBefore = await prisma.householdPlanVersion.count();
  await assert.rejects(
    () => service.approve({ plan, expectedRevision: initial.revision }),
    /Explicit confirmation/,
  );
  assert.equal(await prisma.householdPlanVersion.count(), versionsBefore);
  const approved = await service.approve({
    plan,
    expectedRevision: initial.revision,
    confirm: true,
  });
  assert.equal(approved.staged, false);
  assert.equal(approved.plan.records[0].balance, null);
  const next = structuredClone(plan);
  next.records[0].balance = 30;
  const concurrent = await Promise.allSettled([
    service.approve({
      plan: next,
      expectedRevision: approved.revision,
      confirm: true,
    }),
    service.approve({
      plan: next,
      expectedRevision: approved.revision,
      confirm: true,
    }),
  ]);
  assert.equal(concurrent.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(concurrent.filter((r) => r.status === 'rejected').length, 1);
  assert.deepEqual(await service.version(approved.revision), plan);
  const fundingPlan = structuredClone(plan);
  fundingPlan.records[0].fundingAccountId = account.id;
  fundingPlan.records[0].minimumBuffer = 25;
  const base = fundingPlan.records[0];
  fundingPlan.records.push({
    ...base,
    id: 'payroll-' + id,
    name: 'Synthetic payroll',
    kind: 'income',
    amount: 500,
    frequency: 'semimonthly',
    payDays: [15, 31],
    minimumBuffer: null,
    includeInForecast: true,
    evidence: { ...base.evidence, status: 'confirmed' },
  });
  fundingPlan.records.push({
    ...base,
    id: 'bill-' + id,
    name: 'Synthetic withdrawal',
    kind: 'bill',
    amount: 80,
    day: 14,
    withdrawalOn: fundingAsOf,
    dueOn: fundingAsOf,
    paymentMethod: 'bank',
    minimumBuffer: null,
    includeInForecast: true,
  });
  const historyBefore = await prisma.householdPlanVersion.count();
  const observationsBefore = await prisma.accountObservation.count();
  const readOnly = await service.funding(fundingAsOf, fundingPlan);
  const fundingAccount = readOnly.accounts.find(
    (a) => a.accountId === account.id,
  );
  const [fy, fm, fd] = fundingAsOf.split('-').map(Number);
  const nextDay = fd <= 15 ? 15 : new Date(Date.UTC(fy, fm, 0)).getUTCDate();
  assert.equal(
    readOnly.nextPaycheck,
    fundingAsOf.slice(0, 7) + '-' + String(nextDay).padStart(2, '0'),
  );
  assert.equal(fundingAccount.availableBalance, 100);
  assert.equal(fundingAccount.minimumBuffer, 25);
  assert.equal(fundingAccount.knownPayments, 80);
  assert.equal(fundingAccount.shortfall.amountNeeded, 5);
  assert.equal(await prisma.householdPlanVersion.count(), historyBefore);
  assert.equal(await prisma.accountObservation.count(), observationsBefore);
  await assert.rejects(
    () =>
      service.preview({
        ...fundingPlan,
        records: fundingPlan.records.map((r) => ({
          ...r,
          fundingAccountId: 'missing-stable-id',
        })),
      }),
    /choose a valid|Only one cash/,
  );
  const current = await service.preview();
  Object.assign(fundingPlan.records[0], {
    preferredFundingAccount: true,
    spendingHistoryStartsOn: '2026-01-01',
    spendingHistoryEndsOn: '2026-04-01',
    spendingHistoryReviewed: true,
  });
  fundingPlan.records.find((r) => r.kind === 'bill').paymentIntermediary =
    'Synthetic intermediary';
  const settingsSaved = await service.approve({
    plan: fundingPlan,
    expectedRevision: current.revision,
    confirm: true,
  });
  assert.equal(settingsSaved.plan.records[0].minimumBuffer, 25);
  assert.equal(settingsSaved.plan.records[0].fundingAccountId, account.id);
  assert.equal(settingsSaved.plan.records[0].preferredFundingAccount, true);
  assert.equal(settingsSaved.plan.records[0].spendingHistoryReviewed, true);
  assert.equal(
    settingsSaved.plan.records[0].spendingHistoryEndsOn,
    '2026-04-01',
  );
  assert.equal(
    settingsSaved.plan.records.find((r) => r.kind === 'bill')
      .paymentIntermediary,
    'Synthetic intermediary',
  );
  assert.deepEqual(await service.version(approved.revision), plan);
  const legacyAfter = JSON.stringify([
    await prisma.account.findMany(),
    await prisma.recurringExpense.findMany(),
    await prisma.incomeSource.findMany(),
    await prisma.transaction.findMany(),
  ]);
  assert.equal(legacyAfter, legacyBefore);
  console.log(
    'Integration passed: confirmation, concurrent approval, immutable history, nullable data, funding-settings persistence, read-only funding checks, and legacy preservation.',
  );
})()
  .finally(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });

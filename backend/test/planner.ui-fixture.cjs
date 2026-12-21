// Optional browser QA fixture. Creates only synthetic data in a disposable *_test database.
require('dotenv/config');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PrismaService } = require('../dist/src/prisma/prisma.service');
const { HouseholdService } = require('../dist/src/household/household.service');
const {
  HouseholdPaymentsService,
} = require('../dist/src/household/household.payments.service');
const { fundingDate } = require('../dist/src/household/household.funding');
assert.ok(new URL(process.env.DATABASE_URL || '').pathname.endsWith('_test'));
const prisma = new PrismaService();
(async () => {
  assert.equal(
    await prisma.account.count(),
    0,
    'Use a fresh disposable database for UI fixtures.',
  );
  const household = new HouseholdService(prisma),
    payments = new HouseholdPaymentsService(prisma),
    now = new Date(),
    today = fundingDate(now);
  const shift = (n) =>
    new Date(new Date(today + 'T00:00:00Z').getTime() + n * 86400000)
      .toISOString()
      .slice(0, 10);
  const bank = await prisma.account.create({
    data: {
      name: 'Synthetic checking',
      institution: 'Test bank',
      type: 'depository',
      subtype: 'checking',
      currentBalance: 1000,
      availableBalance: 1000,
    },
  });
  const card = await prisma.account.create({
    data: {
      name: 'Synthetic card',
      institution: 'Test bank',
      type: 'credit',
      subtype: 'credit card',
      debtKind: 'credit_card',
      currentBalance: 1200,
      minimumPayment: 100,
      apr: 24,
      dueDayOfMonth: 20,
    },
  });
  await prisma.accountObservation.create({
    data: {
      accountId: bank.id,
      effectiveAt: now,
      source: 'manual account edit',
      verification: 'user_reported',
      fields: ['availableBalance', 'balance'],
      availableBalance: 1000,
      balance: 1000,
      idempotencyKey: randomUUID(),
    },
  });
  await prisma.accountObservation.create({
    data: {
      accountId: card.id,
      effectiveAt: now,
      source: 'Synthetic statement',
      verification: 'user_reported',
      fields: ['balance', 'minimumPayment', 'apr', 'dueDate'],
      balance: 1200,
      minimumPayment: 100,
      apr: 24,
      dueDate: new Date(shift(5)),
      idempotencyKey: randomUUID(),
    },
  });
  const evidence = {
    status: 'confirmed',
    observedOn: today,
    source: 'Synthetic UI evidence',
    notes: '',
  };
  const base = {
    id: 'card-obligation',
    name: 'Synthetic card',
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
    occurrenceOn: shift(5),
    dueOn: shift(5),
    fundingAccount: null,
    fundingAccountId: bank.id,
    accountId: card.id,
    withdrawalOn: shift(5),
    paymentMethod: 'bank',
    autopay: true,
    includeInForecast: true,
    mortgage: null,
    evidence,
    fieldEvidence: {},
  };
  const records = [
    base,
    {
      ...base,
      id: 'cash',
      name: 'Synthetic checking',
      kind: 'cash',
      category: 'checking',
      accountId: bank.id,
      amount: null,
      balance: 1000,
      withdrawalOn: null,
      minimumBuffer: 100,
      includeInForecast: false,
    },
    {
      ...base,
      id: 'mortgage',
      name: 'Synthetic mortgage',
      kind: 'bill',
      category: 'mortgage',
      accountId: null,
      amount: 500,
      balance: null,
      dueOn: shift(10),
      occurrenceOn: shift(10),
      withdrawalOn: shift(9),
    },
    {
      ...base,
      id: 'payroll',
      name: 'Synthetic employer',
      kind: 'income',
      accountId: null,
      amount: 500,
      frequency: 'weekly',
      anchorOn: shift(1),
      dueOn: null,
      occurrenceOn: null,
      withdrawalOn: null,
    },
    {
      ...base,
      id: 'groceries',
      name: 'Groceries and transportation reserve',
      kind: 'budget',
      category: 'living-expenses',
      accountId: null,
      amount: 50,
      balance: null,
      dueOn: null,
      occurrenceOn: null,
      withdrawalOn: null,
    },
  ];
  const plan = {
    asOf: today,
    records,
    cashflowCoverage: { startsOn: today, endsOn: shift(89), reviewed: true },
  };
  for (const r of records.filter((r) => ['bill', 'debt'].includes(r.kind))) {
    const p = await payments.save({
      plan,
      householdRecordId: r.id,
      creditorAccountId: r.accountId,
      name: r.name,
      cycleKey: r.dueOn.slice(0, 7),
      facts: { minimumDue: String(r.amount), dueOn: r.dueOn, autopay: true },
      source: 'Synthetic statement',
      observedAt: now.toISOString(),
      confirm: true,
      expectedRevision: null,
      idempotencyKey: randomUUID(),
    });
    await payments.save({
      plan,
      householdRecordId: r.id,
      creditorAccountId: r.accountId,
      name: r.name,
      cycleKey: r.dueOn.slice(0, 7),
      attemptKey: 'scheduled-1',
      facts: {
        status: 'scheduled',
        scheduledAmount: String(r.amount),
        withdrawalOn: r.withdrawalOn,
        fundingAccountId: bank.id,
      },
      source: 'Synthetic confirmation',
      observedAt: now.toISOString(),
      confirm: true,
      expectedRevision: p.revision,
      idempotencyKey: randomUUID(),
    });
  }
  await household.approve({ plan, expectedRevision: null, confirm: true });
  console.log('Synthetic UI fixture ready; no application database touched.');
})()
  .finally(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });

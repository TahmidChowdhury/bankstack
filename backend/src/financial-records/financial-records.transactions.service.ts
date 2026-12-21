import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { requireRecordsEnabled } from './financial-records.availability';
import { contentHash } from './financial-records.rules';
import {
  FinancialContextTransactionAccount,
  parseFinancialContextTransactions,
} from './financial-records.transactions';

type Mapping = { accountId: string } | { create: true };
export interface TransactionImportRequest {
  rawUTF8: string;
  mappings?: Record<string, Mapping>;
}
const hash = (value: unknown) => contentHash(JSON.parse(JSON.stringify(value)));
const json = (value: unknown) => value as Prisma.InputJsonValue;
function sourceIdentity(a: FinancialContextTransactionAccount) {
  return {
    sourceStableAccountId: a.sourceStableAccountId,
    providerAccountId: a.sourceAccountId,
    institution: a.institution,
    type: a.raw.type ?? null,
    lastFour: a.raw.last_four ?? null,
  };
}
function accountKind(a: FinancialContextTransactionAccount) {
  if (
    ['checking', 'savings', 'limited_purpose_checking'].includes(
      String(a.raw.type),
    )
  )
    return {
      type: 'depository',
      subtype: a.raw.type === 'savings' ? 'savings' : 'checking',
    };
  if (a.raw.type === 'credit')
    return { type: 'credit', subtype: 'credit card' };
  throw new BadRequestException(
    'Unsupported source account type; review its identity separately.',
  );
}

@Injectable()
export class FinancialTransactionsService {
  constructor(private readonly prisma: PrismaService) {}

  private async prepare(
    body: TransactionImportRequest,
    db: Prisma.TransactionClient,
  ) {
    requireRecordsEnabled();
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some(
        (k) =>
          !['rawUTF8', 'mappings', 'confirm', 'expectedRevision'].includes(k),
      )
    )
      throw new BadRequestException(
        'Use the transaction snapshot and explicit source-account mappings.',
      );
    const pkg = parseFinancialContextTransactions(body.rawUTF8);
    const mappings = body.mappings ?? {};
    if (!mappings || typeof mappings !== 'object' || Array.isArray(mappings))
      throw new BadRequestException(
        'Mappings must select stable saved account IDs or explicitly create an account.',
      );
    for (const [id, mapping] of Object.entries(mappings)) {
      if (
        !pkg.accounts.some((a) => a.sourceAccountId === id) ||
        !mapping ||
        typeof mapping !== 'object' ||
        Array.isArray(mapping) ||
        Object.keys(mapping).length !== 1 ||
        !(
          ('create' in mapping && mapping.create === true) ||
          ('accountId' in mapping &&
            typeof mapping.accountId === 'string' &&
            mapping.accountId.trim())
        )
      )
        throw new BadRequestException(
          'Each mapping must identify a source account and one saved account or create:true.',
        );
    }
    const [accounts, links, sources, native, latestPlan] = await Promise.all([
      db.account.findMany({ orderBy: { id: 'asc' } }),
      db.financialSourceAccount.findMany({
        where: { sourceNamespace: pkg.sourceNamespace },
        orderBy: { id: 'asc' },
      }),
      db.financialTransactionSource.findMany({
        where: { sourceNamespace: pkg.sourceNamespace },
        include: { transaction: true },
        orderBy: { id: 'asc' },
      }),
      db.transaction.findMany({ orderBy: { id: 'asc' } }),
      db.householdPlanVersion.findFirst({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      }),
    ]);
    const conflicts: {
      sourceTransactionId?: string;
      sourceAccountId?: string;
      reason: string;
    }[] = [];
    const selected = new Set<string>();
    const identities = pkg.accounts
      .filter((a) =>
        pkg.rows.some((r) => r.sourceAccountId === a.sourceAccountId),
      )
      .map((a) => {
        const mapping = mappings[a.sourceAccountId];
        const link = links.find((l) => l.sourceAccountId === a.sourceAccountId);
        const accountId =
          mapping && 'accountId' in mapping
            ? mapping.accountId
            : (link?.accountId ?? null);
        const account = accountId
          ? accounts.find((v) => v.id === accountId)
          : null;
        const create = !link && !!mapping && 'create' in mapping;
        const kind = accountKind(a);
        if (
          link &&
          (accountId !== link.accountId ||
            hash(link.sourceIdentity) !== hash(sourceIdentity(a)))
        )
          conflicts.push({
            sourceAccountId: a.sourceAccountId,
            reason:
              'Existing source identity differs; no identity will be replaced.',
          });
        if (
          !create &&
          (!account ||
            account.archivedAt ||
            account.currency !== pkg.currency ||
            account.type !== kind.type ||
            (kind.type === 'depository' && account.subtype !== kind.subtype))
        )
          conflicts.push({
            sourceAccountId: a.sourceAccountId,
            reason:
              'Select an active compatible saved account or explicitly create it.',
          });
        if (accountId && selected.has(accountId))
          conflicts.push({
            sourceAccountId: a.sourceAccountId,
            reason:
              'Two source identities cannot silently share one saved account.',
          });
        if (accountId) selected.add(accountId);
        return { source: a, accountId, create, linkId: link?.id ?? null, kind };
      });
    const possibleDuplicates: {
      sourceTransactionId: string;
      transactionId: string;
    }[] = [];
    const rows = pkg.rows.map((row) => {
      const identity = identities.find(
        (a) => a.source.sourceAccountId === row.sourceAccountId,
      )!;
      const existing = sources.find(
        (s) => s.sourceTransactionId === row.sourceTransactionId,
      );
      if (existing) {
        const expected = { ...row.projection, accountId: identity.accountId };
        const projected = existing.transaction && {
          amount: existing.transaction.amount,
          date: existing.transaction.date,
          merchantName: existing.transaction.merchantName,
          description: existing.transaction.description,
          category: existing.transaction.category,
          pending: existing.transaction.pending,
          accountId: existing.transaction.accountId,
        };
        if (
          existing.sourceAccountId !== row.sourceAccountId ||
          hash(existing.raw) !== hash(row.raw) ||
          !projected ||
          hash(projected) !== hash(expected)
        )
          conflicts.push({
            sourceTransactionId: row.sourceTransactionId,
            reason:
              'An existing source ID has different facts or mapping; history is held for review.',
          });
      } else if (identity.accountId) {
        for (const candidate of native.filter(
          (t) =>
            t.accountId === identity.accountId &&
            t.date.toISOString().slice(0, 10) === row.sourceDate &&
            Math.round(t.amount * 100) ===
              Math.round(row.projection.amount * 100),
        ))
          possibleDuplicates.push({
            sourceTransactionId: row.sourceTransactionId,
            transactionId: candidate.id,
          });
      }
      return { row, identity, existing };
    });
    const scopeHash = hash({
      operation: 'financial-context-transactions-v1',
      sourceSha256: pkg.sourceSha256,
      mappings,
    });
    const revision = hash({
      scopeHash,
      accounts,
      links,
      sources,
      native,
      householdRevision: latestPlan?.id ?? null,
    });
    const preview = {
      revision,
      scopeHash,
      sourceSha256: pkg.sourceSha256,
      canApprove: !conflicts.length && !possibleDuplicates.length,
      counts: {
        sourceRows: rows.length,
        newRows: rows.filter((r) => !r.existing).length,
        existingRows: rows.filter((r) => r.existing).length,
        conflicts: conflicts.length,
        possibleDuplicates: possibleDuplicates.length,
        newAccounts: identities.filter((a) => a.create).length,
      },
      identities: identities.map((a) => ({
        sourceAccountId: a.source.sourceAccountId,
        sourceName: a.source.name,
        accountId: a.accountId,
        create: a.create,
      })),
      coverage: pkg.coverage,
      conflicts,
      possibleDuplicates,
      warnings: [
        'Imported history does not confirm complete coverage, available funds or payment settlement.',
        'Account balances, funding settings, household versions and payment states are unchanged.',
      ],
    };
    return { pkg, identities, rows, scopeHash, preview };
  }

  async preview(body: TransactionImportRequest) {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        return (await this.prepare(body, tx)).preview;
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: 30000,
      },
    );
  }

  async approve(
    body: TransactionImportRequest & {
      confirm: boolean;
      expectedRevision: string;
    },
  ) {
    if (
      body?.confirm !== true ||
      typeof body.expectedRevision !== 'string' ||
      !body.expectedRevision
    )
      throw new BadRequestException(
        'Explicit confirmation and the reviewed revision are required.',
      );
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRawUnsafe(
          'SELECT 1 AS locked FROM pg_advisory_xact_lock(74109262)',
        );
        // Protect identity and source preconditions even from older non-locking writers.
        await tx.$executeRawUnsafe(
          'LOCK TABLE "Account", "Transaction", "FinancialSourceAccount", "FinancialTransactionSource", "FinancialImportBatch", "HouseholdPlanVersion" IN SHARE ROW EXCLUSIVE MODE',
        );
        const prepared = await this.prepare(body, tx);
        const { pkg, rows, identities, scopeHash, preview } = prepared;
        if (!preview.canApprove)
          throw new ConflictException({
            message: 'Resolve the preview conflicts before importing.',
            preview,
          });
        const applied = await tx.financialImportBatch.findUnique({
          where: { contentHash: scopeHash },
        });
        if (applied) {
          if (
            applied.status !== 'APPROVED' ||
            preview.counts.newRows ||
            preview.counts.newAccounts
          )
            throw new ConflictException(
              'The saved import receipt does not match the transaction ledger.',
            );
          return {
            batchId: applied.id,
            importedRows: 0,
            existingRows: rows.length,
            createdAccounts: [],
            alreadyApplied: true,
          };
        }
        if (body.expectedRevision !== preview.revision)
          throw new ConflictException(
            'Saved records changed after review. Refresh the transaction preview.',
          );
        const batch = await tx.financialImportBatch.create({
          data: {
            contentHash: scopeHash,
            source:
              'Owner-approved financial-context transaction history; user-reported, not live bank data',
            // This is export generation metadata only, not a balance observation date.
            effectiveAt: new Date(`${pkg.generatedOn}T00:00:00.000Z`),
            status: 'APPROVED',
            approvedAt: new Date(),
            preview: json({
              ...preview,
              mappings: body.mappings ?? {},
              operation: 'transactions_only',
              originalSourceArchive: {
                sha256: pkg.sourceSha256,
                rawUTF8: pkg.rawUTF8,
                generatedOn: pkg.generatedOn,
                usage: 'transaction_source_evidence',
                effectiveAtMeaning:
                  'export_calendar_date_only_not_balance_observation',
              },
            }),
          },
        });
        const createdAccounts: {
          sourceAccountId: string;
          accountId: string;
        }[] = [];
        for (const identity of identities) {
          if (identity.create) {
            const account = await tx.account.create({
              data: {
                name: identity.source.name,
                institution: identity.source.institution,
                ...identity.kind,
                currency: pkg.currency,
                currentBalance: null,
                availableBalance: null,
              },
            });
            identity.accountId = account.id;
            createdAccounts.push({
              sourceAccountId: identity.source.sourceAccountId,
              accountId: account.id,
            });
          }
          if (!identity.linkId)
            await tx.financialSourceAccount.create({
              data: {
                sourceNamespace: pkg.sourceNamespace,
                sourceAccountId: identity.source.sourceAccountId,
                accountId: identity.accountId!,
                sourceIdentity: json(sourceIdentity(identity.source)),
                importBatchId: batch.id,
              },
            });
        }
        for (const { row, identity, existing } of rows) {
          if (existing) continue;
          const source = await tx.financialTransactionSource.create({
            data: {
              sourceNamespace: pkg.sourceNamespace,
              sourceTransactionId: row.sourceTransactionId,
              sourceAccountId: row.sourceAccountId,
              sourceSha256: pkg.sourceSha256,
              rowHash: row.rawSha256,
              sourceDate: row.sourceDate,
              amount: row.amountDecimal,
              pending: row.pending,
              transferAccountId: row.transferToSourceAccountId,
              transferTransactionId: row.transferSourceTransactionId,
              raw: json(row.raw),
              rawUTF8: row.rawUTF8,
              importBatchId: batch.id,
            },
          });
          await tx.transaction.create({
            data: {
              ...row.projection,
              accountId: identity.accountId!,
              importedSourceId: source.id,
              // The snapshot namespace never populates plaidTransactionId.
            },
          });
        }
        return {
          batchId: batch.id,
          importedRows: preview.counts.newRows,
          existingRows: preview.counts.existingRows,
          createdAccounts,
          alreadyApplied: false,
        };
      },
      { timeout: 60000 },
    );
  }

  async imports() {
    requireRecordsEnabled();
    const rows = await this.prisma.financialTransactionSource.findMany({
      select: {
        sourceNamespace: true,
        sourceAccountId: true,
        sourceDate: true,
        pending: true,
        transaction: { select: { accountId: true } },
      },
    });
    return {
      importedRows: rows.length,
      projectedRows: rows.filter((r) => r.transaction).length,
      pendingRows: rows.filter((r) => r.pending).length,
      coverageReviewed: false,
      accounts: [...new Set(rows.map((r) => r.sourceAccountId))].map(
        (sourceAccountId) => {
          const own = rows.filter((r) => r.sourceAccountId === sourceAccountId);
          const dates = own.map((r) => r.sourceDate).sort();
          return {
            sourceAccountId,
            accountId: own[0]?.transaction?.accountId ?? null,
            count: own.length,
            firstExportedDate: dates[0],
            lastExportedDate: dates.at(-1),
          };
        },
      ),
    };
  }
}

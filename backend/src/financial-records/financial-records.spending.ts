import { PrismaService } from '../prisma/prisma.service';
import { recordsEnabled } from './financial-records.availability';

export function hasSourceTransfer(row: {
  importedSource?: {
    transferAccountId: string | null;
    transferTransactionId: string | null;
  } | null;
}) {
  return !!(
    row.importedSource?.transferAccountId ||
    row.importedSource?.transferTransactionId
  );
}

export function spendingDecision(
  row: {
    amount: number;
    pending: boolean;
    providerRemovedAt?: Date | null;
    sourceTransfer?: boolean;
    category: string | null;
    merchantName?: string | null;
    description?: string | null;
  },
  kind?: string | null,
) {
  if (
    row.pending ||
    row.providerRemovedAt ||
    row.sourceTransfer ||
    row.amount <= 0
  )
    return false;
  if (kind) return kind === 'spending';
  // Unreviewed classifications are estimates, never automatic payment matching.
  const text = `${row.category ?? ''} ${row.merchantName ?? ''} ${row.description ?? ''}`;
  return !/transfer|loan.payment|mortgage|escrow|renovation.funding|credit.card.payment|payment.*credit|autopay|income/i.test(
    text,
  );
}
export async function observedSpending(
  prisma: PrismaService,
  start: Date,
  end: Date,
) {
  const enabled = recordsEnabled();
  const rows = await prisma.transaction.findMany({
    where: {
      date: { gte: start, lte: end },
      pending: false,
      ...(enabled ? { providerRemovedAt: null } : {}),
    },
    select: {
      amount: true,
      date: true,
      pending: true,
      category: true,
      merchantName: true,
      description: true,
      ...(enabled
        ? {
            importedSource: {
              select: { transferAccountId: true, transferTransactionId: true },
            },
            providerRemovedAt: true,
            classifications: {
              orderBy: [
                { createdAt: 'desc' as const },
                { id: 'desc' as const },
              ],
              take: 1,
            },
          }
        : {}),
    },
  });
  return rows
    .map((row) => ({ ...row, sourceTransfer: hasSourceTransfer(row) }))
    .filter((row) =>
      spendingDecision(
        row,
        (row as unknown as { classifications?: { kind: string }[] })
          .classifications?.[0]?.kind,
      ),
    );
}

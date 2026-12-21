import { Prisma } from '@prisma/client';
// Shared avalanche/snowball ordering. Stable ties make previews reproducible.
export function compareDebt(
  a: { apr: string | number; balance: string | number },
  b: { apr: string | number; balance: string | number },
  strategy: string,
): number {
  const aprOrder = new Prisma.Decimal(b.apr).cmp(a.apr);
  const balanceOrder = new Prisma.Decimal(a.balance).cmp(b.balance);
  return strategy === 'snowball'
    ? balanceOrder || aprOrder
    : aprOrder || balanceOrder;
}

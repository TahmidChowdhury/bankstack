import { financialAccounts } from '../financial-records/financial-records.repository';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class SnapshotService {
  private readonly logger = new Logger(SnapshotService.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async takeDailySnapshot(): Promise<void> {
    await this.captureSnapshot('daily-cron');
  }

  async takeSnapshotNow(source = 'manual'): Promise<void> {
    await this.captureSnapshot(source);
  }

  private async captureSnapshot(source: string): Promise<void> {
    this.logger.log(`Taking balance snapshot (${source})...`);

    const accounts = await financialAccounts(this.prisma);

    if (
      accounts.some(
        (a) =>
          (a.type === 'depository' || a.type === 'credit') &&
          a.currentBalance === null,
      )
    ) {
      this.logger.warn(
        'Legacy snapshot skipped: balance coverage is incomplete.',
      );
      return;
    }
    const creditAccounts = accounts.filter(
      (a) => a.type === 'credit' || a.subtype === 'credit card',
    );
    const depAccounts = accounts.filter((a) => a.type === 'depository');

    const totalDebt = creditAccounts.reduce(
      (sum, a) => sum + Math.max(a.currentBalance!, 0),
      0,
    );
    const totalCash = depAccounts.reduce(
      (sum, a) => sum + Math.max(a.currentBalance!, 0),
      0,
    );
    const netWorth = totalCash - totalDebt;

    await this.prisma.balanceSnapshot.create({
      data: { totalCash, totalDebt, netWorth },
    });

    this.logger.log(
      `Snapshot taken (${source}): cash=${totalCash}, debt=${totalDebt}, netWorth=${netWorth}`,
    );
  }

  async getSnapshots() {
    const rows = await this.prisma.balanceSnapshot.findMany({
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => ({
      ...row,
      scope: 'legacy cash minus credit-card debt; excludes mortgage and loans',
    }));
  }
}

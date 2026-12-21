import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  financialAccounts,
  forecastAccounts,
} from '../financial-records/financial-records.repository';
import { totals } from '../financial-records/financial-records.rules';
@Injectable()
export class DebtService {
  constructor(private readonly prisma: PrismaService) {}
  async getSummary() {
    const accounts = await financialAccounts(this.prisma);
    const exact = totals(accounts);
    return {
      totalDebt: accounts.some((a) => a.debtKind && a.currentBalance === null)
        ? null
        : Number(exact.knownDebt),
      totalCash: accounts.some(
        (a) => a.type === 'depository' && a.currentBalance === null,
      )
        ? null
        : Number(exact.knownCash),
      netWorth: null,
      scope: 'known_account_balances; assets incomplete',
      complete: exact.complete,
      exact,
    };
  }
  async calculatePayoffStrategy(monthlyPayment: number) {
    if (!Number.isFinite(monthlyPayment) || monthlyPayment <= 0)
      throw new BadRequestException('A positive monthly payment is required.');
    const accounts = await forecastAccounts(this.prisma, 'debt');
    const debts = accounts
      .filter((a) => a.currentBalance > 0)
      .sort((a, b) => b.apr - a.apr);
    if (monthlyPayment < debts.reduce((s, a) => s + a.minimumPayment, 0))
      throw new BadRequestException(
        'Payment budget is below the known minimums.',
      );
    const simulate = (extra: boolean) => {
      const state = debts.map((a) => ({
        accountId: a.id,
        name: a.name,
        balance: a.currentBalance,
        apr: a.apr,
        minimum: a.minimumPayment,
        monthsToPayoff: null as number | null,
        interestPaid: 0,
      }));
      for (
        let month = 1;
        month <= 600 && state.some((a) => a.balance > 0);
        month++
      ) {
        for (const a of state) {
          const interest = (a.balance * a.apr) / 1200;
          a.balance += interest;
          a.interestPaid += interest;
        }
        let budget = monthlyPayment;
        for (const a of state) {
          const payment = Math.min(a.minimum, a.balance);
          a.balance -= payment;
          budget -= payment;
        }
        if (extra)
          for (const a of state) {
            const payment = Math.min(Math.max(budget, 0), a.balance);
            a.balance -= payment;
            budget -= payment;
          }
        for (const a of state)
          if (a.balance < 0.005 && a.monthsToPayoff === null) {
            a.balance = 0;
            a.monthsToPayoff = month;
          }
      }
      return state;
    };
    const avalancheOrder = simulate(true);
    const minimumOnly = simulate(false);
    const allPaid = avalancheOrder.every((a) => a.monthsToPayoff !== null);
    const payoffDate = allPaid && avalancheOrder.length ? new Date() : null;
    if (payoffDate)
      payoffDate.setMonth(
        payoffDate.getMonth() +
          Math.max(...avalancheOrder.map((a) => a.monthsToPayoff!)),
      );
    const exact = totals(accounts);
    const minimumComplete = minimumOnly.every((a) => a.monthsToPayoff !== null);
    const summary = await this.getSummary();
    return {
      totalDebt: Number(exact.nonMortgageDebt),
      totalCash: summary.totalCash,
      netWorth: null,
      scope: 'non_mortgage_debt',
      highestAprDebt: debts[0]
        ? {
            accountId: debts[0].id,
            name: debts[0].name,
            balance: debts[0].currentBalance,
            apr: debts[0].apr,
          }
        : null,
      avalancheOrder,
      payoffDate,
      totalInterestSaved: minimumComplete
        ? Math.max(
            minimumOnly.reduce((s, a) => s + a.interestPaid, 0) -
              avalancheOrder.reduce((s, a) => s + a.interestPaid, 0),
            0,
          )
        : null,
      monthlyPayment,
    };
  }
}

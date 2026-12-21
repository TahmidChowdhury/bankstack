import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { Account, PaycheckPlanner } from '../../services/api.service';
import { PlannedPaymentsService } from '../../services/planned-payments.service';

type SimulationResult = {
  baselineMonths: number;
  improvedMonths: number;
  monthsSaved: number;
  interestSaved: number;
};

@Component({
  selector: 'app-paycheck-planner',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './paycheck-planner.component.html',
  styleUrl: './paycheck-planner.component.scss',
})
export class PaycheckPlannerComponent {
  @Input({ required: true }) planner: PaycheckPlanner = {
    nextPaycheckAmount: 0,
    paycheckDate: null,
    requiredPayments: {
      recurringBills: 0,
      creditCardMinimums: 0,
      totalRequired: 0,
      minimumPaymentCards: [],
    },
    suggestedAllocation: {
      recurringBills: 0,
      creditCardMinimums: 0,
      livingExpenses: 0,
      extraDebtPayment: 0,
      remainingBuffer: 0,
    },
    recommendedCard: null,
  };

  @Input({ required: true }) accounts: Account[] = [];
  @Output() plannedPaymentsChanged = new EventEmitter<void>();

  simulation: SimulationResult | null = null;
  applyingSimulation = false;
  applyMessage: string | null = null;

  manualAmount: number | null = null;
  detailsExpanded = false;

  onManualAmountChange(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    const parsed = parseFloat(value);
    this.manualAmount = isNaN(parsed) || parsed <= 0 ? null : parsed;
    this.simulation = null;
    this.applyMessage = null;
  }

  get effectiveAmount(): number {
    return this.manualAmount ?? this.planner.nextPaycheckAmount;
  }

  get dueBeforePaycheck(): number {
    return this.planner.requiredPayments.totalRequired;
  }

  get holdAfterAllocation(): number {
    return this.effectiveAllocation.remainingBuffer;
  }

  get effectiveAllocation(): typeof this.planner.suggestedAllocation {
    if (this.manualAmount === null) {
      return this.planner.suggestedAllocation;
    }
    const amount = this.manualAmount;
    const recurringBills = this.planner.requiredPayments.recurringBills;
    const creditCardMinimums = this.planner.requiredPayments.creditCardMinimums;
    const totalRequired = recurringBills + creditCardMinimums;
    const livingExpenses = amount * 0.25;
    const afterObligations = Math.max(amount - totalRequired - livingExpenses, 0);
    const remainingBuffer = afterObligations * 0.1;
    const extraDebtPayment = Math.max(afterObligations - remainingBuffer, 0);
    return {
      recurringBills,
      creditCardMinimums,
      livingExpenses,
      extraDebtPayment,
      remainingBuffer,
    };
  }

  constructor(private plannedPaymentsService: PlannedPaymentsService) {}

  simulateExtraPayment(): void {
    const card = this.recommendedAccount;
    if (
      !card ||
      card.currentBalance === null ||
      card.apr === null ||
      card.minimumPayment === null ||
      card.minimumPayment <= 0 ||
      card.currentBalance <= 0
    ) {
      this.simulation = null;
      return;
    }

    const apr = card.apr;
    const monthlyRate = apr / 100 / 12;
    const minimumPayment = card.minimumPayment;

    const baseline = this.simulate(card.currentBalance, monthlyRate, minimumPayment);
    const improvedStartingBalance = Math.max(
      card.currentBalance - this.effectiveAllocation.extraDebtPayment,
      0,
    );
    const improved = this.simulate(improvedStartingBalance, monthlyRate, minimumPayment);

    this.simulation = {
      baselineMonths: baseline.months,
      improvedMonths: improved.months,
      monthsSaved: Math.max(baseline.months - improved.months, 0),
      interestSaved: Math.max(baseline.interest - improved.interest, 0),
    };
  }

  applyPaymentSimulation(): void {
    this.simulateExtraPayment();

    const card = this.recommendedAccount;
    const amount = this.effectiveAllocation.extraDebtPayment;
    const date = this.planner.paycheckDate;

    if (!card || amount <= 0 || !date) {
      this.applyMessage = 'No eligible payment simulation to apply.';
      return;
    }

    this.applyingSimulation = true;
    this.applyMessage = null;

    this.plannedPaymentsService
      .create({
        accountId: card.plaidAccountId || card.id,
        amount: Number(amount.toFixed(2)),
        date,
        type: 'PAYCHECK_PLAN',
        source: 'paycheck',
        strategy: 'avalanche',
      })
      .subscribe({
        next: () => {
          this.applyingSimulation = false;
          this.applyMessage = 'Planned payment saved.';
          this.plannedPaymentsChanged.emit();
        },
        error: () => {
          this.applyingSimulation = false;
          this.applyMessage = 'Failed to save planned payment.';
        },
      });
  }

  get recommendedAccount(): Account | null {
    if (!this.planner.recommendedCard) {
      return null;
    }

    return (
      this.accounts.find((account) => account.id === this.planner.recommendedCard?.accountId) ??
      null
    );
  }

  get payoffAccelerationPercent(): number {
    if (!this.simulation || this.simulation.baselineMonths <= 0) {
      return 0;
    }

    return Math.max(
      0,
      Math.min(100, (this.simulation.monthsSaved / this.simulation.baselineMonths) * 100),
    );
  }

  toggleDetails(): void {
    this.detailsExpanded = !this.detailsExpanded;
  }

  private simulate(
    startingBalance: number,
    monthlyRate: number,
    payment: number,
  ): { months: number; interest: number } {
    let balance = startingBalance;
    let months = 0;
    let totalInterest = 0;
    const maxMonths = 600;

    while (balance > 0.01 && months < maxMonths) {
      const interest = balance * monthlyRate;
      balance += interest;
      totalInterest += interest;

      const amountPaid = Math.min(payment, balance);
      balance -= amountPaid;
      months += 1;

      if (amountPaid <= 0) {
        break;
      }
    }

    return { months, interest: totalInterest };
  }
}

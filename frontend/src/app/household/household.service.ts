import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import type {
  FundingForecast,
  HouseholdPlan,
  HouseholdPreview,
  HouseholdSummary,
} from '../../../../backend/src/household/household.types';
export type {
  HouseholdRecord,
  FundingForecast,
  HouseholdPlan,
  HouseholdPreview,
  HouseholdSummary,
  Kind,
} from '../../../../backend/src/household/household.types';
@Injectable({ providedIn: 'root' })
export class HouseholdService {
  private readonly url = 'http://localhost:3000/household';
  constructor(private readonly http: HttpClient) {}
  load() {
    return this.http.get<HouseholdPreview>(this.url);
  }
  preview(plan: HouseholdPlan) {
    return this.http.post<HouseholdPreview>(`${this.url}/preview`, { plan });
  }
  summary(month: string, plan: HouseholdPlan) {
    return this.http.post<HouseholdSummary>(`${this.url}/summary?month=${month}`, { plan });
  }
  funding(asOf: string, plan: HouseholdPlan) {
    return this.http.post<FundingForecast>(`${this.url}/funding?asOf=${asOf}`, { plan });
  }
  approve(plan: HouseholdPlan, expectedRevision: string | null) {
    return this.http.post<HouseholdPreview>(`${this.url}/approve`, {
      plan,
      expectedRevision,
      confirm: true,
    });
  }
  spending(asOf: string) {
    return this.http.get<{
      startsOn: string;
      endsOn: string;
      observedTransactions: number;
      excludedTransactions: number;
      categories: {
        category: string;
        transactions: number;
        total90Days: number;
        monthlyEstimate: number;
        project: boolean;
      }[];
    }>(`${this.url}/spending-baseline?asOf=${asOf}`);
  }
  version(id: string) {
    return this.http.get<HouseholdPlan>(`${this.url}/versions/${id}`);
  }
}

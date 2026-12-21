import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { HouseholdController } from './household.controller';
import { HouseholdService } from './household.service';
import { HouseholdPaymentsService } from './household.payments.service';
import { HouseholdPlannerService } from './household.planner.service';
import { HouseholdSupplementService } from './household.supplement.service';
@Module({
  imports: [PrismaModule],
  controllers: [HouseholdController],
  providers: [
    HouseholdService,
    HouseholdPaymentsService,
    HouseholdPlannerService,
    HouseholdSupplementService,
  ],
})
export class HouseholdModule {}

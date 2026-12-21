import { FinancialRecordsService } from './financial-records.service';
import { Module } from '@nestjs/common';
import { FinancialRecordsController } from './financial-records.controller';
import { FinancialTransactionsService } from './financial-records.transactions.service';
@Module({
  controllers: [FinancialRecordsController],
  providers: [FinancialRecordsService, FinancialTransactionsService],
})
export class FinancialRecordsModule {}

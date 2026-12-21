import { FinancialRecordsService } from './financial-records.service';
import { Body, Controller, Get, Post, Param } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { financialAccounts } from './financial-records.repository';
import { importPreview } from './financial-records.preview';
import { totals } from './financial-records.rules';
import { FinancialTransactionsService } from './financial-records.transactions.service';
@Controller('financial-records')
export class FinancialRecordsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly service: FinancialRecordsService,
    private readonly transactions: FinancialTransactionsService,
  ) {}
  @Post('transactions/import/preview') transactionPreview(
    @Body() body: Parameters<FinancialTransactionsService['preview']>[0],
  ) {
    return this.transactions.preview(body);
  }
  @Post('transactions/import/approve') transactionApprove(
    @Body() body: Parameters<FinancialTransactionsService['approve']>[0],
  ) {
    return this.transactions.approve(body);
  }
  @Get('transactions/imports') transactionImports() {
    return this.transactions.imports();
  }
  @Get('summary') async summary() {
    return totals(await financialAccounts(this.prisma));
  }
  @Post('import-preview') async preview(
    @Body() body: { snapshot?: unknown; mappings?: Record<string, string> },
  ) {
    return importPreview(
      body?.snapshot,
      await financialAccounts(this.prisma),
      body?.mappings,
    );
  }
  @Get('accounts/:id/history') history(@Param('id') id: string) {
    return this.service.history(id);
  }
  @Post('accounts') create(
    @Body() body: Parameters<FinancialRecordsService['createManual']>[0],
  ) {
    return this.service.createManual(body);
  }
  @Post('accounts/:id/rate-periods') rate(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.service.ratePeriod(id, body);
  }
  @Post('accounts/:id/mortgage-details') mortgage(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.service.mortgage(id, body);
  }
  @Post('transactions/:id/classification') classify(
    @Param('id') id: string,
    @Body() body: Parameters<FinancialRecordsService['classify']>[1],
  ) {
    return this.service.classify(id, body);
  }
}

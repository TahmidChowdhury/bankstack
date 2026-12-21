import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { HouseholdService } from './household.service';
import { HouseholdPaymentsService } from './household.payments.service';
import { HouseholdPlannerService } from './household.planner.service';
import { HouseholdSupplementService } from './household.supplement.service';

@Controller('household')
export class HouseholdController {
  constructor(
    private readonly service: HouseholdService,
    private readonly payments: HouseholdPaymentsService,
    private readonly planner: HouseholdPlannerService,
    private readonly supplements: HouseholdSupplementService,
  ) {}
  @Post('payments/supplement/preview') @HttpCode(200) supplementPreview(
    @Body() body: { supplement?: unknown },
  ) {
    return this.supplements.preview(body?.supplement);
  }
  @Post('payments/supplement/approve') supplementApprove(
    @Body()
    body: {
      supplement?: unknown;
      confirm?: unknown;
      expectedPreviewHash?: unknown;
    },
  ) {
    return this.supplements.approve(body);
  }
  @Get('payments') paymentHistory() {
    return this.payments.list();
  }
  @Post('payments/observations') observe(
    @Body() body: Record<string, unknown>,
  ) {
    return this.payments.save(body);
  }
  @Post('planner') @HttpCode(200) cashPlan(
    @Body() body: { plan?: unknown; options?: unknown },
  ) {
    return this.planner.calculate(body);
  }
  @Get() preview() {
    return this.service.preview();
  }
  @Post('preview') draft(@Body() body: { plan?: unknown }) {
    return this.service.preview(body?.plan);
  }
  @Get('summary') summary(@Query('month') month: string) {
    return this.service.summary(month);
  }
  @Post('summary') draftSummary(
    @Query('month') month: string,
    @Body() body: { plan?: unknown },
  ) {
    return this.service.summary(month, body?.plan);
  }
  @Get('funding') funding(@Query('asOf') asOf: string) {
    return this.service.funding(asOf);
  }
  @Post('funding') draftFunding(
    @Query('asOf') asOf: string,
    @Body() body: { plan?: unknown },
  ) {
    return this.service.funding(asOf, body?.plan);
  }
  @Get('spending-baseline') spending(@Query('asOf') asOf: string) {
    return this.service.spending(asOf);
  }
  @Get('versions/:id') version(@Param('id') id: string) {
    return this.service.version(id);
  }
  @Post('approve') approve(
    @Body()
    body: {
      plan?: unknown;
      expectedRevision?: unknown;
      confirm?: unknown;
    },
  ) {
    return this.service.approve(body);
  }
}

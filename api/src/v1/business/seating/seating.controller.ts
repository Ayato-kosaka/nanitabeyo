import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  type SeatingDay,
  type SeatingDayInput,
  seatingDayInput,
  type SeatingRun,
  type SeatingRuns,
} from '@shared/contracts/seating';
import {
  CurrentStore,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { AutoSeating } from './auto-seating';

/** 卓を動かす操作と締めは台帳の操作（`POST .../mutations`）。ここは読む口と、組み直しの頼み */
@Controller('v1/business/stores/:storeId/seating')
export class SeatingController {
  constructor(private readonly seating: AutoSeating) {}

  @Get('day')
  @RequireBusinessPermission('reservation:read')
  day(
    @CurrentStore() store: StoreContext,
    @ZodQuery(seatingDayInput) { date }: SeatingDayInput,
  ): Promise<SeatingDay> {
    return this.seating.readDay(store.storeId, date);
  }

  @Get('runs')
  @RequireBusinessPermission('reservation:read')
  async runs(
    @CurrentStore() store: StoreContext,
    @ZodQuery(seatingDayInput) { date }: SeatingDayInput,
  ): Promise<SeatingRuns> {
    return { items: await this.seating.readRuns(store.storeId, date, 50) };
  }

  /** 自動配席を切っている店でも、人が頼めば組む。その場合も、置いてある組は動かさない */
  @Post('run')
  @HttpCode(200)
  @RequireBusinessPermission('seating:write')
  run(
    @CurrentStore() store: StoreContext,
    @ZodBody(seatingDayInput) { date }: SeatingDayInput,
  ): Promise<SeatingRun> {
    return this.seating.run(store.storeId, date, 'manual');
  }
}

import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  type ExportFile,
  type ExportHistory,
  exportHistoryInput,
  exportInput,
  exportPeriodInput,
} from '@shared/contracts/exports';
import type { z } from 'zod';
import {
  type BusinessRequest,
  CurrentLogin,
  CurrentStore,
  RequireBusinessPermission,
  type StoreContext,
  ThrottleAuth,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { ExportsService } from './exports.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;
type PeriodInput = z.output<typeof exportPeriodInput>;
type ReasonInput = z.output<typeof exportInput>;

/**
 * #2194 店舗のデータの書き出し。種類ごとに API を分け、権限と二段階認証を guard に任せる。
 * 共用端末からは使えない（店の外へ持ち出せるファイルになるため）。
 */
@Controller('v1/business/stores/:storeId/exports')
export class ExportsController {
  constructor(private readonly exports: ExportsService) {}

  @Get()
  @RequireBusinessPermission('analytics:read', { allow: ['member'] })
  history(
    @CurrentStore() store: StoreContext,
    @ZodQuery(exportHistoryInput) input: z.output<typeof exportHistoryInput>,
  ): Promise<ExportHistory> {
    return this.exports.history(store, input);
  }

  /** 顧客の氏名・連絡先・メモを伏せた予約の一覧 */
  @Post('reservations')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessPermission('analytics:read', { allow: ['member'] })
  reservations(
    @CurrentStore() store: StoreContext,
    @CurrentLogin() { userId }: Login,
    @ZodBody(exportPeriodInput) { reason, ...period }: PeriodInput,
  ): Promise<ExportFile> {
    return this.exports.reservations(store, userId, period, reason, false);
  }

  @Post('reservations_with_guests')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessPermission('guest:export', { allow: ['member'] })
  reservationsWithGuests(
    @CurrentStore() store: StoreContext,
    @CurrentLogin() { userId }: Login,
    @ZodBody(exportPeriodInput) { reason, ...period }: PeriodInput,
  ): Promise<ExportFile> {
    return this.exports.reservations(store, userId, period, reason, true);
  }

  @Post('guests')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessPermission('guest:export', { allow: ['member'] })
  guests(
    @CurrentStore() store: StoreContext,
    @CurrentLogin() { userId }: Login,
    @ZodBody(exportInput) { reason }: ReasonInput,
  ): Promise<ExportFile> {
    return this.exports.guests(store, userId, reason);
  }

  @Post('menus')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessPermission('menu:write', { allow: ['member'] })
  menus(
    @CurrentStore() store: StoreContext,
    @CurrentLogin() { userId }: Login,
    @ZodBody(exportInput) { reason }: ReasonInput,
  ): Promise<ExportFile> {
    return this.exports.menus(store, userId, reason);
  }

  @Post('analytics')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessPermission('analytics:read', { allow: ['member'] })
  analytics(
    @CurrentStore() store: StoreContext,
    @CurrentLogin() { userId }: Login,
    @ZodBody(exportPeriodInput) { reason, ...period }: PeriodInput,
  ): Promise<ExportFile> {
    return this.exports.analytics(store, userId, period, reason);
  }
}

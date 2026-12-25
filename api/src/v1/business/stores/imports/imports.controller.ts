import { Controller, Delete, Get, HttpCode, Post, Req } from '@nestjs/common';
import {
  type ImportContext,
  type ImportDecisions,
  type ImportJob,
  type ImportJobDetail,
  type ImportPreview,
  type ImportRevertPreview,
  previewImportInput,
  runImportInput,
  uploadImportInput,
} from '@shared/contracts/imports';
import type { Request } from 'express';
import type { z } from 'zod';
import {
  type BusinessRequest,
  CurrentLogin,
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ThrottleAuth,
  ZodBody,
  ZodQuery,
} from '../../../../core/business';
import { ImportsService } from './imports.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;

/** #2194 ファイルからの取り込み。顧客の連絡先をまとめて扱うため、共用端末と外部のシステムからは使えない */
@Controller('v1/business/stores/:storeId/imports')
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @Get()
  @RequireBusinessPermission('data:import', { allow: ['member'] })
  list(@CurrentStore() store: StoreContext): Promise<ImportJob[]> {
    return this.imports.list(store);
  }

  @Get('context')
  @RequireBusinessPermission('data:import', { allow: ['member'] })
  context(@CurrentStore() store: StoreContext): Promise<ImportContext> {
    return this.imports.context(store);
  }

  /** 本文はファイルのバイト列（20MB まで） */
  @Post()
  @ThrottleAuth()
  @RequireBusinessPermission('data:import', { allow: ['member'] })
  upload(
    @CurrentStore() store: StoreContext,
    @CurrentLogin() { userId }: Login,
    @ZodQuery(uploadImportInput) input: z.output<typeof uploadImportInput>,
    @Req() request: Request,
  ): Promise<ImportJobDetail> {
    return this.imports.upload(store, userId, input, request);
  }

  @Get(':id')
  @RequireBusinessPermission('data:import', { allow: ['member'] })
  get(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
  ): Promise<ImportJobDetail> {
    return this.imports.get(store, id);
  }

  @Post(':id/preview')
  @HttpCode(200)
  @RequireBusinessPermission('data:import', { allow: ['member'] })
  preview(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
    @ZodBody(previewImportInput) input: ImportDecisions,
  ): Promise<ImportPreview> {
    return this.imports.preview(store, id, input);
  }

  @Post(':id/run')
  @HttpCode(200)
  @RequireBusinessPermission('data:import', { allow: ['member'] })
  run(
    @CurrentStore() store: StoreContext,
    @CurrentLogin() { userId }: Login,
    @IdParam('id') id: string,
    @ZodBody(runImportInput) { planKey }: z.output<typeof runImportInput>,
  ): Promise<ImportJobDetail> {
    return this.imports.run(store, userId, id, planKey);
  }

  @Get(':id/revert')
  @RequireBusinessPermission('data:import', { allow: ['member'] })
  revertPreview(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
  ): Promise<ImportRevertPreview> {
    return this.imports.revertPreview(store, id);
  }

  @Post(':id/revert')
  @HttpCode(200)
  @RequireBusinessPermission('data:import', { allow: ['member'] })
  revert(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
  ): Promise<ImportJobDetail> {
    return this.imports.revert(store, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireBusinessPermission('data:import', { allow: ['member'] })
  discard(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
  ): Promise<void> {
    return this.imports.discard(store, id);
  }
}

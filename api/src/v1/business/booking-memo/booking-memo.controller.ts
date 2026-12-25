import { Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import {
  type BookingMemoSupport,
  completeMemoInput,
  type MemoCompletion,
  type MemoTranscription,
} from '@shared/contracts/bookingMemo';
import type { Request } from 'express';
import type { z } from 'zod';
import {
  CurrentStore,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
} from '../../../core/business';
import { BookingMemoService } from './booking-memo.service';

/** #2282 電話のメモから予約を登録する画面が使う。予約の登録そのものは mutations で行う */
@Controller('v1/business/stores/:storeId/booking-memo')
@RequireBusinessPermission('reservation:write')
export class BookingMemoController {
  constructor(private readonly memos: BookingMemoService) {}

  @Get()
  support(): BookingMemoSupport {
    return this.memos.support();
  }

  @Post('transcriptions')
  @HttpCode(200)
  transcribe(
    @CurrentStore() store: StoreContext,
    @Req() request: Request,
  ): Promise<MemoTranscription> {
    return this.memos.transcribe(store, request);
  }

  @Post('completions')
  @HttpCode(200)
  complete(
    @CurrentStore() store: StoreContext,
    @ZodBody(completeMemoInput) input: z.output<typeof completeMemoInput>,
  ): Promise<MemoCompletion> {
    return this.memos.complete(store, input);
  }
}

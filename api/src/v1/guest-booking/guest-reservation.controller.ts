import {
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  type GuestCancelPreview,
  guestCancelInput,
  guestChangeInput,
  guestChangeSlotsInput,
  guestConfirmInput,
  type GuestCreateResult,
  type GuestHold,
  guestHoldChangeInput,
  guestLateInput,
  type GuestReservation,
  type GuestReservationList,
  type GuestSlots,
  type GuestWait,
  guestWaitAcceptInput,
} from '@shared/contracts/guestBooking';
import type { z } from 'zod';
import { AuthAnonGuard } from '../../core/auth/auth.guard';
import type { RequestUser } from '../../core/auth/auth.types';
import { CurrentUser } from '../../core/auth/current-user.decorator';
import {
  ThrottleGuest,
  ThrottleGuestWrite,
  ZodBody,
  ZodQuery,
} from '../../core/business';
import { GuestBookingService } from './guest-booking.service';
import {
  Caller,
  type GuestCaller,
  OptionalGuestAuthGuard,
} from './guest-caller';
import { ManageToken, WaitToken } from './guest-params';
import { GuestReservationsService } from './guest-reservations.service';
import { GuestWaitlistService } from './guest-waitlist.service';

/**
 * #2194 客が自分の予約・キャンセル待ちを扱う口。鍵（:token）を知っている人だけが開ける。
 * ⚠️ `mine` と `waitlist` は `:token` より先に書く（後に書くと、鍵として読まれて 404 になる）
 */
@Controller('v1/booking')
@UseGuards(OptionalGuestAuthGuard)
export class GuestReservationController {
  constructor(
    private readonly booking: GuestBookingService,
    private readonly reservations: GuestReservationsService,
    private readonly waitlist: GuestWaitlistService,
  ) {}

  @Get('mine')
  @UseGuards(AuthAnonGuard)
  @ThrottleGuest()
  mine(@CurrentUser() user: RequestUser): Promise<GuestReservationList> {
    return this.reservations.mine(user.id);
  }

  // ---- キャンセル待ち ----

  @Get('waitlist/:token')
  @ThrottleGuest()
  @Header('cache-control', 'no-store')
  readWait(@WaitToken() token: string): Promise<GuestWait> {
    return this.waitlist.read(token);
  }

  @Post('waitlist/:token/accept')
  @HttpCode(200)
  @ThrottleGuestWrite()
  acceptWait(
    @WaitToken() token: string,
    @ZodBody(guestWaitAcceptInput) input: z.output<typeof guestWaitAcceptInput>,
    @Caller() caller: GuestCaller,
  ): Promise<GuestCreateResult> {
    return this.waitlist.accept(token, input, caller);
  }

  @Post('waitlist/:token/leave')
  @HttpCode(200)
  @ThrottleGuestWrite()
  leaveWait(
    @WaitToken() token: string,
    @Caller() caller: GuestCaller,
  ): Promise<GuestWait> {
    return this.waitlist.leave(token, caller);
  }

  // ---- 仮押さえ → 確定 ----

  /** 日時や人数を選び直すたびに呼ぶので、書き込みの口より緩い */
  @Patch(':token/hold')
  @ThrottleGuest()
  changeHold(
    @ManageToken() token: string,
    @ZodBody(guestHoldChangeInput) input: z.output<typeof guestHoldChangeInput>,
    @Caller() caller: GuestCaller,
  ): Promise<GuestHold> {
    return this.booking.changeHold(token, input, caller);
  }

  @Delete(':token/hold')
  @HttpCode(200)
  @ThrottleGuest()
  async releaseHold(
    @ManageToken() token: string,
    @Caller() caller: GuestCaller,
  ): Promise<{ isReleased: true }> {
    await this.booking.releaseHold(token, caller);
    return { isReleased: true };
  }

  @Post(':token/confirm')
  @HttpCode(200)
  @ThrottleGuestWrite()
  confirm(
    @ManageToken() token: string,
    @ZodBody(guestConfirmInput) input: z.output<typeof guestConfirmInput>,
    @Caller() caller: GuestCaller,
  ): Promise<GuestCreateResult> {
    return this.booking.confirm(token, input, caller);
  }

  // ---- 確認・変更・取消 ----

  @Get(':token')
  @ThrottleGuest()
  @Header('cache-control', 'no-store')
  read(@ManageToken() token: string): Promise<GuestReservation> {
    return this.reservations.read(token);
  }

  @Patch(':token')
  @ThrottleGuestWrite()
  change(
    @ManageToken() token: string,
    @ZodBody(guestChangeInput) input: z.output<typeof guestChangeInput>,
    @Caller() caller: GuestCaller,
  ): Promise<GuestReservation> {
    return this.reservations.change(token, input, caller);
  }

  @Get(':token/slots')
  @ThrottleGuest()
  slots(
    @ManageToken() token: string,
    @ZodQuery(guestChangeSlotsInput)
    input: z.output<typeof guestChangeSlotsInput>,
  ): Promise<GuestSlots> {
    return this.reservations.slots(token, input);
  }

  @Get(':token/cancel-preview')
  @ThrottleGuest()
  @Header('cache-control', 'no-store')
  cancelPreview(@ManageToken() token: string): Promise<GuestCancelPreview> {
    return this.reservations.cancelPreview(token);
  }

  @Post(':token/cancel')
  @HttpCode(200)
  @ThrottleGuestWrite()
  cancel(
    @ManageToken() token: string,
    @ZodBody(guestCancelInput) input: z.output<typeof guestCancelInput>,
    @Caller() caller: GuestCaller,
  ): Promise<GuestReservation> {
    return this.reservations.cancel(token, input, caller);
  }

  @Post(':token/late')
  @HttpCode(200)
  @ThrottleGuestWrite()
  late(
    @ManageToken() token: string,
    @ZodBody(guestLateInput) { minutes }: z.output<typeof guestLateInput>,
    @Caller() caller: GuestCaller,
  ): Promise<GuestReservation> {
    return this.reservations.late(token, minutes, caller);
  }

  @Post(':token/reconfirm')
  @HttpCode(200)
  @ThrottleGuestWrite()
  reconfirm(
    @ManageToken() token: string,
    @Caller() caller: GuestCaller,
  ): Promise<GuestReservation> {
    return this.reservations.reconfirm(token, caller);
  }
}

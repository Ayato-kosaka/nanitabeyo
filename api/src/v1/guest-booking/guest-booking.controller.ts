import {
  Controller,
  Get,
  Header,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  type GuestBookingPage,
  type GuestBookingSummary,
  type GuestCalendar,
  type GuestCourseList,
  guestCoursesInput,
  guestCreateInput,
  type GuestCreateResult,
  type GuestHold,
  guestHoldInput,
  type GuestSlots,
  guestBookingInput,
  guestCalendarInput,
  guestSlotsInput,
  type GuestWait,
  guestWaitInput,
} from '@shared/contracts/guestBooking';
import type { z } from 'zod';
import {
  ThrottleGuest,
  ThrottleGuestWrite,
  ZodBody,
  ZodQuery,
} from '../../core/business';
import { GuestAvailability } from './guest-availability';
import { GuestBookingService } from './guest-booking.service';
import {
  Caller,
  type GuestCaller,
  OptionalGuestAuthGuard,
} from './guest-caller';
import { GuestCourses } from './guest-courses';
import { StoreKey, isStoreKey } from './guest-params';
import { GuestStores } from './guest-stores';
import { GuestWaitlistService } from './guest-waitlist.service';

/**
 * #2194 客が店の予約を見る口。会員登録もログインも要らない（店のサイトや検索から直接開く）。
 * 予約そのもの（`/v1/booking/:token`）は GuestReservationController。
 */
@Controller('v1/restaurants/:key/booking')
@UseGuards(OptionalGuestAuthGuard)
export class GuestBookingController {
  constructor(
    private readonly availability: GuestAvailability,
    private readonly courseChoices: GuestCourses,
    private readonly stores: GuestStores,
    private readonly booking: GuestBookingService,
    private readonly waitlist: GuestWaitlistService,
  ) {}

  /** いま予約できる店か。店のページが «予約する» を出すかどうかを決める。必ず 200 で返す */
  @Get()
  @ThrottleGuest()
  @Header('cache-control', 'public, max-age=15')
  summary(
    @Param('key') key: string,
    @ZodQuery(guestBookingInput) input: z.output<typeof guestBookingInput>,
  ): Promise<GuestBookingSummary> | GuestBookingSummary {
    if (!isStoreKey(key)) return { state: 'off' };
    return this.availability.summary(key, input);
  }

  @Get('page')
  @ThrottleGuest()
  page(
    @StoreKey() key: string,
    @Caller() caller: GuestCaller,
  ): Promise<GuestBookingPage> {
    return this.availability.page(key, caller.language);
  }

  /** コースの選択。選んだ料理の記載があるコースを先に並べ、選べないコースには理由を付ける */
  @Get('courses')
  @ThrottleGuest()
  courses(
    @StoreKey() key: string,
    @ZodQuery(guestCoursesInput) input: z.output<typeof guestCoursesInput>,
    @Caller() caller: GuestCaller,
  ): Promise<GuestCourseList> {
    return this.courseChoices.list(key, input, caller.language);
  }

  @Get('calendar')
  @ThrottleGuest()
  async calendar(
    @StoreKey() key: string,
    @ZodQuery(guestCalendarInput) input: z.output<typeof guestCalendarInput>,
  ): Promise<GuestCalendar> {
    const store = await this.stores.get(key);
    return this.availability.calendar(store, { ...input, ...partyOf(input) });
  }

  @Get('slots')
  @ThrottleGuest()
  async slots(
    @StoreKey() key: string,
    @ZodQuery(guestSlotsInput) input: z.output<typeof guestSlotsInput>,
  ): Promise<GuestSlots> {
    const store = await this.stores.get(key);
    return this.availability.slots(store, { ...input, ...partyOf(input) });
  }

  /** 席を 10 分押さえる。同じ id の送り直しでは 1 件しかできない */
  @Post('holds')
  @ThrottleGuestWrite()
  hold(
    @StoreKey() key: string,
    @ZodBody(guestHoldInput) input: z.output<typeof guestHoldInput>,
    @Caller() caller: GuestCaller,
  ): Promise<GuestHold> {
    return this.booking.hold(key, input, caller);
  }

  @Post('reservations')
  @ThrottleGuestWrite()
  create(
    @StoreKey() key: string,
    @ZodBody(guestCreateInput) input: z.output<typeof guestCreateInput>,
    @Caller() caller: GuestCaller,
  ): Promise<GuestCreateResult> {
    return this.booking.create(key, input, caller);
  }

  @Post('waitlist')
  @ThrottleGuestWrite()
  join(
    @StoreKey() key: string,
    @ZodBody(guestWaitInput) input: z.output<typeof guestWaitInput>,
    @Caller() caller: GuestCaller,
  ): Promise<GuestWait> {
    return this.waitlist.join(key, input, caller);
  }
}

/** 空きを見るときのコースは «全員が同じものを 1 つずつ» とみなす */
const partyOf = (input: { courseId?: string; partySize: number }) => ({
  courses: input.courseId
    ? [{ courseId: input.courseId, quantity: input.partySize }]
    : [],
});

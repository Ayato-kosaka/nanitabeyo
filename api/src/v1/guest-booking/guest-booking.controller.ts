import { Controller, Get, Header, Headers, Param } from '@nestjs/common';
import {
  type GuestBookingPage,
  type GuestBookingSummary,
  type GuestCalendar,
  type GuestSlots,
  guestBookingInput,
  guestCalendarInput,
  guestSlotsInput,
  guestStoreKeySchema,
} from '@shared/contracts/guestBooking';
import type { z } from 'zod';
import { notFound, ThrottleGuest, ZodQuery } from '../../core/business';
import { GuestAvailability } from './guest-availability';
import { GuestStores } from './guest-stores';
import { languageOf } from './translate';

/** 形の違う鍵は «そういう店は無い» と返す */
const StoreKey = () =>
  Param('key', {
    transform: (value: string) => {
      if (guestStoreKeySchema.safeParse(value).success) return value;
      throw notFound('STORE_NOT_FOUND');
    },
  });

/**
 * #2194 客が店の予約を見る口。会員登録もログインも要らない（店のサイトや検索から直接開く）。
 * 予約そのもの（`/v1/booking/:token`）は GuestReservationController。
 */
@Controller('v1/restaurants/:key/booking')
export class GuestBookingController {
  constructor(
    private readonly availability: GuestAvailability,
    private readonly stores: GuestStores,
  ) {}

  /** いま予約できる店か。店のページが «予約する» を出すかどうかを決める。必ず 200 で返す */
  @Get()
  @ThrottleGuest()
  @Header('cache-control', 'public, max-age=15')
  summary(
    @Param('key') key: string,
    @ZodQuery(guestBookingInput) input: z.output<typeof guestBookingInput>,
  ): Promise<GuestBookingSummary> | GuestBookingSummary {
    if (!guestStoreKeySchema.safeParse(key).success) return { state: 'off' };
    return this.availability.summary(key, input);
  }

  @Get('page')
  @ThrottleGuest()
  page(
    @StoreKey() key: string,
    @Headers('accept-language') language?: string,
  ): Promise<GuestBookingPage> {
    return this.availability.page(key, languageOf(language));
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
}

/** 空きを見るときのコースは «全員が同じものを 1 つずつ» とみなす */
const partyOf = (input: { courseId?: string; partySize: number }) => ({
  courses: input.courseId
    ? [{ courseId: input.courseId, quantity: input.partySize }]
    : [],
});

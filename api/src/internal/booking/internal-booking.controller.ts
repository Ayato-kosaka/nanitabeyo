import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { LedgerClock, OutboxDispatcher } from '../../core/ledger';
import { ChannelOutboundService } from '../../v1/business/channels/channel-outbound.service';
import { RemindersService } from '../../v1/business/messaging/reminders.service';
import { GuestNoticesService } from '../../v1/guest-notices/guest-notices.service';
import { OIDCGuard } from '../oidc.guard';

/** #2194 予約の裏方の処理。Cloud Tasks と定期の呼び出しだけが来る */
@Controller('internal/booking')
@UseGuards(OIDCGuard)
export class InternalBookingController {
  constructor(
    private readonly outbox: OutboxDispatcher,
    private readonly clock: LedgerClock,
    private readonly reminders: RemindersService,
    private readonly channels: ChannelOutboundService,
    private readonly notices: GuestNoticesService,
  ) {}

  /**
   * 送る時刻が来ているものを送る。何度呼んでもよい。
   * 操作の直後（Cloud Tasks）と、取りこぼしとやり直しのための 1 分ごとの定期の両方から呼ぶ
   */
  @Post('outbox/drain')
  @HttpCode(200)
  async drainOutbox(): Promise<{ sent: number }> {
    return { sent: await this.outbox.drain() };
  }

  /**
   * 時刻が来た台帳の処理（仮押さえと返事の期限・延長・自動の退店・毎日の締め）。
   * 1 分ごとの定期から呼ぶ。間が空いても、次に呼ばれたときに遅れたぶんまで進む
   */
  @Post('clock/run')
  @HttpCode(200)
  runClock(): Promise<{ applied: number }> {
    return this.clock.runAll();
  }

  /** 前日の確認。10 分ごとの定期から呼ぶ。何度呼んでも 1 通だけ */
  @Post('reminders')
  @HttpCode(200)
  sweepReminders(): Promise<{ queued: number }> {
    return this.reminders.sweep();
  }

  /** 来店後の投稿のお願い。1 時間ごとの定期から呼ぶ。何度呼んでも、1 件の予約に 1 回だけ */
  @Post('visit-followups')
  @HttpCode(200)
  sweepVisits(): Promise<{ queued: number }> {
    return this.notices.sweepVisits();
  }

  /** サイトに出す在庫の見回り。1 分ごとの定期から呼ぶ。直していない店には何もしない */
  @Post('channels/sweep')
  @HttpCode(200)
  sweepChannels(): Promise<{ queued: number }> {
    return this.channels.sweep();
  }
}

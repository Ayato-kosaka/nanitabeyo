import { Injectable } from '@nestjs/common';
import { BusinessTransaction } from '../../../core/business';
import { OutboxDispatcher } from '../../../core/ledger';
import { MessageDeliveryService } from './message-delivery.service';

const BATCH = 200;

/**
 * #2194 前日の確認。10 分ごとに呼ばれて、送る時刻が来た予約へ 1 通ずつ送る。
 *
 * 【設計】予約ごとに «この時刻に送る» を積まない。積むと、日時の変更・設定の時間の変更・
 * 乗り換えで入れた予約のたびに積み直しが要り、1 つ忘れるとその客にだけ届かない。
 */
@Injectable()
export class RemindersService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly delivery: MessageDeliveryService,
    private readonly dispatcher: OutboxDispatcher,
  ) {}

  /** 何度呼んでも、同じ予約の同じ日時には 1 通だけ */
  async sweep(): Promise<{ queued: number }> {
    let queued = 0;
    for (;;) {
      const rows = await this.findDue();
      for (const row of rows) {
        const id = await this.transaction.run((tx) =>
          this.delivery.queue(tx, {
            storeId: row.store_id,
            kind: 'reminder',
            reservationId: row.id,
            contact: {
              email: row.guest_email,
              phoneE164: row.guest_phone_e164,
            },
            language: row.guest_language,
            dedupeKey: row.dedupe_key,
          }),
        );
        if (id) queued += 1;
      }
      if (rows.length < BATCH) break;
    }
    if (queued > 0) this.dispatcher.kick();
    return { queued };
  }

  private findDue() {
    return this.transaction.db.$queryRaw<
      {
        id: string;
        store_id: string;
        guest_email: string | null;
        guest_phone_e164: string | null;
        guest_language: string;
        dedupe_key: string;
      }[]
    >`
      SELECT x.* FROM (
        SELECT b.id, b.store_id, b.guest_email::text AS guest_email, b.guest_phone_e164, b.guest_language, b.start_at,
          'reminder:' || b.id || ':' || extract(epoch FROM b.start_at)::bigint AS dedupe_key
        FROM business.stores t
          JOIN booking.store_settings s ON s.store_id = t.id AND s.remind_enabled
          JOIN booking.reservations b ON b.store_id = t.id AND b.status = 'confirmed'
            AND b.start_at > now() + interval '1 hour'
            AND b.start_at <= now() + make_interval(hours => s.remind_hours_before)
        WHERE t.status <> 'closed'
          -- 直前に取った客には、確定の知らせが着いたばかり
          AND b.confirmed_at < b.start_at - make_interval(hours => s.remind_hours_before)
          AND b.source NOT IN ('site_controller', 'walk_in', 'import')
          AND (b.guest_email IS NOT NULL OR b.guest_phone_e164 IS NOT NULL)
      ) x
      WHERE NOT EXISTS (SELECT 1 FROM booking.messages m WHERE m.dedupe_key = x.dedupe_key)
      ORDER BY x.start_at, x.id LIMIT ${BATCH}`;
  }
}

import { Injectable } from '@nestjs/common';
import { AGREEMENT_DOCUMENTS } from '@shared/domain/storeAgreements';
import type { PublishCheck } from '@shared/domain/storeSetup';
import { slotsOf } from '@shared/domain/ledger/select';
import { addDays, toServiceTime } from '@shared/domain/serviceDate';
import { conflict, type Tx } from '../../../core/business';
import { LedgerRepository } from '../../../core/ledger';
import { StorePublisher } from './store-publisher';

const LOOK_AHEAD_DAYS = 14;

export type PublishState = {
  checks: { check: PublishCheck; isOk: boolean }[];
  canPublish: boolean;
  firstOpening: { serviceDate: string; minute: number } | null;
};

/**
 * #2194 ネット受付を始めてよいか。1 つでも足りないと、客が予約した後に店が気づけない・
 * 客から連絡できない・本物の店でない、のどれかが起きる。
 */
@Injectable()
export class PublishChecks {
  constructor(
    private readonly publisher: StorePublisher,
    private readonly states: LedgerRepository,
  ) {}

  async read(
    tx: Tx,
    storeId: string,
    nowMs = Date.now(),
  ): Promise<PublishState> {
    const store = await this.publisher.readStore(tx, storeId);
    const { phone } = await this.publisher.readContact(tx, store);
    const firstOpening = await this.findFirstOpening(tx, storeId, nowMs);
    const [agreed, sellable, delivered] = await Promise.all([
      tx.agreements.findMany({
        where: {
          organization_id: store.organizationId,
          OR: AGREEMENT_DOCUMENTS.map(({ kind, version }) => ({
            kind,
            version,
          })),
        },
        select: { kind: true },
      }),
      tx.tables.count({
        where: {
          store_id: storeId,
          is_active: true,
          is_web_sellable: true,
          seat_types: { is_web_visible: true },
        },
      }),
      tx.alert_recipients.count({
        where: {
          organization_id: store.organizationId,
          OR: [{ store_id: storeId }, { store_id: null }],
          verified_at: { not: null },
          stopped_at: null,
        },
      }),
    ]);
    const checks: PublishState['checks'] = [
      { check: 'verified', isOk: store.isVerified },
      {
        check: 'agreement',
        isOk: AGREEMENT_DOCUMENTS.every(({ kind }) =>
          agreed.some((row) => row.kind === kind),
        ),
      },
      { check: 'open_slots', isOk: firstOpening !== null },
      { check: 'seat_types', isOk: sellable > 0 },
      { check: 'phone', isOk: phone !== null },
      { check: 'alert_delivered', isOk: delivered > 0 },
      { check: 'not_closed', isOk: store.status !== 'closed' },
    ];
    return {
      checks,
      canPublish: checks.every((item) => item.isOk),
      firstOpening,
    };
  }

  async assertReady(tx: Tx, storeId: string): Promise<void> {
    const { checks, canPublish } = await this.read(tx, storeId);
    if (canPublish) return;
    throw conflict('NOT_READY_TO_PUBLISH', undefined, {
      missing: checks.filter((item) => !item.isOk).map((item) => item.check),
    });
  }

  /** この先 14 日で、2 名の客が最初に取れる日と時刻。無ければ «公開したのに満席» に見える */
  private async findFirstOpening(
    tx: Tx,
    storeId: string,
    nowMs: number,
  ): Promise<PublishState['firstOpening']> {
    const { timeZone, settings } = await this.states.readHead(tx, storeId);
    const today = toServiceTime(
      new Date(nowMs),
      timeZone,
      settings.dayEndHour,
    ).serviceDate;
    const dates = Array.from({ length: LOOK_AHEAD_DAYS + 1 }, (_, index) =>
      addDays(today, index),
    );
    const states = await this.states.loadDays(tx, storeId, dates, 0);
    for (const state of states) {
      const open = {
        ...state,
        settings: {
          ...state.settings,
          webEnabled: true,
          webPausedUntilMs: null,
        },
      };
      const slot = slotsOf(open, {
        nowMs,
        channel: 'web',
        partySize: Math.max(
          settings.webMinParty,
          Math.min(2, settings.webMaxParty),
        ),
      }).slots.find((item) => item.isAvailable);
      if (slot) return { serviceDate: state.serviceDate, minute: slot.minute };
    }
    return null;
  }
}

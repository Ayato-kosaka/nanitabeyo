import { Injectable } from '@nestjs/common';
import type {
  receptionInput,
  ReceptionPreview,
  StoreReception,
} from '@shared/contracts/stores';
import { slotsOf } from '@shared/domain/ledger/select';
import type { LedgerState } from '@shared/domain/ledger/types';
import { addDays, dayOfWeek, toServiceTime } from '@shared/domain/serviceDate';
import type { z } from 'zod';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { LedgerRepository, LedgerWriter } from '../../../core/ledger';
import { PublishChecks } from './publish-checks';
import { revisionOf } from './store-values';

type Input = z.output<typeof receptionInput>;
type Rules = Omit<Input, 'revision'>;

/** 何人で見せるか。2 名は «いちばん多い予約»、4 名は «卓が足りなくなり始める» 人数 */
const PREVIEW_PARTIES = [2, 4];

/** #2194 ネット受付の規則 */
@Injectable()
export class ReceptionService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerWriter,
    private readonly states: LedgerRepository,
    private readonly checks: PublishChecks,
    private readonly audit: AuditService,
  ) {}

  read(store: StoreContext): Promise<StoreReception> {
    return this.readIn(this.transaction.db, store);
  }

  private async readIn(tx: Tx, store: StoreContext): Promise<StoreReception> {
    const row = await tx.store_settings.findUniqueOrThrow({
      where: { store_id: store.storeId },
    });
    const durations = await tx.duration_rules.findMany({
      where: { store_id: store.storeId, service_period_id: null },
      orderBy: [{ min_party: 'asc' }, { id: 'asc' }],
    });
    const rules = {
      webEnabled: row.web_enabled,
      webConfirmMode: row.web_confirm_mode as Rules['webConfirmMode'],
      requestExpireHours: row.request_expire_hours,
      webMinParty: row.web_min_party,
      webMaxParty: row.web_max_party,
      webLeadMinutes: row.web_lead_minutes,
      webMaxDaysAhead: row.web_max_days_ahead,
      webChangeDeadlineMinutes: row.web_change_deadline_minutes,
      slotMinutes: row.slot_minutes as Rules['slotMinutes'],
      defaultDurationMinutes: row.default_duration_minutes,
      turnoverMinutes: row.turnover_minutes,
      durations: durations.map((rule) => ({
        minParty: rule.min_party,
        maxParty: rule.max_party,
        durationMinutes: rule.duration_minutes,
        shortMinutes: rule.short_minutes,
      })),
      arrivalMaxGroups: row.arrival_max_groups,
      arrivalMaxCovers: row.arrival_max_covers,
      concurrentMaxCovers: row.concurrent_max_covers,
      waitlistEnabled: row.waitlist_enabled,
      freezeMinutesBeforeOpen: row.freeze_minutes_before_open,
      cancelPolicyText: row.cancel_policy_text,
      guestNotePrompt: row.guest_note_prompt,
    } satisfies Rules;
    return {
      revision: revisionOf(rules),
      ...rules,
      webPausedUntilMs: row.web_paused_until?.getTime() ?? null,
      isVerified: store.isVerified,
    };
  }

  async save(store: StoreContext, input: Input): Promise<StoreReception> {
    const { storeId } = store;
    const seq = await this.transaction.run(async (tx) => {
      const changed = await this.ledger.noteStructureChange(
        tx,
        storeId,
        'table',
        storeId,
      );
      const before = await this.readIn(tx, store);
      if (before.revision !== input.revision)
        throw conflict('EDITED_BY_OTHERS');
      // 受付を始めるときだけ、公開できる条件を見る。始めている店の設定の直しは止めない
      if (input.webEnabled && !before.webEnabled) {
        await this.checks.assertReady(tx, storeId);
      }
      await this.writeRules(tx, storeId, input);
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId,
        action: 'store.reception_changed',
        targetType: 'store',
        targetId: storeId,
        detail: {
          webEnabled: input.webEnabled,
          webConfirmMode: input.webConfirmMode,
          webMaxParty: input.webMaxParty,
          slotMinutes: input.slotMinutes,
          freezeMinutesBeforeOpen:
            input.freezeMinutesBeforeOpen ?? before.freezeMinutesBeforeOpen,
        },
      });
      return changed;
    });
    this.ledger.announce(storeId, seq);
    return this.read(store);
  }

  async writeRules(
    tx: Tx,
    storeId: string,
    rules: Partial<Rules>,
  ): Promise<void> {
    await tx.store_settings.update({
      where: { store_id: storeId },
      data: {
        web_enabled: rules.webEnabled,
        web_confirm_mode: rules.webConfirmMode,
        request_expire_hours: rules.requestExpireHours,
        web_min_party: rules.webMinParty,
        web_max_party: rules.webMaxParty,
        web_lead_minutes: rules.webLeadMinutes,
        web_max_days_ahead: rules.webMaxDaysAhead,
        web_change_deadline_minutes: rules.webChangeDeadlineMinutes,
        slot_minutes: rules.slotMinutes,
        default_duration_minutes: rules.defaultDurationMinutes,
        turnover_minutes: rules.turnoverMinutes,
        arrival_max_groups: rules.arrivalMaxGroups,
        arrival_max_covers: rules.arrivalMaxCovers,
        concurrent_max_covers: rules.concurrentMaxCovers,
        waitlist_enabled: rules.waitlistEnabled,
        freeze_minutes_before_open: rules.freezeMinutesBeforeOpen,
        cancel_policy_text: rules.cancelPolicyText,
        guest_note_prompt: rules.guestNotePrompt,
        updated_at: new Date(),
        lock_no: { increment: 1 },
      },
      select: { store_id: true },
    });
    if (!rules.durations) return;
    // 時間帯ごとの滞在（service_period_id つき）は、この画面では直さないので残す
    await tx.duration_rules.deleteMany({
      where: { store_id: storeId, service_period_id: null },
    });
    await tx.duration_rules.createMany({
      data: rules.durations.map((rule) => ({
        store_id: storeId,
        min_party: rule.minParty,
        max_party: rule.maxParty,
        duration_minutes: rule.durationMinutes,
        short_minutes: rule.shortMinutes,
      })),
    });
  }

  /** «この設定だと、客からこう見える»。いまの予約と卓で、客の予約ページと同じ関数に通す。何も書かない */
  async preview(store: StoreContext, input: Input): Promise<ReceptionPreview> {
    const { db } = this.transaction;
    const nowMs = Date.now();
    const settings = await db.store_settings.findUniqueOrThrow({
      where: { store_id: store.storeId },
      select: { day_end_hour: true },
    });
    const tomorrow = addDays(
      toServiceTime(new Date(nowMs), store.timezone, settings.day_end_hour)
        .serviceDate,
      1,
    );
    const saturday = addDays(tomorrow, (6 - dayOfWeek(tomorrow) + 7) % 7);
    const dates = [...new Set([tomorrow, saturday])];
    const days: ReceptionPreview['days'][number][] = [];
    for (const serviceDate of dates) {
      const state = await this.states.loadState(
        db,
        store.storeId,
        serviceDate,
        0,
      );
      const next = withRules(state, input);
      for (const partySize of PREVIEW_PARTIES) {
        days.push({
          serviceDate,
          partySize,
          before: webMinutes(state, partySize, nowMs),
          after: webMinutes(next, partySize, nowMs),
        });
      }
    }
    return { days };
  }
}

/** 受付を始める前・止めている間でも «始めたらこう見える» を出す */
function webMinutes(
  state: LedgerState,
  partySize: number,
  nowMs: number,
): number[] {
  const open = {
    ...state,
    settings: { ...state.settings, webEnabled: true, webPausedUntilMs: null },
  };
  return slotsOf(open, { nowMs, channel: 'web', partySize })
    .slots.filter((slot) => slot.isAvailable)
    .map((slot) => slot.minute);
}

function withRules(state: LedgerState, input: Input): LedgerState {
  const { durations, revision: _revision, ...settings } = input;
  return {
    ...state,
    settings: { ...state.settings, ...settings },
    durationRules: [
      ...state.durationRules.filter((rule) => rule.servicePeriodId !== null),
      ...durations.map((rule) => ({ ...rule, servicePeriodId: null })),
    ],
  };
}

import { Injectable } from '@nestjs/common';
import type {
  VoiceSettings,
  VoiceSettingsInput,
  VoiceTrialSetup,
} from '@shared/contracts/voice';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { LiveCallsService } from './live/live-calls.service';
import {
  confirmModeOf,
  settingsOf,
  VoiceStoreService,
} from './voice-store.service';

/** #2194 店ごとの、電話の受け答えの設定 */
@Injectable()
export class VoiceSettingsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly stores: VoiceStoreService,
    private readonly audit: AuditService,
    private readonly lives: LiveCallsService,
  ) {}

  async read(store: StoreContext): Promise<VoiceSettings> {
    const [profile, phone] = await Promise.all([
      this.stores.read(store),
      this.transaction.db.phone_numbers.findFirst({
        where: {
          store_id: store.storeId,
          status: { in: ['active', 'pending'] },
        },
        // active が先に来る
        orderBy: [{ status: 'asc' }, { created_at: 'asc' }],
      }),
    ]);
    const { settings, guestStore, today, reception, pageFacts } = profile;
    return {
      ...settings,
      storeName: guestStore.name,
      isPractice: guestStore.isDemo,
      reception,
      webMaxParty: today.settings.webMaxParty,
      phone: phone && {
        e164: phone.phone_e164,
        isActive: phone.status === 'active',
        hasReceived: phone.forwarding_verified_at !== null,
      },
      pageFacts: pageFacts.map(({ label, answer }) => ({ label, answer })),
    };
  }

  async readForTrial(store: StoreContext): Promise<VoiceTrialSetup> {
    const { settings, reception } = await this.stores.read(store);
    return {
      isPractice: store.isDemo,
      reception,
      voiceName: settings.voiceName,
      speakingRate: settings.speakingRate,
      confirmMode: confirmModeOf(store, settings),
      live: await this.lives.state(store.storeId),
      isLiveMock: this.lives.isMock,
    };
  }

  async write(
    store: StoreContext,
    input: VoiceSettingsInput,
  ): Promise<VoiceSettings> {
    const { storeId, organizationId, isDemo } = store;
    await this.requireOtherPhone(storeId, input.transferPhoneE164);
    await this.transaction.run(async (tx) => {
      const key = { store_id: storeId };
      const row = await tx.voice_settings.findUnique({ where: key });
      const before = settingsOf(row, isDemo);
      const { count } = await tx.voice_settings.updateMany({
        where: { ...key, lock_no: input.lockNo },
        data: {
          ...toColumns(input),
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
      });
      if (count === 0) {
        const { count: created } =
          input.lockNo === 0
            ? await tx.voice_settings.createMany({
                data: { ...key, ...toColumns(input), lock_no: 1 },
                skipDuplicates: true,
              })
            : { count: 0 };
        if (created === 0) throw conflict('EDITED_BY_OTHERS');
      }
      await this.recordChange(tx, { storeId, organizationId }, before, input);
    });
    return this.read(store);
  }

  /** つなぎ先が店の番号だと、転送された電話をまた AI が取り、つながらないまま輪になる */
  private async requireOtherPhone(storeId: string, phone: string | null) {
    if (phone === null) return;
    const { db } = this.transaction;
    const [{ guestStore }, own] = await Promise.all([
      this.stores.read({ storeId, isDemo: false }),
      db.phone_numbers.count({ where: { phone_e164: phone } }),
    ]);
    const digits = (value: string) =>
      value.replace(/[^\d+]/g, '').replace(/^\+81/, '0');
    const isStorePhone =
      guestStore.phone !== null && digits(guestStore.phone) === digits(phone);
    if (isStorePhone || own > 0) throw unprocessable('VOICE_TRANSFER_LOOP');
  }

  /** 変えた項目の名前だけを残す。番号と答えの文は履歴に入れない */
  private async recordChange(
    tx: Tx,
    store: { storeId: string; organizationId: string },
    before: VoiceSettingsInput,
    after: VoiceSettingsInput,
  ): Promise<void> {
    const changed = (
      Object.keys(toColumns(after)) as (keyof ReturnType<typeof toColumns>)[]
    ).filter(
      (column) =>
        JSON.stringify(toColumns(before)[column]) !==
        JSON.stringify(toColumns(after)[column]),
    );
    if (changed.length === 0) return;
    await this.audit.record(tx, {
      ...store,
      action: 'settings.voice_changed',
      targetType: 'store',
      targetId: store.storeId,
      detail: { changed, confirmMode: after.confirmMode },
    });
  }
}

const toColumns = (input: VoiceSettingsInput) => ({
  is_enabled: input.isAnswering,
  confirm_mode: input.confirmMode,
  greeting_name: input.greetingName,
  greeting_extra: input.greetingExtra,
  max_party: input.maxParty,
  ask: {
    children: input.ask.children,
    seat: input.ask.seat,
    course: input.ask.course,
    allergies: input.ask.allergies,
  },
  allow_change: input.allowChange,
  allow_cancel: input.allowCancel,
  transfer_phone_e164: input.transferPhoneE164,
  transfer_hours: input.transferHours.map((hours) => ({
    daysOfWeek: hours.daysOfWeek,
    startMinute: hours.startMinute,
    endMinute: hours.endMinute,
  })),
  facts: input.facts.map(({ keywords, answer }) => ({ keywords, answer })),
  transcript_days: input.transcriptDays,
  voice_name: input.voiceName,
  speaking_rate: input.speakingRate,
});

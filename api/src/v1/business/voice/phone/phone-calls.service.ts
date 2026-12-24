import { Injectable } from '@nestjs/common';
import { runVoiceTool } from '@shared/domain/voice';
import { JA } from '@shared/domain/voice/say.ja';
import {
  BusinessContextService,
  BusinessTransaction,
} from '../../../../core/business';
import { uuidFrom } from '../../../../core/business/content-hash';
import { AppLoggerService } from '../../../../core/logger/logger.service';
import { LiveCallsService } from '../live/live-calls.service';
import { VoiceCallsService } from '../voice-calls.service';
import { VoiceStoreService } from '../voice-store.service';
import { PhoneConfig } from './phone-config';
import {
  connectToAi,
  connectToStaff,
  type Ncco,
  NOT_ANSWERED,
  talk,
  toE164,
} from './vonage';

/**
 * #2194 店の番号にかかってきた電話。AI とつなぎ、つなげないときは店の人か案内の音声へ回す。
 *
 * 【設計】ここの返事が遅い・失敗すると、客には呼び出し音か無音しか聞こえない。だから何が起きても、
 * 客に話しかける進め方（NCCO）を返す。
 */
@Injectable()
export class PhoneCallsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly context: BusinessContextService,
    private readonly lives: LiveCallsService,
    private readonly calls: VoiceCallsService,
    private readonly stores: VoiceStoreService,
    private readonly config: PhoneConfig,
    private readonly logger: AppLoggerService,
  ) {}

  /** 着信。同じ通話の 2 回目（送り直し）は、同じ通話につなぐ */
  async answer(incoming: {
    from?: string;
    to?: string;
    uuid: string;
  }): Promise<Ncco> {
    const callId = uuidFrom('vonage', incoming.uuid);
    try {
      return await this.route(callId, incoming);
    } catch (error) {
      this.logger.error('PhoneAnswerFailed', 'PhoneCalls', {
        callId,
        name: error instanceof Error ? error.name : 'unknown',
      });
      return [talk(JA.cannotTakeCall.text)];
    }
  }

  private async route(
    callId: string,
    { from, to, uuid }: { from?: string; to?: string; uuid: string },
  ): Promise<Ncco> {
    const { db } = this.transaction;
    const callerPhoneE164 = toE164(from);
    const storePhoneE164 = toE164(to) ?? '';
    const [number, isOwnNumber] = await Promise.all([
      db.phone_numbers.findFirst({
        where: { phone_e164: storePhoneE164, status: 'active' },
        select: {
          id: true,
          forwarding_verified_at: true,
          stores: {
            select: {
              id: true,
              is_demo: true,
              voice_settings: {
                select: { is_enabled: true, paused_until: true },
              },
            },
          },
        },
      }),
      callerPhoneE164 === null
        ? 0
        : db.phone_numbers.count({ where: { phone_e164: callerPhoneE164 } }),
    ]);
    if (!number) return [talk(JA.cannotTakeCall.text)];
    // こちらから店の人へかけた電話が、店の転送で戻ってきた。もう一度つなぐと輪になる
    if (isOwnNumber > 0) return [talk(JA.noAnswerNoted.text)];
    const { stores: row } = number;
    const store = { storeId: row.id, isDemo: row.is_demo };
    if (!number.forwarding_verified_at) {
      await db.phone_numbers.update({
        where: { id: number.id },
        data: { forwarding_verified_at: new Date() },
        select: { id: true },
      });
    }
    const profile = await this.stores.read(store);
    const isOn =
      row.voice_settings?.is_enabled === true &&
      !(
        row.voice_settings.paused_until &&
        row.voice_settings.paused_until.getTime() > Date.now()
      );
    if (isOn && (await this.lives.state(store.storeId)) !== 'not_configured') {
      const opened = await this.lives.open(store, {
        id: callId,
        channel: 'phone',
        callerPhoneE164,
        confirmMode: profile.settings.confirmMode,
        startedBy: null,
        providerCallId: uuid,
      });
      if ('ticket' in opened)
        return [connectToAi(this.config.baseUrl, callId, opened.ticket)];
      this.logger.warn('PhoneLimitReached', 'PhoneCalls', {
        storeId: store.storeId,
        reason: opened.refused,
      });
    }
    // AI が受けない電話。店の人へつなぐか、かけてきた番号を受付箱に残して終える
    const isNoted = await this.noteMissed(store, callId, uuid, callerPhoneE164);
    const { transferPhoneE164 } = profile.settings;
    if (transferPhoneE164 && this.stores.isTransferOpen(profile, Date.now())) {
      return [
        talk(JA.transferring.text),
        connectToStaff({
          baseUrl: this.config.baseUrl,
          callId,
          fromE164: storePhoneE164,
          toE164: transferPhoneE164,
        }),
      ];
    }
    return [talk((isNoted ? JA.noAnswerNoted : JA.cannotTakeCall).text)];
  }

  /** 店の人の電話を鳴らした結果。出なかったら、かけてきた人にそう伝える */
  async afterTransfer(callId: string, status: string): Promise<Ncco> {
    if (!NOT_ANSWERED.includes(status)) return [];
    const { count } = await this.transaction.db.calls.updateMany({
      where: { id: callId, outcome: 'transferred' },
      data: { outcome: 'message' },
    });
    return [talk((count > 0 ? JA.noAnswerNoted : JA.cannotTakeCall).text)];
  }

  /** 音声の線がつながる前に切れた通話を閉じる。つながった通話は、線が切れたときに閉じる */
  async hungUp(uuid: string): Promise<void> {
    const call = await this.transaction.db.calls.findFirst({
      where: {
        provider_call_id: uuid,
        ended_at: null,
        usage: { path: ['ticket', 'untilMs'], gt: 0 },
      },
      select: {
        id: true,
        store_id: true,
        stores: { select: { is_demo: true } },
      },
    });
    if (!call) return;
    const store = { storeId: call.store_id, isDemo: call.stores.is_demo };
    await this.runAsAi(call.id, () =>
      this.calls.step(
        store,
        call.id,
        (session, env) =>
          runVoiceTool(session, 'transfer_or_end', { action: 'end' }, env),
        'hung_up',
      ),
    );
  }

  /** @returns かけてきた番号を、店へ残せたか */
  private async noteMissed(
    store: { storeId: string; isDemo: boolean },
    callId: string,
    providerCallId: string,
    callerPhoneE164: string | null,
  ): Promise<boolean> {
    const isNew = await this.calls.openMissed(store, {
      id: callId,
      providerCallId,
      callerPhoneE164,
    });
    if (!isNew) return callerPhoneE164 !== null;
    const done = await this.runAsAi(callId, () =>
      this.calls.step(
        store,
        callId,
        async (session, env) => {
          const { session: noted, result } = await runVoiceTool(
            session,
            'take_message',
            { kind: 'callback', body: 'AI が応対できなかった電話です' },
            env,
          );
          const { session: ended } = await runVoiceTool(
            noted,
            'transfer_or_end',
            { action: 'end' },
            env,
          );
          return { session: ended, result: result.ok };
        },
        'not_answered',
      ),
    );
    return done?.result ?? false;
  }

  private runAsAi<T>(callId: string, work: () => Promise<T>): Promise<T> {
    return this.context.runAs({ kind: 'voice_ai', callId }, work);
  }
}

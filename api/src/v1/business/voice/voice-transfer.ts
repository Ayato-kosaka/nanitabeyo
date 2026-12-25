import { Injectable } from '@nestjs/common';
import { JA } from '@shared/domain/voice/say.ja';
import { BusinessTransaction } from '../../../core/business';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { PhoneConfig } from './phone/phone-config';
import { connectToStaff, type Ncco, redirectCall, talk } from './phone/vonage';
import { VoiceStoreService } from './voice-store.service';

/**
 * #2194 店の人の電話につなぐ相手。
 *
 * 【設計】本物の電話を動かすのは、電話の会社の通話 ID を持つ通話だけ。画面で試した通話では
 * «つながった» と答えるだけで、店の電話を鳴らさない（画面に «お試し» と出す）。
 */
@Injectable()
export class VoiceTransfer {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly config: PhoneConfig,
    private readonly stores: VoiceStoreService,
    private readonly logger: AppLoggerService,
  ) {}

  /**
   * 店の人の電話を鳴らす。出たかどうかは待たない（出なければ、鳴らし終えたあとに電話の会社が尋ねてきて、
   * phone-calls.service が «出られない» と伝える。伝言は、つなぐ前に残してある）
   */
  async connect({
    callId,
    toPhoneE164,
  }: {
    callId: string;
    toPhoneE164: string;
  }): Promise<'connected' | 'no_answer'> {
    const call = await this.findPhoneCall(callId);
    if (!call) return 'connected';
    const isMoved = await this.redirect(callId, call.providerCallId, [
      talk(JA.transferring.text),
      connectToStaff({
        baseUrl: this.config.baseUrl,
        callId,
        fromE164: call.storePhoneE164,
        toE164: toPhoneE164,
      }),
    ]);
    return isMoved ? 'connected' : 'no_answer';
  }

  /** AI が続けられない。店の人へつなぐ時間ならつなぎ、そうでなければ案内を流して終える */
  async takeOver(callId: string): Promise<void> {
    const call = await this.findPhoneCall(callId);
    if (!call) return;
    const profile = await this.stores.read(call.store);
    const { transferPhoneE164 } = profile.settings;
    if (transferPhoneE164 && this.stores.isTransferOpen(profile, Date.now())) {
      await this.connect({ callId, toPhoneE164: transferPhoneE164 });
      return;
    }
    await this.redirect(callId, call.providerCallId, [
      talk(JA.cannotTakeCall.text),
    ]);
  }

  private async findPhoneCall(callId: string) {
    const call = await this.transaction.db.calls.findUnique({
      where: { id: callId },
      select: {
        channel: true,
        provider_call_id: true,
        stores: {
          select: {
            id: true,
            is_demo: true,
            phone_numbers: {
              where: { status: 'active' },
              select: { phone_e164: true },
              orderBy: { created_at: 'asc' },
              take: 1,
            },
          },
        },
      },
    });
    const phone = call?.stores.phone_numbers[0];
    if (call?.channel !== 'phone' || !call.provider_call_id || !phone)
      return null;
    return {
      providerCallId: call.provider_call_id,
      storePhoneE164: phone.phone_e164,
      store: { storeId: call.stores.id, isDemo: call.stores.is_demo },
    };
  }

  private async redirect(
    callId: string,
    providerCallId: string,
    ncco: Ncco,
  ): Promise<boolean> {
    const { account } = this.config;
    if (!account) return false;
    try {
      await redirectCall(account, providerCallId, ncco);
      return true;
    } catch (error) {
      this.logger.error('VoiceTransferFailed', 'VoiceTransfer', {
        callId,
        code: error instanceof Error ? error.message.slice(0, 40) : 'unknown',
      });
      return false;
    }
  }
}

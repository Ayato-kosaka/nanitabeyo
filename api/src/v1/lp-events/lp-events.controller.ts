import { randomUUID } from 'node:crypto';
import { Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { lpEventsInput } from '@shared/contracts/lpEvents';
import type { z } from 'zod';
import {
  PublicBusinessRoute,
  ThrottleGuest,
  ZodBody,
} from '../../core/business';
import { env } from '../../core/config/env';
import { AcceptsUnstorableText } from '../../core/interceptors/storable-text.interceptor';
import { AppLoggerService } from '../../core/logger/logger.service';

/** 検索エンジンと、リンクの紹介を作る機械。人の閲覧数に含めない */
const ROBOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless/i;

/**
 * #2194 紹介サイトの計測の受付。アプリの行動の記録（frontend_event_logs）と同じ場所に残す。
 *
 * 【設計】別の表を作らない。広告 → 紹介サイト → アプリの利用を、1 つの表で続けて数えるため。
 * IP アドレスとブラウザーの名前は記録しない（自動の閲覧の判定にだけ使う）。
 */
@Controller('v1/lp/events')
export class LpEventsController {
  constructor(private readonly logger: AppLoggerService) {}

  @Post()
  @HttpCode(204)
  @ThrottleGuest()
  @PublicBusinessRoute('紹介サイトの閲覧者が、ログインせずに送る')
  @AcceptsUnstorableText('決めた文字だけを項目ごとに受け取る（lpEventsInput）')
  async receive(
    @ZodBody(lpEventsInput) input: z.output<typeof lpEventsInput>,
    @Headers('user-agent') agent = '',
  ): Promise<void> {
    if (ROBOT.test(agent)) return;
    const { events, path, site, ...visit } = input;
    const now = Date.now();
    const last = Math.max(...events.map((event) => event.atMs));
    for (const { name, atMs, ...detail } of events) {
      await this.logger.logFrontendEvent({
        id: randomUUID(),
        user_id: null,
        event_name: `lp_${name}`,
        path_name: path,
        payload: {
          site,
          visit_id: visit.visitId,
          language: visit.language,
          viewport: visit.viewport,
          referrer_host: visit.referrerHost ?? null,
          utm_source: visit.utm.source ?? null,
          utm_medium: visit.utm.medium ?? null,
          utm_campaign: visit.utm.campaign ?? null,
          elapsed_ms: atMs,
          target: detail.id ?? null,
          section: detail.section ?? null,
          lcp_ms: detail.lcpMs ?? null,
          inp_ms: detail.inpMs ?? null,
          cls_milli: detail.clsMilli ?? null,
        },
        error_level: 'log',
        // 端末の時計は合っていないことがある。受信した時刻から、最後の操作との差だけ戻す
        created_at: new Date(now - (last - atMs)).toISOString(),
        created_app_version: `lp-${site}`,
        created_commit_id: env.API_COMMIT_ID,
      });
    }
  }
}

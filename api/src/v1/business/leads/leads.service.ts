import { Injectable } from '@nestjs/common';
import {
  type createLeadInput,
  LEAD_RETENTION_DAYS,
  type leadListInput,
  type LeadStatus,
  type LeadView,
  type updateLeadInput,
} from '@shared/contracts/leads';
import type { Page } from '@shared/contracts/common';
import type { z } from 'zod';
import type { leads as LeadRow } from '../../../../../shared/prisma/client';
import {
  BusinessTransaction,
  notFound,
  tooManyRequests,
} from '../../../core/business';
import { AppLoggerService } from '../../../core/logger/logger.service';

type Input = z.output<typeof createLeadInput>;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MAX_PER_EMAIL_A_DAY = 5;
const MAX_AN_HOUR = 200;
const SPAM_RETENTION_DAYS = 30;
/** 3 項目を読んで入力するには足りない時間 */
const FASTEST_HUMAN_MS = 2_000;
const MAX_LINKS = 3;
const LIST_STATUSES: Record<
  z.output<typeof leadListInput>['status'],
  LeadStatus[]
> = {
  open: ['new', 'in_progress'],
  closed: ['won', 'lost'],
  spam: ['spam'],
};

/**
 * #2194 サイトからの申込みの受付と、運営の対応。
 *
 * 【設計】自動投稿の疑いは «断らず» 迷惑の状態で保存し、返事も通常と同じにする。断ると、自動投稿の側に
 * 避け方を教えることになり、パスワード管理ソフトが隠し欄まで埋めた本物の申込みは失われる。
 */
@Injectable()
export class LeadsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly logger: AppLoggerService,
  ) {}

  async receive(input: Input): Promise<void> {
    const now = new Date();
    const isSpam = looksAutomated(input);
    const days = isSpam ? SPAM_RETENTION_DAYS : LEAD_RETENTION_DAYS;
    const values = {
      store_name: input.storeName,
      contact_name: input.contactName,
      email: input.email,
      phone_e164: input.phone,
      message: input.message,
      landing_path: input.landingPath,
      referrer_host: input.referrerHost,
      utm: input.utm,
      consented_at: now,
      privacy_version: input.privacyVersion,
      status: isSpam ? 'spam' : 'new',
      purge_after: new Date(now.getTime() + days * DAY_MS),
      updated_at: now,
    };
    const isNew = await this.transaction.run(async (tx) => {
      // 同時に届いても上限を超えないように、数えてから書くまでを 1 件ずつにする
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('business.leads'))`;
      // 応答が届かず、申込者が内容を変更して送信し直した場合。対応を始めた後は変更しない
      const corrected = await tx.leads.updateMany({
        where: { id: input.id, status: { in: ['new', 'spam'] } },
        data: values,
      });
      if (corrected.count > 0) return false;
      if (await tx.leads.count({ where: { id: input.id } })) return false;
      const fromSameEmail = await tx.leads.count({
        where: {
          email: input.email,
          received_at: { gte: new Date(now.getTime() - DAY_MS) },
        },
      });
      const inLastHour = await tx.leads.count({
        where: { received_at: { gte: new Date(now.getTime() - HOUR_MS) } },
      });
      if (fromSameEmail >= MAX_PER_EMAIL_A_DAY || inLastHour >= MAX_AN_HOUR) {
        throw tooManyRequests('TOO_MANY_REQUESTS', 'too many leads', {
          retryAfterSeconds: 3600,
        });
      }
      await tx.leads.create({
        data: { ...values, id: input.id, received_at: now },
        select: { id: true },
      });
      return true;
    });
    // ⚠️ ID 以外を記録しない
    if (isNew && !isSpam) {
      this.logger.log('BusinessLeadReceived', 'Leads', { lead_id: input.id });
    }
  }

  async list(input: z.output<typeof leadListInput>): Promise<Page<LeadView>> {
    const rows = await this.transaction.db.leads.findMany({
      where: { status: { in: LIST_STATUSES[input.status] } },
      // 未対応は待たせている順、対応済みは新しい順
      orderBy: [
        { received_at: input.status === 'open' ? 'asc' : 'desc' },
        { id: 'asc' },
      ],
      take: input.limit + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, input.limit);
    return {
      items: items.map(toView),
      nextCursor: rows.length > input.limit ? (items.at(-1)?.id ?? null) : null,
    };
  }

  async update(
    id: string,
    operatorId: string,
    input: z.output<typeof updateLeadInput>,
  ): Promise<LeadView> {
    return this.transaction.run(async (tx) => {
      const lead = await tx.leads.findUnique({ where: { id } });
      if (!lead || lead.purged_at) throw notFound('NOT_FOUND', 'lead');
      const hasFirstReply = input.hasReplied && !lead.first_replied_at;
      const status =
        input.status ??
        (hasFirstReply && lead.status === 'new' ? 'in_progress' : undefined);
      return toView(
        await tx.leads.update({
          where: { id },
          data: {
            status,
            operator_note: input.operatorNote,
            first_replied_at: hasFirstReply ? new Date() : undefined,
            assigned_to: operatorId,
            updated_at: new Date(),
            // 迷惑と判定したものを申込みへ戻したら、保存期間も申込みに合わせる
            purge_after:
              lead.status === 'spam' && status && status !== 'spam'
                ? new Date(
                    lead.received_at.getTime() + LEAD_RETENTION_DAYS * DAY_MS,
                  )
                : undefined,
          },
        }),
      );
    });
  }

  /** 保存期間を過ぎた申込みから、だれかが分かる項目を削除する。件数・時刻・結果は残す */
  async purge(): Promise<number> {
    const now = new Date();
    const { count } = await this.transaction.db.leads.updateMany({
      where: { purged_at: null, purge_after: { lte: now } },
      data: {
        store_name: null,
        contact_name: null,
        email: null,
        phone_e164: null,
        message: null,
        operator_note: null,
        purged_at: now,
        updated_at: now,
      },
    });
    return count;
  }
}

function looksAutomated(input: Input): boolean {
  const links = input.message?.match(/https?:\/\//gi)?.length ?? 0;
  return (
    input.website !== '' ||
    input.elapsedMs < FASTEST_HUMAN_MS ||
    links >= MAX_LINKS ||
    /https?:\/\//i.test(`${input.storeName} ${input.contactName}`)
  );
}

function toView(row: LeadRow): LeadView {
  return {
    id: row.id,
    status: row.status as LeadStatus,
    storeName: row.store_name,
    contactName: row.contact_name,
    email: row.email,
    phone: row.phone_e164,
    message: row.message,
    operatorNote: row.operator_note,
    landingPath: row.landing_path,
    referrerHost: row.referrer_host,
    utm: row.utm as LeadView['utm'],
    receivedAtMs: row.received_at.getTime(),
    firstRepliedAtMs: row.first_replied_at?.getTime() ?? null,
    purgeAfterMs: row.purge_after?.getTime() ?? null,
  };
}

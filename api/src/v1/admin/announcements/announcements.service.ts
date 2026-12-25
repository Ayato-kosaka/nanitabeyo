import { Injectable } from '@nestjs/common';
import type {
  Announcement,
  AnnouncementAudience,
  announcementInput,
  OrganizationHit,
} from '@shared/contracts/ops';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction } from '../../../core/business';

const EVENT = 'service.announced';
const MAX_LISTED = 50;

/**
 * #2194 運営から店舗へのお知らせ。
 *
 * 【設計】
 * - 専用の表を作らず、担当者への通知（`business.alert_deliveries`）に 1 人 1 行で積む。届いたか・読まれたかを
 *   ほかの通知と同じ表で数えられ、通知の一覧とメールの送信もそのまま使える。
 *   通知の保存期間（180 日）を過ぎたお知らせは、この一覧からも消える。
 * - 宛先はオーナーと管理者。利用料・規約・障害の案内を想定し、店舗のスタッフへは送らない。
 * - 送信した後に登録した会社へは届けない。
 */
@Injectable()
export class AnnouncementsService {
  constructor(private readonly transaction: BusinessTransaction) {}

  async list(): Promise<Announcement[]> {
    const rows = await this.transaction.db.$queryRaw<
      {
        id: string;
        title: string;
        body: string;
        at: Date;
        organizations: number;
        people: number;
        read_people: number;
        emails: number;
        queued_emails: number;
      }[]
    >`
      SELECT payload->>'announcementId' AS id, min(payload->>'subject') AS title, min(payload->>'body') AS body,
        min(created_at) AS at,
        count(DISTINCT organization_id)::int AS organizations,
        (count(*) FILTER (WHERE channel = 'screen'))::int AS people,
        (count(*) FILTER (WHERE channel = 'screen' AND read_at IS NOT NULL))::int AS read_people,
        (count(*) FILTER (WHERE channel = 'email'))::int AS emails,
        (count(*) FILTER (WHERE channel = 'email' AND status = 'queued'))::int AS queued_emails
      FROM business.alert_deliveries
      WHERE event = ${EVENT}
      GROUP BY 1 ORDER BY min(created_at) DESC LIMIT ${MAX_LISTED}`;
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      publishedMs: row.at.getTime(),
      organizations: row.organizations,
      people: row.people,
      readPeople: row.read_people,
      sendsEmail: row.emails > 0,
      queuedEmails: row.queued_emails,
    }));
  }

  /** 送信の前に、何社・何人に届くかを確かめる */
  async count(
    organizationIds: readonly string[] | null,
  ): Promise<AnnouncementAudience> {
    const [row] = await this.transaction.db.$queryRaw<AnnouncementAudience[]>`
      SELECT count(DISTINCT organization_id)::int AS organizations, count(*)::int AS people
      FROM (${recipients(organizationIds)}) recipient`;
    return row ?? { organizations: 0, people: 0 };
  }

  /** 同じ ID の 2 回目は何もしない（通信が切れて送り直した） */
  async publish(
    operatorId: string,
    input: z.output<typeof announcementInput>,
  ): Promise<void> {
    const payload = {
      announcementId: input.id,
      subject: input.title,
      body: input.body,
      // だれが送信したか。画面とメールには出さない
      sentBy: operatorId,
    };
    await this.transaction.run(
      async (tx) => {
        await tx.$executeRaw`
          INSERT INTO business.alert_deliveries
            (organization_id, member_id, event, channel, payload, dedupe_key, status, sent_at)
          SELECT recipient.organization_id, recipient.id, ${EVENT}, target.channel, ${payload}::jsonb,
            ${`${EVENT}:${input.id}:`} || recipient.id, target.status,
            CASE WHEN target.status = 'sent' THEN now() END
          FROM (${recipients(input.organizationIds)}) recipient
          CROSS JOIN (VALUES ${
            input.sendsEmail
              ? Prisma.sql`('screen', 'sent'), ('email', 'queued')`
              : Prisma.sql`('screen', 'sent')`
          }) AS target(channel, status)
          ON CONFLICT DO NOTHING`;
      },
      { timeoutMs: 30_000 },
    );
  }

  /** 宛先にする会社の検索。会社名と店舗名の一部で探す */
  async organizations(q: string): Promise<OrganizationHit[]> {
    const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const rows = await this.transaction.db.$queryRaw<
      { id: string; name: string; store_names: string[] }[]
    >`
      SELECT organization.id, organization.name,
        COALESCE(array_agg(store.name ORDER BY store.name) FILTER (WHERE store.name IS NOT NULL), '{}') AS store_names
      FROM business.organizations organization
      LEFT JOIN LATERAL (
        SELECT COALESCE(row.display_name, restaurant.name) AS name
        FROM business.stores row LEFT JOIN restaurants restaurant ON restaurant.id = row.restaurant_id
        WHERE row.organization_id = organization.id AND row.status <> 'closed' AND NOT row.is_demo
      ) store ON true
      WHERE organization.status = 'active'
      GROUP BY organization.id
      HAVING organization.name ILIKE ${pattern} OR bool_or(store.name ILIKE ${pattern})
      ORDER BY organization.name, organization.id LIMIT 20`;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      storeNames: row.store_names,
    }));
  }
}

const recipients = (organizationIds: readonly string[] | null) => Prisma.sql`
  SELECT member.id, member.organization_id
  FROM business.members member
  JOIN business.organizations organization ON organization.id = member.organization_id
  WHERE member.status = 'active' AND organization.status = 'active'
    AND EXISTS (SELECT 1 FROM business.member_roles assigned
      WHERE assigned.member_id = member.id AND assigned.role IN ('owner', 'admin'))
    ${organizationIds ? Prisma.sql`AND organization.id = ANY(${organizationIds}::uuid[])` : Prisma.empty}`;

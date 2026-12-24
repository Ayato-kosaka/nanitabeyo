import { Injectable } from '@nestjs/common';
import type { SupportOrganization } from '@shared/contracts/alerts';
import { BusinessTransaction, notFound } from '../../../core/business';
import { OwnerTransfersService } from '../../business/identity/owner-transfers.service';

/** #2194 問い合わせた会社の、オーナーと移譲の候補。お客様の情報は見せない */
@Injectable()
export class SupportOrganizationsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly transfers: OwnerTransfersService,
  ) {}

  async read(
    operator: { userId: string; role: string },
    id: string,
  ): Promise<SupportOrganization> {
    const { db } = this.transaction;
    const [organization, members, { transfer }] = await Promise.all([
      db.organizations.findUnique({
        where: { id },
        select: { id: true, name: true, status: true },
      }),
      db.$queryRaw<
        {
          id: string;
          name: string;
          status: string;
          is_owner: boolean;
          seen_at: Date | null;
        }[]
      >`
        SELECT m.id, m.display_name AS name, m.status,
          EXISTS (SELECT 1 FROM business.member_roles mr WHERE mr.member_id = m.id AND mr.role = 'owner') AS is_owner,
          (SELECT max(ms.last_seen_at) FROM business.member_sessions ms WHERE ms.user_id = m.user_id) AS seen_at
        FROM business.members m
        WHERE m.organization_id = ${id}::uuid AND m.status <> 'removed'
        ORDER BY is_owner DESC, m.created_at`,
      this.transfers.ofOrganization(id),
    ]);
    if (!organization) throw notFound('ORGANIZATION_NOT_FOUND');
    const requestedBy = transfer
      ? await this.transfers.findOperator(db, transfer.id)
      : null;
    return {
      ...organization,
      canRecover: operator.role === 'admin',
      members: members.map((row) => ({
        id: row.id,
        name: row.name,
        isOwner: row.is_owner,
        status: row.status,
        lastActiveAt: row.seen_at?.toISOString() ?? null,
      })),
      recovery:
        transfer && requestedBy
          ? {
              transferId: transfer.id,
              toName: transfer.to.name,
              requestedByMe: requestedBy === operator.userId,
              effectiveAt: transfer.effectiveAt,
            }
          : null,
    };
  }
}

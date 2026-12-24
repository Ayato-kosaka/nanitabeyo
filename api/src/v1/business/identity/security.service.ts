import { Injectable } from '@nestjs/common';
import type {
  OrganizationSecurity,
  StorePinPolicy,
} from '@shared/contracts/identity';
import {
  AuditService,
  BusinessTransaction,
  type StoreContext,
} from '../../../core/business';

/** #2194 会社と店の «入り方の決まり» */
@Injectable()
export class SecurityService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async ofOrganization(organizationId: string): Promise<OrganizationSecurity> {
    const { db } = this.transaction;
    const [organization, members, stores] = await Promise.all([
      db.organizations.findUniqueOrThrow({
        where: { id: organizationId },
        select: { require_mfa: true },
      }),
      db.$queryRaw<{ id: string; name: string }[]>`
        SELECT m.id, m.display_name AS name FROM business.members m
        WHERE m.organization_id = ${organizationId}::uuid AND m.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM business.second_factors sf
            WHERE sf.user_id = m.user_id AND sf.verified_at IS NOT NULL)
        ORDER BY m.created_at, m.id`,
      db.$queryRaw<
        {
          store_id: string;
          name: string;
          pin_idle_minutes: number;
          pin_scope: StorePinPolicy['pinScope'];
        }[]
      >`
        SELECT s.id AS store_id, COALESCE(s.display_name, r.name) AS name, s.pin_idle_minutes, s.pin_scope
        FROM business.stores s LEFT JOIN restaurants r ON r.id = s.restaurant_id
        WHERE s.organization_id = ${organizationId}::uuid AND s.status <> 'closed'
        ORDER BY s.created_at, s.id`,
    ]);
    return {
      requireSecondFactor: organization.require_mfa,
      membersWithoutSecondFactor: members,
      stores: stores.map((store) => ({
        storeId: store.store_id,
        name: store.name,
        pinIdleMinutes: store.pin_idle_minutes,
        pinScope: store.pin_scope,
      })),
    };
  }

  async requireSecondFactor(
    organizationId: string,
    isRequired: boolean,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { count } = await tx.organizations.updateMany({
        where: { id: organizationId, require_mfa: !isRequired },
        data: {
          require_mfa: isRequired,
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
      });
      if (count === 0) return;
      await this.audit.record(tx, {
        organizationId,
        action: 'security.updated',
        targetType: 'organization',
        targetId: organizationId,
        detail: { requireSecondFactor: isRequired },
      });
    });
  }

  async setPinPolicy(
    store: StoreContext,
    policy: StorePinPolicy,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      await tx.stores.update({
        where: { id: store.storeId },
        data: {
          pin_idle_minutes: policy.pinIdleMinutes,
          pin_scope: policy.pinScope,
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'store.pin_policy_changed',
        targetType: 'store',
        targetId: store.storeId,
        detail: policy,
      });
    });
  }
}

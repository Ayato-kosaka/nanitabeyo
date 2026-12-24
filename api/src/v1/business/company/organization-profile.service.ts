import { Injectable } from '@nestjs/common';
import type {
  organizationAgreementInput,
  OrganizationProfile,
  organizationProfileInput,
} from '@shared/contracts/company';
import type { z } from 'zod';
import {
  AuditService,
  BusinessContextService,
  BusinessTransaction,
  conflict,
} from '../../../core/business';
import { readAgreements, signAgreements } from '../setup/agreements';

/** #2194 会社の情報と、規約への同意 */
@Injectable()
export class OrganizationProfileService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly context: BusinessContextService,
    private readonly audit: AuditService,
  ) {}

  async read(organizationId: string): Promise<OrganizationProfile> {
    const { db } = this.transaction;
    const [row, agreements] = await Promise.all([
      db.organizations.findUniqueOrThrow({ where: { id: organizationId } }),
      readAgreements(db, organizationId),
    ]);
    return {
      name: row.name,
      kind: row.kind as OrganizationProfile['kind'],
      representativeName: row.representative_name,
      postalCode: row.postal_code,
      address: row.address,
      contactEmail: row.contact_email,
      contactPhone: row.contact_phone,
      invoiceRegistrationNumber: row.invoice_registration_number,
      guestRetentionMonths: row.guest_retention_months,
      revision: row.lock_no,
      agreements,
    };
  }

  async update(
    organizationId: string,
    { revision, ...input }: z.output<typeof organizationProfileInput>,
  ): Promise<void> {
    const data = {
      name: input.name,
      kind: input.kind,
      representative_name: input.representativeName,
      postal_code: input.postalCode,
      address: input.address,
      contact_email: input.contactEmail,
      contact_phone: input.contactPhone,
      invoice_registration_number: input.invoiceRegistrationNumber,
    };
    await this.transaction.run(async (tx) => {
      const before = await tx.organizations.findUniqueOrThrow({
        where: { id: organizationId },
      });
      const { count } = await tx.organizations.updateMany({
        where: { id: organizationId, lock_no: revision },
        data: { ...data, updated_at: new Date(), lock_no: { increment: 1 } },
      });
      if (count === 0) throw conflict('EDITED_BY_OTHERS');
      const fields = Object.entries(data)
        .filter(([key, value]) => before[key as keyof typeof data] !== value)
        .map(([key]) => key);
      if (fields.length === 0) return;
      // 住所や代表者の名前は、履歴に値を残さない。どの項目を変えたかまで
      await this.audit.record(tx, {
        organizationId,
        action: 'organization.updated',
        targetType: 'organization',
        targetId: organizationId,
        detail: { fields },
      });
    });
  }

  async setGuestRetention(
    organizationId: string,
    months: number | null,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { count } = await tx.organizations.updateMany({
        where: {
          id: organizationId,
          OR: [
            { guest_retention_months: { not: months } },
            ...(months === null ? [] : [{ guest_retention_months: null }]),
          ],
        },
        data: {
          guest_retention_months: months,
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
      });
      if (count === 0) return;
      await this.audit.record(tx, {
        organizationId,
        action: 'organization.guest_retention_changed',
        targetType: 'organization',
        targetId: organizationId,
        detail: { months: months ?? 0 },
      });
    });
  }

  async sign(
    organizationId: string,
    userId: string,
    input: z.output<typeof organizationAgreementInput>,
  ): Promise<void> {
    await this.transaction.run((tx) =>
      signAgreements(tx, this.audit, {
        organizationId,
        userId,
        ...input,
        origin: this.context.origin(),
      }),
    );
  }
}

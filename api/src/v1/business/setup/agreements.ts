import { createHash } from 'node:crypto';
import { AGREEMENT_DOCUMENTS } from '@shared/domain/storeAgreements';
import {
  type AuditService,
  conflict,
  type RequestOrigin,
  type Tx,
} from '../../../core/business';

type Signed = { kind: string; version: string };

/** いまの文書と、同意の記録。前の版にだけ同意しているものは isUpdated */
export async function readAgreements(tx: Tx, organizationId: string) {
  const rows = await tx.agreements.findMany({
    where: { organization_id: organizationId },
  });
  return AGREEMENT_DOCUMENTS.map((document) => {
    const same = rows.filter((row) => row.kind === document.kind);
    const row = same.find((item) => item.version === document.version);
    return {
      ...document,
      agreedAt: row?.agreed_at.toISOString() ?? null,
      signerName: row?.signer_name ?? null,
      isUpdated: !row && same.length > 0,
    };
  });
}

/** 同意を残す。開いている間に文が変わっていたら、古い文への同意を残さない */
export async function signAgreements(
  tx: Tx,
  audit: AuditService,
  input: {
    organizationId: string;
    storeId?: string;
    userId: string;
    signerName: string;
    documents: readonly Signed[];
    origin?: RequestOrigin;
  },
): Promise<void> {
  const { organizationId, storeId, origin } = input;
  const documents = input.documents.map(({ kind, version }) => {
    const found = AGREEMENT_DOCUMENTS.find(
      (item) => item.kind === kind && item.version === version,
    );
    if (!found) throw conflict('EDITED_BY_OTHERS');
    return found;
  });
  const { count } = await tx.agreements.createMany({
    data: documents.map((document) => ({
      organization_id: organizationId,
      kind: document.kind,
      version: document.version,
      text_sha256: createHash('sha256').update(document.body).digest('hex'),
      user_id: input.userId,
      signer_name: input.signerName,
      ip: origin?.ip ?? null,
      user_agent: origin?.userAgent ?? null,
    })),
    skipDuplicates: true,
  });
  if (count === 0) return;
  await audit.record(tx, {
    organizationId,
    storeId,
    action: 'agreement.signed',
    targetType: 'organization',
    targetId: organizationId,
    detail: { documents: documents.map((d) => `${d.kind}@${d.version}`) },
  });
}

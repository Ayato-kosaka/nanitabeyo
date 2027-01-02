import type { Prisma } from '../../../../shared/prisma/client';
import type { Tx } from '../../core/business';
import { hashSecret, newSecret } from '../../core/business/secrets';

/** 発行した値の種類と接頭辞。値そのものは DB に置かず、ハッシュだけを置く */
const PREFIX = {
  /** 同意の途中の要求 */
  request: 'nbr_',
  code: 'nbc_',
  access: 'nba_',
  refresh: 'nbf_',
} as const;
type Kind = keyof typeof PREFIX;

export type Artifact<P> = {
  payload: P;
  grantId: string | null;
  consumedAt: Date | null;
  expiresAt: Date;
};

export async function issue(
  tx: Tx,
  kind: Kind,
  input: {
    payload: Prisma.InputJsonObject;
    grantId?: string;
    ttlMs: number;
  },
): Promise<string> {
  const value = newSecret(PREFIX[kind]);
  await tx.oauth_artifacts.create({
    data: {
      kind,
      id_hash: hashSecret(value),
      grant_id: input.grantId ?? null,
      payload: input.payload,
      expires_at: new Date(Date.now() + input.ttlMs),
    },
    select: { kind: true },
  });
  return value;
}

/** 使用済みのものも返す。使用済みの値が再び届いたことを、呼び出し側が検知する */
export async function findArtifact<P>(
  tx: Tx,
  kind: Kind,
  value: string,
): Promise<Artifact<P> | null> {
  const row = await tx.oauth_artifacts.findUnique({
    where: { kind_id_hash: { kind, id_hash: hashSecret(value) } },
  });
  if (!row?.expires_at || row.expires_at.getTime() <= Date.now()) return null;
  return {
    payload: row.payload as P,
    grantId: row.grant_id,
    consumedAt: row.consumed_at,
    expiresAt: row.expires_at,
  };
}

/** 1 回だけ使える。同時に 2 つ届いても、true になるのは 1 つだけ */
export async function consume(
  tx: Tx,
  kind: Kind,
  value: string,
): Promise<boolean> {
  const { count } = await tx.oauth_artifacts.updateMany({
    where: {
      kind,
      id_hash: hashSecret(value),
      consumed_at: null,
      expires_at: { gt: new Date() },
    },
    data: { consumed_at: new Date() },
  });
  return count === 1;
}

/** 期限を過ぎたものを消す。使用済みの更新トークンは、再使用の検知のために期限までは残す */
export const removeExpired = (tx: Tx) =>
  tx.oauth_artifacts.deleteMany({
    where: { expires_at: { lt: new Date(Date.now() - 24 * 60 * 60_000) } },
  });

import { z } from 'zod';

/**
 * #2194 接続の設定。«全体の既定 → つなぐ相手の既定（partner_apps.defaults）→ 店舗の設定
 * （channel_connections.config）» の順に重ねる。
 *
 * 【設計】相手ごとの違いはここの値で持ち、コードに相手の名前で分岐を書かない。
 */
export const partnerConfigSchema = z.object({
  webhook: z
    .object({
      url: z.string().nullable().default(null),
      isEnabled: z.boolean().default(true),
      /** 署名の秘密の版。上げると別の秘密になる */
      secretVersion: z.number().int().min(1).default(1),
    })
    .default({}),
  /** POS の卓に «次の予約» をいつからいつまで出すか */
  display: z
    .object({
      lookaheadMinutes: z.number().int().min(0).max(1440).default(180),
      hideAfterStartMinutes: z.number().int().min(0).max(600).default(30),
    })
    .default({}),
  /** 伝票に予約が指定されていないとき、開始の前後どこまでの予約を探すか */
  linking: z
    .object({
      earlyMinutes: z.number().int().min(0).max(600).default(60),
      lateMinutes: z.number().int().min(0).max(600).default(90),
    })
    .default({}),
  guest: z.object({ showsName: z.boolean().default(true) }).default({}),
  /** POS の役割名 → 台帳の役割。表に無い名前は «見るだけ» */
  roles: z
    .record(z.enum(['staff', 'viewer']))
    .default({ manager: 'staff', staff: 'staff', hall: 'staff' }),
  embed: z.object({ origins: z.array(z.string()).default([]) }).default({}),
  limits: z
    .object({
      perSecond: z.number().min(1).max(100).default(10),
      burst: z.number().min(1).max(500).default(30),
    })
    .default({}),
});
export type PartnerConfig = z.output<typeof partnerConfigSchema>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
/** 配列は重ねずに置き換える */
function layered(base: unknown, over: unknown): unknown {
  if (!isObject(base) || !isObject(over)) return over ?? base;
  const merged = { ...base };
  for (const [key, value] of Object.entries(over)) {
    merged[key] = layered(base[key], value);
  }
  return merged;
}

/** つなぐ相手（partner_apps の 1 行）が決めている値 */
export type PartnerAppRow = {
  defaults: unknown;
  webhook_url: string | null;
  embed_origins: readonly string[];
};

export function readPartnerConfig(
  app: PartnerAppRow | null,
  config: unknown,
): PartnerConfig {
  const parsed = partnerConfigSchema.parse(
    layered(app?.defaults ?? {}, config ?? {}),
  );
  return {
    ...parsed,
    webhook: {
      ...parsed.webhook,
      url: parsed.webhook.url ?? app?.webhook_url ?? null,
    },
    embed: {
      origins: [
        ...new Set([...(app?.embed_origins ?? []), ...parsed.embed.origins]),
      ],
    },
  };
}

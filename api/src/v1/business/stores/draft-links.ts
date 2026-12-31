import type { Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';

/**
 * 店舗マスターの運営者ではない間（認証の前、解約・交代の後）に登録した SNS の投稿。認証・再開の時点で登録する。
 * item は選択した料理の ID、category は料理を選択していない場合の料理の種類
 */
export type DraftPost = { provider: string; id: string; url: string } & (
  | { item: string }
  | { category: string }
);
/** 運営者ではない間の、店舗の SNS。hidden は、店舗が外したもの（公開データの値が戻っても表示しない） */
export type DraftSocial = { kind: string; url: string; hidden?: true };
/**
 * `stores.draft_links`。profile は、店舗マスターの行がまだ無い店の紹介文など（行ができたら移す）。
 * posts は content/store-posts.ts、social は content/store-social.ts だけが書き換える
 */
export type DraftLinks = {
  phone?: string | null;
  website?: string | null;
  profile?: Prisma.JsonObject;
  social?: DraftSocial[];
  posts?: DraftPost[];
};

/**
 * #2377 店舗の下書きのうち、渡した項目だけを書き換える。店舗の鍵を取った後に呼ぶ。
 *
 * 【設計】列の全体を書き換えない。項目ごとに別の処理が書くため、全体を書き換えると、ほかの項目（SNS・投稿）が消える
 */
export async function mergeDraftLinks(
  tx: Tx,
  storeId: string,
  patch: DraftLinks,
): Promise<void> {
  await tx.$executeRaw`
    UPDATE business.stores SET updated_at = now(),
      draft_links = COALESCE(draft_links, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb
    WHERE id = ${storeId}::uuid`;
}

/** 下書きのうち、渡した項目だけを取り除く */
export async function removeDraftLinks(
  tx: Tx,
  storeId: string,
  keys: readonly (keyof DraftLinks)[],
): Promise<void> {
  await tx.$executeRaw`
    UPDATE business.stores SET updated_at = now(),
      draft_links = NULLIF(draft_links - ${[...keys]}::text[], '{}'::jsonb)
    WHERE id = ${storeId}::uuid AND draft_links IS NOT NULL`;
}

export async function readDraftLinks(
  tx: Tx,
  storeId: string,
): Promise<DraftLinks> {
  const row = await tx.stores.findUniqueOrThrow({
    where: { id: storeId },
    select: { draft_links: true },
  });
  return (row.draft_links ?? {}) as DraftLinks;
}

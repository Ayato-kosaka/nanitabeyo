import { databaseName } from './env';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ADS_FEATURE } from '@shared/domain/ads/feature';
import type { BusinessRole } from '@shared/domain/permissions';
import { AppModule } from '../../../src/app.module';
import { APP_OPTIONS, configureApp } from '../../../src/app.setup';
import { BusinessTransaction } from '../../../src/core/business';
import {
  DEVICE_TOKEN_PREFIX,
  hashPin,
  hashSecret,
  SECRET_VERSION,
} from '../../../src/core/business/secrets';
import { PracticeStore } from '../../../src/core/ledger';
import { createTestUser } from './auth';
import { isVerbose, onlyLevels } from './quiet';

/**
 * 手元の API。起動は scripts/local-business/api.sh（使い方もその先頭）。
 *
 * 【設計】人・店・端末の ID と鍵は毎回同じにする。API を立て直しても、DB を作り直しても、
 * ブラウザに入れた鍵がそのまま使えるように。
 */
const id = (tail: string) =>
  `00000000-0000-4000-8000-${tail.padStart(12, '0')}`;
const ORGANIZATION = id('1');
const STORES = [
  { id: id('10'), name: 'れんしゅう食堂', isDemo: true, restaurantId: null },
  // 店舗認証の済んだ店。店ページ・メニュー・広告のように、店舗マスターに結び付く画面で使う
  { id: id('11'), name: '見本酒場', isDemo: false, restaurantId: id('20') },
];
const PEOPLE = [
  { role: 'owner', name: 'オーナー', userId: id('100') },
  { role: 'manager', name: '店長', userId: id('101') },
  { role: 'staff', name: 'スタッフ', userId: id('102') },
  { role: 'viewer', name: '閲覧だけ', userId: id('103') },
] as const satisfies { role: BusinessRole; name: string; userId: string }[];
const DEVICE = {
  id: id('30'),
  name: 'レジ横の端末',
  key: `${DEVICE_TOKEN_PREFIX}local-not-a-real-key`,
};
const PIN = { manager: '481592', staff: '4815' };
/** 料理カテゴリーの見本: [日本語, 英語, 検索に使うほかの表記] */
const DISH_CATEGORIES: readonly [string, string, ...string[]][] = [
  ['刺身', 'Sashimi', 'お造り'],
  ['焼き鳥', 'Yakitori', 'ねぎま', 'つくね', 'せせり', 'とりかわ'],
  ['唐揚げ', 'Karaage', 'からあげ'],
  ['天ぷら', 'Tempura', 'てんぷら'],
  ['焼き魚', 'Grilled fish'],
  ['寄せ鍋', 'Hot pot', '鍋', '土手鍋'],
  ['もつ煮込み', 'Motsunikomi'],
  ['前菜', 'Appetizer', '冷やしトマト', 'ししとう'],
  ['ポテトサラダ', 'Potato salad'],
  ['だし巻き卵', 'Dashimaki', 'だし巻き玉子'],
  ['フライドポテト', 'French fries'],
  ['焼きおにぎり', 'Grilled rice ball'],
  ['土鍋ごはん', 'Clay pot rice'],
  ['パスタ', 'Pasta'],
  ['ステーキ', 'Steak'],
  ['定食', 'Set meal'],
  ['クレームブリュレ', 'Crème brûlée'],
  ['ビール', 'Beer'],
  ['レモンサワー', 'Lemon sour'],
  ['ハイボール', 'Highball'],
  ['ウーロン茶', 'Oolong tea'],
];

async function seed(app: NestExpressApplication): Promise<void> {
  const practice = app.get(PracticeStore);
  await app.get(BusinessTransaction).run(
    async (tx) => {
      const { count } = await tx.organizations.createMany({
        data: {
          id: ORGANIZATION,
          name: '手元の商店',
          created_by: PEOPLE[0].userId,
        },
        skipDuplicates: true,
      });
      if (count === 0) return;
      for (const [index, [ja, en, ...others]] of DISH_CATEGORIES.entries()) {
        await tx.dish_categories.create({
          data: {
            id: `local-${index + 1}`,
            label_en: en,
            image_url: '',
            labels: { ja, en },
            tags: [],
            dish_category_variants: {
              create: [ja, ...others].map((surface_form) => ({
                surface_form,
              })),
            },
          },
          select: { id: true },
        });
      }
      for (const { role, name, userId } of PEOPLE) {
        await tx.members.create({
          data: {
            organization_id: ORGANIZATION,
            user_id: userId,
            display_name: name,
            email: `${role}@example.com`,
            member_roles: { create: { role } },
          },
        });
      }
      for (const store of STORES) {
        if (store.restaurantId) {
          await tx.$executeRaw`
            INSERT INTO restaurants (id, google_place_id, name, name_language_code, latitude, longitude, address)
            VALUES (${store.restaurantId}::uuid, ${store.restaurantId}, ${store.name}, 'ja', 35.7, 139.77, '東京都千代田区')`;
        }
        await tx.stores.create({
          data: {
            id: store.id,
            organization_id: ORGANIZATION,
            restaurant_id: store.restaurantId,
            display_name: store.name,
            is_demo: store.isDemo,
            ...(store.isDemo
              ? {}
              : { verification_status: 'verified', verified_at: new Date() }),
            store_settings: { create: {} },
            store_sync: { create: {} },
          },
        });
        // 本人確認が済んだ店舗は掲載中（publishAll と同じ状態）。無いと、品目の写真が一般向けに出ない
        if (store.restaurantId) {
          await tx.restaurant_profiles.create({
            data: {
              restaurant_id: store.restaurantId,
              owner_store_id: store.id,
              is_published: true,
              updated_by: PEOPLE[0].userId,
            },
          });
        }
        await practice.fill(tx, store.id);
        const staff = await tx.staff.findMany({
          where: { store_id: store.id },
          select: { id: true, role: true },
        });
        for (const person of staff) {
          await tx.staff.update({
            where: { id: person.id },
            data: {
              pin_hash: hashPin(
                person.id,
                PIN[person.role as keyof typeof PIN],
              ),
              pin_key_version: SECRET_VERSION,
              pin_updated_at: new Date(),
            },
          });
        }
      }
      // 投稿の募集。配分と金額は、動作確認のための仮の値
      await tx.feature_flags.createMany({
        data: STORES.map((store) => ({
          flag: ADS_FEATURE,
          store_id: store.id,
        })),
      });
      await tx.rule_versions.create({
        data: {
          version: 9002,
          platform_rate_bp: 2000,
          creator_rate_bp: 8000,
          surcharge_bp: 1000,
          weights: { map_open: 1, reservation: 5, visit: 10 },
          min_budget_minor: 1000,
          attribution_days: 14,
          hold_days: 14,
        },
      });
      await tx.operators.create({
        data: { user_id: PEOPLE[0].userId, role: 'admin' },
      });
      await tx.devices.create({
        data: {
          id: DEVICE.id,
          store_id: STORES[0].id,
          name: DEVICE.name,
          registered_by: PEOPLE[0].userId,
          token_hash: hashSecret(DEVICE.key),
          last_seen_at: new Date(),
        },
      });
    },
    { timeoutMs: 60_000 },
  );
}

/** 30 日使える鍵。二段階は通した扱いにする（強い操作の画面も開けるように） */
async function issueTokens(app: NestExpressApplication) {
  const { db } = app.get(BusinessTransaction);
  const tokens: Record<string, string> = {};
  for (const { role, userId } of PEOPLE) {
    const user = createTestUser({ userId, hours: 24 * 30 });
    tokens[role] = user.token;
    await db.second_factors.deleteMany({ where: { user_id: userId } });
    await db.second_factors.create({
      data: {
        user_id: userId,
        name: '手元',
        secret_enc: Buffer.from('unused'),
        key_version: SECRET_VERSION,
        verified_at: new Date(),
      },
    });
    await db.member_sessions.create({
      data: {
        auth_session_id: user.sessionId,
        user_id: userId,
        second_factor: 'totp',
        // «10 分以内» の操作も通るよう、確認した時刻を鍵の期限まで先に置く
        second_factor_at: new Date(Date.now() + 30 * 86_400_000),
        expires_at: new Date(Date.now() + 30 * 86_400_000),
      },
    });
  }
  return tokens;
}

async function main(): Promise<void> {
  onlyLevels('error', 'warn');
  const port = Number(process.env.PORT ?? 3310);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    ...APP_OPTIONS,
    logger: isVerbose ? undefined : ['error', 'warn'],
  });
  configureApp(app);
  await app.init();
  await seed(app);
  const tokens = await issueTokens(app);
  await app.listen(port, '127.0.0.1');

  const device = {
    deviceId: DEVICE.id,
    key: DEVICE.key,
    name: DEVICE.name,
    storeId: STORES[0].id,
  };
  const file = join(tmpdir(), `${databaseName()}.json`);
  const summary = {
    apiBaseUrl: `http://localhost:${port}`,
    stores: STORES,
    tokens,
    device,
    pin: PIN,
  };
  writeFileSync(file, JSON.stringify(summary, null, 2), { mode: 0o600 });
  const paste = (key: string, value: string, other: string) =>
    `localStorage.removeItem('${other}');localStorage.setItem('${key}',${JSON.stringify(value)});location.href='/'`;
  const lines = [
    `手元の API: ${summary.apiBaseUrl}（DB: ${databaseName()}）`,
    '',
    '画面: VITE_API_BASE_URL を付けて app-business を起動する',
    `  VITE_API_BASE_URL=${summary.apiBaseUrl} pnpm --filter app-business dev   → http://localhost:5280`,
    '',
    'ログイン: 画面を開き、ブラウザのコンソールに 1 行貼る',
    ...PEOPLE.map(
      ({ role, name }) =>
        `  ${name}: ${paste('nb-business-dev-token', tokens[role], 'nb-business-device')}`,
    ),
    `  共用端末: ${paste('nb-business-device', JSON.stringify(device), 'nb-business-dev-token')}`,
    `  PIN: 店長 ${PIN.manager} / ほかの人 ${PIN.staff}`,
    '',
    `同じ内容（テストやスクリプトから読む用）: ${file}`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

main().catch((error: Error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exit(1);
});

import * as contract from '@shared/contracts/partner';
import {
  PARTNER_SCOPES,
  type PartnerScope,
} from '@shared/domain/partnerScopes';
import type { ZodTypeAny } from 'zod';

/**
 * #2194 POS の開発者に渡す文書（OpenAPI 3.1）。`shared/contracts/partner.ts` から作るので、
 * 実際に受け取る形とずれない。書き出したものが docs/api/partner-pos.openapi.json
 * （ずれは openapi.spec.ts が見つける）。
 *
 * ⚠️ 特定の会社の名前・事情を書かない。社外に公開する。
 */
type Json = Record<string, unknown>;

/** 名前を付けて参照するもの */
const NAMED = {
  Connection: contract.partnerConnectionSchema,
  Table: contract.partnerTableSchema,
  TableList: contract.partnerTableListSchema,
  ReservationSummary: contract.partnerReservationSummarySchema,
  Reservation: contract.partnerReservationSchema,
  ReservationList: contract.partnerReservationListSchema,
  PosTablesInput: contract.partnerPosTablesInput,
  PosTables: contract.partnerPosTablesSchema,
  TicketState: contract.partnerTicketInput,
  TicketResult: contract.partnerTicketResultSchema,
  EmbedLaunchRequest: contract.partnerLaunchInput,
  EmbedLaunch: contract.partnerLaunchSchema,
  Event: contract.partnerEventSchema,
  EventList: contract.partnerEventListSchema,
  Money: contract.moneySchema,
  Problem: contract.partnerProblemSchema,
} as const satisfies Record<string, ZodTypeAny>;
type Name = keyof typeof NAMED;
const nameOf = new Map<unknown, string>(
  Object.entries(NAMED).map(([name, schema]) => [schema, name]),
);
const ref = (name: Name) => ({ $ref: `#/components/schemas/${name}` });

type Def = {
  typeName: string;
  description?: string;
  checks?: { kind: string; value?: number; regex?: RegExp }[];
  [key: string]: unknown;
};
const defOf = (schema: unknown) => (schema as { _def: Def })._def;

/** この契約で使っている zod の形だけを、JSON Schema にする。知らない形は落として気づく */
function toSchema(schema: unknown, isRoot = false): Json {
  const def = defOf(schema);
  const name = nameOf.get(schema);
  if (name && !isRoot) return { $ref: `#/components/schemas/${name}` };
  const described = (json: Json): Json =>
    def.description ? { ...json, description: def.description } : json;
  const inner = () => toSchema(def.innerType ?? def.schema ?? def.in);
  switch (def.typeName) {
    case 'ZodString':
      return described(stringOf(def));
    case 'ZodNumber':
      return described(numberOf(def));
    case 'ZodBoolean':
      return described({ type: 'boolean' });
    case 'ZodEnum':
      return described({ type: 'string', enum: def.values });
    case 'ZodLiteral':
      return described({ const: def.value });
    case 'ZodNullable': {
      const json = inner();
      const isPlain = typeof json.type === 'string' && !json.enum;
      return described(
        isPlain
          ? { ...json, type: [json.type, 'null'] }
          : { anyOf: [json, { type: 'null' }] },
      );
    }
    case 'ZodOptional':
    case 'ZodEffects':
    case 'ZodPipeline':
      return described(inner());
    case 'ZodDefault':
      return described({
        ...inner(),
        default: (def.defaultValue as () => unknown)(),
      });
    case 'ZodArray': {
      const length = (key: string) =>
        (def[key] as { value: number } | null)?.value;
      return described({
        type: 'array',
        items: toSchema(def.type),
        ...(length('minLength') === undefined
          ? {}
          : { minItems: length('minLength') }),
        ...(length('maxLength') === undefined
          ? {}
          : { maxItems: length('maxLength') }),
      });
    }
    case 'ZodObject': {
      const shape = (def.shape as () => Record<string, ZodTypeAny>)();
      const required = Object.keys(shape).filter(
        (key) => !shape[key].isOptional(),
      );
      return described({
        type: 'object',
        ...(required.length > 0 ? { required } : {}),
        properties: Object.fromEntries(
          Object.entries(shape).map(([key, value]) => [key, toSchema(value)]),
        ),
      });
    }
    default:
      throw new Error(`OPENAPI_UNSUPPORTED:${def.typeName}`);
  }
}

function stringOf({ checks = [] }: Def): Json {
  const json: Json = { type: 'string' };
  for (const { kind, value, regex } of checks) {
    if (kind === 'min') json.minLength = value;
    else if (kind === 'max') json.maxLength = value;
    else if (kind === 'regex') json.pattern = regex!.source;
    else if (kind === 'datetime') json.format = 'date-time';
    else if (kind === 'url') json.format = 'uri';
    else if (kind === 'uuid') json.format = 'uuid';
  }
  return json;
}
function numberOf({ checks = [] }: Def): Json {
  const json: Json = { type: 'number' };
  for (const { kind, value } of checks) {
    if (kind === 'int') json.type = 'integer';
    else if (kind === 'min') json.minimum = value;
    else if (kind === 'max') json.maximum = value;
  }
  return json;
}

function queryOf(schema: ZodTypeAny): Json[] {
  const shape = (defOf(schema).shape as () => Record<string, ZodTypeAny>)();
  return Object.entries(shape).map(([name, value]) => {
    const { description, ...json } = toSchema(value);
    return {
      name,
      in: 'query',
      required: !value.isOptional(),
      ...(description ? { description } : {}),
      schema: json,
    };
  });
}

const SCOPE_TEXT: Readonly<Record<PartnerScope, string>> = {
  'reservations:read': '予約と卓を読む',
  'tables:write': 'POS の卓の一覧を送る',
  'guest.phone:read': 'お客様の電話番号を読む',
  'guest.notes:read': 'お客様のメモとアレルギーを読む',
  'tickets:write': '伝票の状態を送る',
  'embed:launch': '台帳の画面を POS の中で開く',
};

const json = (schema: Json) => ({ 'application/json': { schema } });
const problems = (...codes: contract.PartnerProblemCode[]) => {
  const byStatus = new Map<number, string[]>();
  for (const code of ['invalid_key', 'rate_limited', ...codes] as const) {
    const status = contract.PARTNER_PROBLEM_STATUS[code];
    byStatus.set(status, [...(byStatus.get(status) ?? []), code]);
  }
  return Object.fromEntries(
    [...byStatus].map(([status, list]) => [
      status,
      {
        description: list.join(' / '),
        ...(status === 429
          ? {
              headers: {
                'Retry-After': {
                  description: '待つ秒数',
                  schema: { type: 'integer' },
                },
              },
            }
          : {}),
        content: { 'application/problem+json': { schema: ref('Problem') } },
      },
    ]),
  );
};

type Operation = {
  id: string;
  summary: string;
  description?: string;
  scope: PartnerScope | null;
  returns: Name;
  status?: number;
  body?: Name;
  bodyExample?: Json;
  query?: ZodTypeAny;
  path?: Json;
  fails?: contract.PartnerProblemCode[];
};
const operation = (o: Operation): Json => ({
  operationId: o.id,
  summary: o.summary,
  description: [
    o.scope ? `必要な範囲: \`${o.scope}\`` : '範囲は不要です。',
    o.description,
  ]
    .filter(Boolean)
    .join('\n\n'),
  ...(o.path || o.query
    ? {
        parameters: [
          ...(o.path ? [o.path] : []),
          ...(o.query ? queryOf(o.query) : []),
        ],
      }
    : {}),
  ...(o.body
    ? {
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: ref(o.body),
              ...(o.bodyExample ? { example: o.bodyExample } : {}),
            },
          },
        },
      }
    : {}),
  responses: {
    [o.status ?? 200]: { description: 'OK', content: json(ref(o.returns)) },
    ...problems(
      ...(o.scope ? (['scope_missing', 'connection_disabled'] as const) : []),
      ...(o.fails ?? []),
    ),
  },
});
const uuidPath = (name: string, description: string) => ({
  name,
  in: 'path',
  required: true,
  description,
  schema: { type: 'string', format: 'uuid' },
});

const OVERVIEW = `店舗の予約台帳と POS をつなぐための API です。

## 接続キー

店舗が、台帳の「設定 > レジ（POS）」で接続キーを発行します。すべての呼び出しに \`Authorization: Bearer <接続キー>\` を付けてください。
\`nbk_test_\` で始まる接続キーは練習用の店舗、\`nbk_live_\` は実際の店舗のものです。
接続キーは POS のサーバーだけに保存し、店舗の端末やブラウザには渡さないでください。

## 伝票

伝票を開いたとき・卓や人数を変えたとき・会計したとき・閉じたときに、**いまの状態**を \`PUT /tickets/{pos_ticket_id}\` で送ります。
差分ではないので、途中の送信が失敗しても、次の 1 回で台帳が追い付きます。

- 台帳の都合で伝票を断ることはありません。確認が必要なものは 200 と \`needs_review\` を返し、店舗の受付箱に知らせます。**この API の失敗で、POS の会計を止めないでください**
- 前に送った値から変わった項目だけを台帳に反映します。スタッフが台帳で卓を変更したあとに会計が届いても、卓は元に戻りません
- 1 つの予約に伝票が複数あるときは、すべての伝票が会計済みになった時点で会計済みになります
- 送信に失敗したら、間隔を空けて送り直してください。同じ \`sequence\` の同じ内容は、何度届いても 1 回だけ反映します

## 通知（Webhook）

台帳で予約や卓が変わると、店舗が設定した URL に POST します。[Standard Webhooks](https://www.standardwebhooks.com) の形式です。

- \`webhook-signature\` を、店舗の画面に表示される署名の値（\`whsec_…\`）で必ず確認してください。\`webhook-timestamp\` が 5 分以上ずれているものは捨ててください
- 10 秒以内に 2xx を返してください。処理は返事のあとに行ってください。転送（3xx）は追いません
- 届かないときは、5 秒・30 秒・2 分・10 分・30 分・1 時間・3 時間・6 時間・12 時間の間隔で送り直します。410 を返すと送り直しません
- 同じ通知が 2 回届くこと、順番が入れ替わることがあります。\`webhook-id\` で重複を捨て、手元より小さい \`version\` は捨ててください
- 同じ予約が続けて変わったときは、最後の状態だけを送ります
- POS が送った伝票による変更は、その POS には送りません
- お客様の名前と電話番号は入りません。必要なときに \`GET /reservations/{id}\` で取得してください
- 停止中に届かなかった分は、復旧後に \`GET /events\` で取得できます

## 画面の埋め込み

\`POST /embed/launches\` が返す URL を iframe か WebView で開くと、台帳の画面が表示されます。Cookie は使いません。

\`\`\`html
<iframe src="{launch_url}" sandbox="allow-scripts allow-same-origin allow-forms" referrerpolicy="no-referrer"></iframe>
\`\`\`

- URL は 60 秒以内に 1 回だけ使えます。開くたびに取得してください
- iframe で開くサイトは、店舗の設定に登録されている必要があります
- 台帳からは \`postMessage\` で \`{ source: "reservation-book", type }\` が届きます。type は \`ready\`・\`resize\`（height）・\`close\`・\`reservation.saved\`（reservationId）・\`auth.required\`（URL を取り直して開き直す）です。\`event.origin\` を必ず確認してください
- 台帳へは \`{ source: "pos", type: "refresh" }\`（すぐに読み直す）と \`{ source: "pos", type: "context", phone, partySize }\`（登録中の予約に値を入れる）を送れます
- WebView では \`window.webkit.messageHandlers.reservationBook\` または \`window.ReservationBookHost.postMessage\` に、同じ内容を JSON の文字列で送ります

## 互換性

項目と列挙値は、同じ版の中で増えることがあります。知らない項目と値は無視してください。`;

export function buildOpenApi(): Json {
  return {
    openapi: '3.1.0',
    info: {
      title: '予約台帳 POS 連携 API',
      version: '1.0.0',
      description: OVERVIEW,
    },
    servers: [
      {
        url: 'https://{host}/v1/partner',
        variables: {
          host: {
            default: 'api.example.com',
            description: '接続キーと一緒にお渡しします',
          },
        },
      },
    ],
    security: [{ connectionKey: [] }],
    tags: [],
    paths: {
      '/connection': {
        get: operation({
          id: 'getConnection',
          summary: '接続の確認',
          description:
            '接続キーが有効か、どの店舗のものか、時計が合っているかを確かめます。',
          scope: null,
          returns: 'Connection',
          fails: ['connection_disabled'],
        }),
      },
      '/tables': {
        get: operation({
          id: 'listTables',
          summary: '卓の一覧と、いまの状態',
          scope: 'reservations:read',
          returns: 'TableList',
        }),
      },
      '/pos-tables': {
        put: operation({
          id: 'replacePosTables',
          summary: 'POS の卓の一覧を送る',
          description:
            '一覧を丸ごと置き換えます。同じ名前の卓は自動で対応づけ、残りは店舗が台帳の画面で選びます。',
          scope: 'tables:write',
          body: 'PosTablesInput',
          bodyExample: {
            tables: [{ pos_table_id: 'A-1', name: 'A1', capacity: 4 }],
          },
          returns: 'PosTables',
          fails: ['validation_failed'],
        }),
      },
      '/reservations': {
        get: operation({
          id: 'listReservations',
          summary: '1 日分の予約',
          scope: 'reservations:read',
          query: contract.partnerReservationsQuery,
          returns: 'ReservationList',
          fails: ['validation_failed'],
        }),
      },
      '/reservations/{id}': {
        get: operation({
          id: 'getReservation',
          summary: '予約 1 件',
          scope: 'reservations:read',
          path: uuidPath('id', '予約の ID'),
          returns: 'Reservation',
          fails: ['not_found'],
        }),
      },
      '/tickets/{pos_ticket_id}': {
        put: operation({
          id: 'putTicket',
          summary: '伝票のいまの状態を送る',
          scope: 'tickets:write',
          path: {
            name: 'pos_ticket_id',
            in: 'path',
            required: true,
            description: 'POS の伝票の ID。会計が終わったあとも使い回さない',
            schema: toSchema(contract.posIdSchema),
          },
          body: 'TicketState',
          bodyExample: {
            sequence: 1798279200000,
            occurred_at: '2026-12-26T19:00:00+09:00',
            status: 'open',
            pos_table_ids: ['A-1'],
            party_size: 4,
          },
          returns: 'TicketResult',
          fails: ['validation_failed', 'sequence_conflict'],
        }),
      },
      '/embed/launches': {
        post: operation({
          id: 'createEmbedLaunch',
          summary: '台帳の画面を開くための URL を取得する',
          scope: 'embed:launch',
          body: 'EmbedLaunchRequest',
          bodyExample: {
            view: 'reservation_new',
            host: 'iframe',
            params: { pos_table_id: 'A-1', party_size: 4 },
            actor: { id: '12', name: '見本', role: 'staff' },
          },
          returns: 'EmbedLaunch',
          status: 201,
          fails: ['validation_failed', 'launch_not_allowed', 'not_found'],
        }),
      },
      '/events': {
        get: operation({
          id: 'listEvents',
          summary: '通知を受け取れなかった間の変化',
          description:
            '`after` を省くと、いまの位置だけを返します。接続を始めるときに保存してください。',
          scope: 'reservations:read',
          query: contract.partnerEventsQuery,
          returns: 'EventList',
          fails: ['cursor_expired'],
        }),
      },
    },
    webhooks: {
      event: {
        post: {
          operationId: 'receiveEvent',
          summary: '予約・卓・接続が変わった',
          security: [],
          parameters: [
            'webhook-id',
            'webhook-timestamp',
            'webhook-signature',
          ].map((name) => ({
            name,
            in: 'header',
            required: true,
            schema: { type: 'string' },
          })),
          requestBody: { required: true, content: json(ref('Event')) },
          responses: {
            '204': { description: '受け取った' },
            '410': { description: '今後は送らないでほしい' },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        connectionKey: {
          type: 'http',
          scheme: 'bearer',
          description: `範囲: ${PARTNER_SCOPES.map((scope) => `\`${scope}\` ${SCOPE_TEXT[scope]}`).join(' / ')}`,
        },
      },
      schemas: Object.fromEntries(
        Object.entries(NAMED).map(([name, schema]) => [
          name,
          toSchema(schema, true),
        ]),
      ),
    },
  };
}

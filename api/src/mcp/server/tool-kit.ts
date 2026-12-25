import type {
  CallToolResult,
  McpServer,
  ScopeChallengeHandler,
  ServerContext,
  StandardSchemaWithJSON,
} from '@modelcontextprotocol/server';
import * as z4 from 'zod4';
import { parsePhones } from '@shared/domain/import/phone';
import { BusinessException } from '../../core/business/business-error';
import type { AppLoggerService } from '../../core/logger/logger.service';
import { GuestRefusal } from '../../v1/guest-booking/guest-ledger';
import { type Timeline, timelineText } from './timeline';
import { TIMELINE_META } from './timeline-view';
import { ERROR_TEXT, REASON_TEXT } from './tool-messages';

/**
 * 道具の結果。
 *
 * 【設計】`text` はお客様に説明する文章、`data` は次の操作に使う値。AI サービスには structuredContent を対話へ
 * 渡さないものがあるため、`data` は文章（content の 2 つ目）としても返す（標準の仕様の推奨）。図の値だけは除く。
 */
export type ToolReply = {
  text: string;
  data: Record<string, unknown>;
  timeline?: Timeline;
};

/** 受け付けられなかった理由。AI サービスが読んで対処できる文と、機械が見分ける code */
export class ToolRefusal extends Error {
  constructor(
    readonly code: string,
    readonly text: string,
    readonly data: Record<string, unknown> = {},
  ) {
    super(code);
  }
}
export const refuseBy = (
  reason: string,
  data: Record<string, unknown> = {},
): ToolRefusal =>
  new ToolRefusal(
    reason,
    reason in REASON_TEXT
      ? REASON_TEXT[reason as keyof typeof REASON_TEXT]
      : '受け付けられませんでした。内容を確認してください。',
    data,
  );

export type ToolSpec<Input extends StandardSchemaWithJSON> = {
  name: string;
  title: string;
  description: string;
  input: Input;
  /**
   * 結果の形。次の操作に使う値だけを必須にし、ほかは宣言しない（`looseObject`）。
   * 宣言と一致しない結果は、処理が完了したあとでも «失敗» として返るため、必ず入る値だけを書く
   */
  output: z4.ZodObject;
  /** read: 読み取り / write: 登録・変更 / destroy: 取り消せない操作 */
  effect: 'read' | 'write' | 'destroy';
  /** 同じ引数で再度実行しても、結果が変わらない。省略時は true */
  isIdempotent?: boolean;
  hasTimeline?: boolean;
  scopeChallenge?: ScopeChallengeHandler;
};

/**
 * 道具を 1 つ登録する。
 *
 * 説明文には «何をするか» だけを書き、店舗やお客様の文章は決して混ぜない（説明文は AI サービスが指示として読む）。
 */
export function addTool<Input extends StandardSchemaWithJSON>(
  server: McpServer,
  logger: AppLoggerService,
  { name, title, description, input, output, effect, ...spec }: ToolSpec<Input>,
  run: (
    input: StandardSchemaWithJSON.InferOutput<Input>,
    context: ServerContext,
  ) => Promise<ToolReply>,
): void {
  server.registerTool(
    name,
    {
      title,
      description,
      inputSchema: input,
      outputSchema: spec.hasTimeline
        ? output.extend({ timeline: timelineOutput.optional() })
        : output,
      annotations: {
        title,
        readOnlyHint: effect === 'read',
        destructiveHint: effect === 'destroy',
        idempotentHint: spec.isIdempotent ?? true,
        // 予約は店舗とお客様へ通知される
        openWorldHint: effect !== 'read',
      },
      ...(spec.scopeChallenge ? { scopeChallenge: spec.scopeChallenge } : {}),
      ...(spec.hasTimeline ? { _meta: TIMELINE_META } : {}),
    },
    (async (
      args: StandardSchemaWithJSON.InferOutput<Input>,
      context: ServerContext,
    ) => {
      try {
        return toResult(await run(args, context));
      } catch (error) {
        return toFailure(name, error, logger);
      }
    }) as never,
  );
}

/** 画面の部品（timeline-view.ts）だけが読む値 */
const timelineOutput = z4
  .looseObject({ title: z4.string(), rows: z4.array(z4.unknown()) })
  .describe('予約を時間帯の図で表示するための値。図は画面に表示される');

type TextBlock = Extract<CallToolResult['content'][number], { type: 'text' }>;
/** 値の一覧。お客様に見せる文章ではないことを、annotations で伝える */
const dataBlock = (data: Record<string, unknown>): TextBlock => ({
  type: 'text',
  text: JSON.stringify(data),
  annotations: { audience: ['assistant'] },
});

function toResult({ text, data, timeline }: ToolReply): CallToolResult {
  const chart = timeline && timelineText(timeline);
  return {
    content: [
      { type: 'text', text: chart ? `${text}\n\n${chart}` : text },
      dataBlock(data),
    ],
    structuredContent: { ...data, ...(timeline ? { timeline } : {}) },
  };
}

function toFailure(
  tool: string,
  error: unknown,
  logger: AppLoggerService,
): CallToolResult {
  const { code, text, data } = explain(error);
  if (code === 'INTERNAL_ERROR') {
    // 例外の文には入力の値が入りうるため、種類だけを残す
    logger.error('McpToolFailed', 'toFailure', {
      tool,
      name: error instanceof Error ? error.name : typeof error,
    });
  }
  return {
    isError: true,
    content: [
      { type: 'text', text: `${text}（${code}）` },
      ...(Object.keys(data).length > 0 ? [dataBlock(data)] : []),
    ],
    structuredContent: { error: { code, message: text, ...data } },
  };
}

function explain(error: unknown): Pick<ToolRefusal, 'code' | 'text' | 'data'> {
  if (error instanceof ToolRefusal) return error;
  if (error instanceof GuestRefusal) return refuseBy(error.code);
  if (error instanceof BusinessException && error.getStatus() < 500) {
    return {
      code: error.code,
      text:
        ERROR_TEXT[error.code as keyof typeof ERROR_TEXT] ??
        '受け付けられませんでした。内容を確認してください。',
      data: {},
    };
  }
  return {
    code: 'INTERNAL_ERROR',
    text: '処理を完了できませんでした。時間を置いて、同じ内容で再度実行してください。',
    data: {},
  };
}

// ==== 入力の部品 ====

export const dateInput = z4
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, '存在しない日付です')
  .describe('日付。YYYY-MM-DD（店舗の現地の日付）');
export const timeInput = z4
  .string()
  .regex(/^([0-2]?\d|3[0-5]):[0-5]\d$/)
  .describe('時刻。HH:MM（店舗の現地の時刻。翌日の 1 時半は 25:30）');
export const partyInput = z4.number().int().min(1).max(200);

/** 国内の書き方（090-…）と国際の書き方（+81…）を、保存する形にそろえる */
export function phoneOf(text: string | undefined): string | null {
  if (!text) return null;
  const { phones, issue } = parsePhones(text);
  if (phones.length !== 1 || issue) {
    throw new ToolRefusal(
      'invalid_phone',
      '電話番号を読み取れません。市外局番から、数字とハイフンで指定してください。',
    );
  }
  return phones[0].e164;
}

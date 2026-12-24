import { Body, Injectable, Param, PipeTransform, Query } from '@nestjs/common';
import { badRequest, notFound } from './business-error';

type Issue = { path: readonly PropertyKey[]; code?: string; message: string };
type ParseResult<T> =
  | { success: true; data: T }
  | { success: false; error: { issues: readonly Issue[] } };
/** shared と api で zod の実体が違うので、`instanceof` ではなく形で受ける */
export type ZodLike<T> = { safeParse(input: unknown): ParseResult<T> };

/**
 * #2194 `shared/contracts` の zod で入力を検査する。画面のフォームと同じ定義を使う。
 * 直すべき項目は `details.issues` に «どこが・何が» で返す（入れた値は返さない）。
 */
@Injectable()
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodLike<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (result.success) return result.data;
    const { issues } = (result as Extract<ParseResult<T>, { success: false }>)
      .error;
    throw badRequest('VALIDATION_ERROR', 'request does not match the schema', {
      issues: issues.slice(0, 50).map((issue) => ({
        path: issue.path.map(String).join('.'),
        code: issue.code ?? 'invalid',
        message: issue.message,
      })),
    });
  }
}

export const ZodBody = <T>(schema: ZodLike<T>) =>
  Body(new ZodValidationPipe(schema));
export const ZodQuery = <T>(schema: ZodLike<T>) =>
  Query(new ZodValidationPipe(schema));
export const ZodParams = <T>(schema: ZodLike<T>) =>
  Param(new ZodValidationPipe(schema));

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** パスの ID。形が違うものは «無い» と返す（DB へ渡すと 22P02 で 500 になる） */
@Injectable()
export class IdPipe implements PipeTransform<unknown, string> {
  transform(value: unknown): string {
    if (typeof value === 'string' && UUID.test(value))
      return value.toLowerCase();
    throw notFound('NOT_FOUND', 'id is not a UUID');
  }
}
export const IdParam = (name: string) => Param(name, IdPipe);

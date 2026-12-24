// core/filters/api-exception.filter.ts
import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Response } from 'express';
import { ErrorCode, BaseResponse } from '@shared/v1/res';
import { ClsService } from 'nestjs-cls';
import { CLS_KEY_REQUEST_ID } from '../cls/cls.constants';
import { REQUEST_ID_HEADER } from '../request-id/request-id.constants';
import { AppLoggerService } from '../logger/logger.service';
import {
  describeErrorForLog,
  isPrivatePath,
  payloadForLog,
} from '../logger/payload-log-policy';
import { BusinessException } from '../business/business-error';
import { toBusinessException } from '../business/db-error';

/**
 * `http-errors`（body-parser / raw-body が使う）が投げたエラーか。
 *
 * Nest の HttpException とは別系統で、`status` / `expose` を持つ素の Error として飛んでくる。
 * ⚠️ `status` を持つだけで判定しないこと。任意のライブラリのエラーが
 * たまたま `status` を持っていた場合に «そのまま返す» と、意図しないステータスや
 * 内部メッセージの露出につながる。`expose` の有無まで見て http-errors 形状に限定する。
 */
function isHttpError(
  exception: unknown,
): exception is Error & { status: number } {
  if (!(exception instanceof Error)) return false;
  const candidate = exception as Error & {
    status?: unknown;
    expose?: unknown;
  };
  return (
    typeof candidate.status === 'number' &&
    candidate.status >= 400 &&
    candidate.status < 600 &&
    typeof candidate.expose === 'boolean'
  );
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  constructor(
    private readonly cls: ClsService,
    private readonly logger: AppLoggerService,
  ) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res = ctx.getResponse<Response>();

    /* ---------- Request-ID をヘッダへ ---------- */
    const reqId = this.cls.get<string>(CLS_KEY_REQUEST_ID) ?? '';
    if (reqId) res.setHeader(REQUEST_ID_HEADER, reqId);

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code: ErrorCode = ErrorCode.INTERNAL_ERROR;
    let message = 'Internal server error';

    const logException = (
      eventName: string,
      error: unknown,
      statusOverride?: number,
    ) => {
      this.logger.error(eventName, 'ApiExceptionFilter', {
        method: req?.method,
        statusCode: statusOverride ?? res?.statusCode,
        ...payloadForLog(req?.url, req.body),
        error: error,
      });
    };

    if (isPrivatePath(req?.url)) {
      this.catchPrivate(exception, req, res);
      return;
    }

    // JSON パースエラーを詳細に処理
    if (
      exception instanceof SyntaxError &&
      exception.message.includes('JSON')
    ) {
      status = HttpStatus.BAD_REQUEST;
      code = ErrorCode.INVALID_REQUEST_BODY;
      message = `Invalid JSON format: ${exception.message}`;
      logException('JSONParseError', exception.stack, status);
    } else if (exception instanceof BadRequestException) {
      // バリデーションエラーの詳細メッセージを処理
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      // ValidationPipe が投げるエラーの場合、詳細なメッセージ配列を取得
      if (
        typeof exceptionResponse === 'object' &&
        exceptionResponse !== null &&
        'message' in exceptionResponse
      ) {
        const responseObj = exceptionResponse as any;
        if (Array.isArray(responseObj.message)) {
          // バリデーションエラーメッセージの配列
          code = ErrorCode.VALIDATION_ERROR;
          message = responseObj.message.join(', ');
        } else {
          // 単一メッセージ
          code = ErrorCode.VALIDATION_ERROR;
          message = responseObj.message || exception.message;
        }
      } else {
        // 文字列レスポンスの場合
        code = ErrorCode.VALIDATION_ERROR;
        message =
          typeof exceptionResponse === 'string'
            ? exceptionResponse
            : exception.message;
      }
      logException(`ValidationError`, exception, status);
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
        const resObj = exceptionResponse as any;

        // ここで code を拾う（MaintenanceGuard は応答と同じ `errorCode` の名前で投げる）
        const thrownCode = resObj.code ?? resObj.errorCode;
        if (
          typeof thrownCode === 'string' &&
          Object.values(ErrorCode).includes(thrownCode as ErrorCode)
        ) {
          code = thrownCode as ErrorCode;
        } else {
          code = ErrorCode.INTERNAL_ERROR;
        }

        // message もできるだけレスポンスから
        if (typeof resObj.message === 'string') {
          message = resObj.message;
        } else {
          message = exception.message;
        }
      } else {
        // 文字列レスポンスなど
        code = ErrorCode.INTERNAL_ERROR;
        message =
          typeof exceptionResponse === 'string'
            ? exceptionResponse
            : exception.message;
      }

      logException(`HttpException`, exception.stack, status);
    } else if (isHttpError(exception)) {
      // #1194 body-parser / raw-body が投げる http-errors 系。
      // これらは **Nest のルータへ到達する前** に発生するため HttpException ではなく、
      // ここが無いと下の `instanceof Error` に落ちて «未処理例外 = 500» になる。
      //
      // 実害があった: フロントログのバッチが 100 kB（express の既定上限）を超えると
      // PayloadTooLargeError → 500 になり、クライアントは 5xx を «一時障害» と分類して
      // バッチごと破棄していた（実機で status=500 count=17 として観測）。
      // 413 を返せば「送り方が悪い」とクライアント側で正しく分類できる。
      status = exception.status;
      code =
        status === HttpStatus.PAYLOAD_TOO_LARGE
          ? ErrorCode.INVALID_REQUEST_BODY
          : ErrorCode.INTERNAL_ERROR;
      message = exception.message;
      logException('HttpError', exception.stack, status);
    } else if (exception instanceof Error) {
      message = exception.message;
      logException(`UnhandledException`, exception.stack, status);
    } else {
      logException('UnknownException', exception);
    }

    const body: BaseResponse<null> = {
      data: null,
      success: false,
      errorCode: code,
      message:
        status === HttpStatus.INTERNAL_SERVER_ERROR
          ? 'Internal server error'
          : message,
    };

    res.status(status).json(body);
  }

  /**
   * #2194 店向け・予約の口。画面が `code` で文を選ぶので、code と details をそのまま返す。
   * ログには本文も、例外の文面の中の値も残さない。
   */
  private catchPrivate(exception: unknown, req: Request, res: Response) {
    const known =
      exception instanceof HttpException
        ? exception
        : toBusinessException(exception);
    const isTooLarge = !known && isHttpError(exception);
    const status =
      known?.getStatus() ??
      (isTooLarge ? exception.status : HttpStatus.INTERNAL_SERVER_ERROR);
    const thrown = known?.getResponse() as
      | { code?: unknown; errorCode?: unknown; message?: unknown }
      | string
      | undefined;
    const thrownCode =
      typeof thrown === 'object' ? (thrown.code ?? thrown.errorCode) : null;
    const code =
      typeof thrownCode === 'string'
        ? thrownCode
        : (FALLBACK_CODES[status] ?? ErrorCode.INTERNAL_ERROR);

    // 断った操作は日常なので warn。error にすると、満席のたび・計画した停止のたびに自動起票される
    const isFailure = status >= 500 && code !== ErrorCode.SERVICE_MAINTENANCE;
    this.logger[isFailure ? 'error' : 'warn'](
      'BusinessRequestFailed',
      'ApiExceptionFilter',
      {
        method: req?.method,
        url: payloadForLog(req?.url, null).url,
        statusCode: status,
        code,
        ...(isFailure ? { error: describeErrorForLog(exception) } : {}),
      },
    );

    res.status(status).json({
      data: null,
      success: false,
      errorCode: code,
      code,
      message:
        status < 500 && typeof thrown === 'object'
          ? String(thrown.message ?? code)
          : code,
      ...(known instanceof BusinessException && known.details
        ? { details: known.details }
        : {}),
    });
  }
}

/** `code` を持たない例外（Nest 自身が投げる 404 など）に付ける code */
const FALLBACK_CODES: Readonly<Record<number, string>> = {
  400: ErrorCode.VALIDATION_ERROR,
  401: 'UNAUTHENTICATED',
  403: 'PERMISSION_DENIED',
  404: ErrorCode.NOT_FOUND,
  409: ErrorCode.CONFLICT,
  413: ErrorCode.INVALID_REQUEST_BODY,
  429: 'TOO_MANY_REQUESTS',
  503: 'SERVICE_UNAVAILABLE',
};

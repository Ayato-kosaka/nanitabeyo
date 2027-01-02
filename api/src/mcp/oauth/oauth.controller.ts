import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { buildOAuthProtectedResourceMetadata } from '@modelcontextprotocol/server';
import type { Request, Response } from 'express';
import { AI_SCOPES } from '@shared/domain/aiAccess';
import { ThrottleAiService, ThrottleGuest } from '../../core/business';
import { SkipResponseWrap } from '../../core/interceptors/response-wrap.interceptor';
import { AcceptsUnstorableText } from '../../core/interceptors/storable-text.interceptor';
import { AiServiceGuard } from '../ai-service.guard';
import { AuthorizationService, requireUrls } from './authorization.service';
import { OAuthClients } from './oauth-clients.service';
import { OAuthError } from './oauth-error';

const authorizationServer = () => {
  const { issuer } = requireUrls();
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    scopes_supported: [...AI_SCOPES],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
};

/**
 * #2281 AI サービスが読む、認可の仕様の入口。URL と返事の形は公開の仕様（RFC 6749・7009・7591・8414・9728）が決めている。
 */
@Controller()
@SkipResponseWrap()
@UseGuards(AiServiceGuard)
export class OAuthController {
  constructor(
    private readonly authorization: AuthorizationService,
    private readonly clients: OAuthClients,
  ) {}

  @Get('.well-known/oauth-protected-resource/mcp/business')
  @Header('Access-Control-Allow-Origin', '*')
  @Header('Cache-Control', 'public, max-age=300')
  protectedResource() {
    const { resource } = requireUrls();
    return buildOAuthProtectedResourceMetadata({
      oauthMetadata: authorizationServer(),
      resourceServerUrl: new URL(resource),
      scopesSupported: [...AI_SCOPES],
      resourceName: 'なに食べよ 予約台帳',
    });
  }

  @Get('.well-known/oauth-authorization-server')
  @Header('Access-Control-Allow-Origin', '*')
  @Header('Cache-Control', 'public, max-age=300')
  metadata() {
    return authorizationServer();
  }

  @Get('oauth/authorize')
  @ThrottleGuest()
  async authorize(
    @Query() query: Record<string, unknown>,
    @Res() res: Response,
  ): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      res.redirect(302, await this.authorization.begin(query));
    } catch (error) {
      if (!(error instanceof OAuthError)) throw error;
      // 戻り先を確認できないため、転送せずにここで止める
      res
        .status(400)
        .setHeader(
          'Content-Security-Policy',
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        )
        .type('html')
        .send(errorPage(error.code));
    }
  }

  @Post('oauth/token')
  @HttpCode(200)
  @ThrottleAiService()
  token(@Req() req: Request, @Res() res: Response): Promise<void> {
    return reply(res, () => this.authorization.exchange(req.body));
  }

  @Post('oauth/revoke')
  @ThrottleAiService()
  revoke(@Req() req: Request, @Res() res: Response): Promise<void> {
    return reply(res, async () => {
      await this.authorization.revoke(req.body);
      return {};
    });
  }

  @Post('oauth/register')
  @ThrottleGuest()
  @AcceptsUnstorableText('名称の制御文字は、空白にして受け取る（nameSchema）')
  register(@Body() body: unknown, @Res() res: Response): Promise<void> {
    return reply(
      res,
      async () => {
        const client = await this.clients.register(body);
        return {
          client_id: client.client_id,
          client_id_issued_at: Math.floor(Date.now() / 1000),
          client_name: client.display_name,
          redirect_uris: client.redirect_uris,
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        };
      },
      201,
    );
  }
}

/** 成功も失敗も、仕様が決めた形で返す（この API の共通の形に包まない） */
async function reply(
  res: Response,
  work: () => Promise<object>,
  status = 200,
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const body = await work();
    res.status(status).json(body);
  } catch (error) {
    if (!(error instanceof OAuthError)) throw error;
    res.status(error.status).json(error);
  }
}

/** `code` は固定の語だけ（相手の送った値を画面に出さない） */
const errorPage = (code: string) => `<!doctype html>
<html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>接続を開始できませんでした</title>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1.5rem;line-height:1.8">
<h1 style="font-size:1.25rem">接続を開始できませんでした</h1>
<p>AI サービスから届いた情報を確認できませんでした。AI サービスの画面に戻り、接続を再度お試しください。</p>
<p style="color:#666">エラーコード: ${code}</p></body></html>`;

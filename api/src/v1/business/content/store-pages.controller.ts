import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import {
  publicLanguageInput,
  type PublicNews,
  type PublicPhotos,
  type PublicReply,
  type PublicVideo,
} from '@shared/contracts/menus';
import { AuthAnonGuard } from '../../../core/auth/auth.guard';
import { ZodQuery } from '../../../core/business';
import { StorePagesService } from './store-pages.service';

type Language = { lang?: string };
/** 端末の言語（`zh-CN`）から、翻訳の列のキー（`zh`）へ */
export const languageOf = ({ lang }: Language): string =>
  (lang ?? 'ja').split('-')[0].toLowerCase();

/** #2194 店舗が登録した内容。一般向けのアプリの店舗詳細が読む（店舗向けのログインは不要） */
@Controller('v1/restaurants/:id')
@UseGuards(AuthAnonGuard)
export class StorePagesController {
  constructor(private readonly pages: StorePagesService) {}

  @Get('photos')
  photos(@Param('id', ParseUUIDPipe) id: string): Promise<PublicPhotos> {
    return this.pages.photos(id);
  }

  @Get('videos')
  videos(@Param('id', ParseUUIDPipe) id: string): Promise<PublicVideo[]> {
    return this.pages.videos(id);
  }

  @Get('replies')
  replies(@Param('id', ParseUUIDPipe) id: string): Promise<PublicReply[]> {
    return this.pages.replies(id);
  }

  @Get('news')
  news(
    @Param('id', ParseUUIDPipe) id: string,
    @ZodQuery(publicLanguageInput) query: Language,
  ): Promise<PublicNews[]> {
    return this.pages.news(id, languageOf(query));
  }
}

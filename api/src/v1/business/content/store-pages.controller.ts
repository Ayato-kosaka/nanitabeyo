import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import {
  publicLanguageInput,
  type PublicMenus,
  type PublicNews,
  type PublicPhotos,
  type PublicReply,
  type PublicVideo,
} from '@shared/contracts/menus';
import { AuthAnonGuard } from '../../../core/auth/auth.guard';
import { ZodQuery } from '../../../core/business';
import { StorePagesService } from './store-pages.service';

type Language = { lang?: string };
/** 端末の言葉（`zh-CN`）から、訳の欄の鍵（`zh`）へ */
const languageOf = ({ lang }: Language): string =>
  (lang ?? 'ja').split('-')[0].toLowerCase();

/** #2194 店が自分で出したもの。一般向けのアプリの店のページが読む（店向けのログインは要らない） */
@Controller('v1/restaurants/:id')
@UseGuards(AuthAnonGuard)
export class StorePagesController {
  constructor(private readonly pages: StorePagesService) {}

  @Get('menus')
  menus(
    @Param('id', ParseUUIDPipe) id: string,
    @ZodQuery(publicLanguageInput) query: Language,
  ): Promise<PublicMenus> {
    return this.pages.menus(id, languageOf(query));
  }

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

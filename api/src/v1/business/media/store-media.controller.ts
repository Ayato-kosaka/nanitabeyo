import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { StoreImageFiles } from './store-image-files';

/** 手元の環境でだけ、フォルダに保存した画像を返し、動画の送信を受け取る。本番では CDN と保存先が行い、ここは必ず 404 */
@Controller('v1/store-media')
export class StoreMediaController {
  constructor(private readonly files: StoreImageFiles) {}

  @Get('*path')
  read(@Req() request: Request, @Res() response: Response): void {
    const file = this.files.localFile(pathOf(request));
    if (!file) throw new NotFoundException();
    if (file.endsWith('.webp')) response.type('image/webp');
    response.sendFile(file);
  }

  /** 動画の送信。本番では、署名付きの URL で保存先へ直接送信する */
  @Put('*path')
  @HttpCode(200)
  async write(@Req() request: Request): Promise<void> {
    const file = this.files.localUploadFile(pathOf(request));
    if (!file) throw new NotFoundException();
    await mkdir(dirname(file), { recursive: true });
    await pipeline(request, createWriteStream(file));
  }
}

const pathOf = (request: Request) =>
  request.path.replace(/^\/v1\/store-media\//, '');

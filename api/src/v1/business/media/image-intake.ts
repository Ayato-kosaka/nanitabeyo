import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  IMAGE_TYPES,
  type ImageWarning,
  MAX_IMAGE_BYTES,
} from '@shared/contracts/storeMedia';
import { MENU_PHOTO_RATIO } from '@shared/domain/menu';
import {
  type Focal,
  parseStoreImagePath,
  STORE_IMAGE_SIZES,
  storeImageDirectory,
  storeImageFile,
  storeImagePath,
  type StoreImageSize,
} from '@shared/domain/storeImage';
import type { Request } from 'express';
import sharp = require('sharp');
import { unprocessable } from '../../../core/business';
import { env } from '../../../core/config/env';
import { StoreImageFiles } from './store-image-files';

/** 1 億画素を超える画像は、開くだけで API の 1 台ぶんのメモリを使う */
const MAX_PIXELS = 100_000_000;
/** 640px に縮めて見たときの値。ピントの合った写真は 1.6 以上、目で見てぼけた写真は 0.2 前後だった */
const BLURRY_BELOW = 0.5;
const DARK_BELOW = 35;
/** 店のページのいちばん上（スマホの幅いっぱい）で粗く見え始める大きさ */
const SMALL_BELOW = 800;

/**
 * 画像を開くのは、API の 1 台につき同時に 1 枚。
 *
 * 【設計】8 枚を同時に縮めると、1 枚のときより約 170MB 多く使う（手元の実測）。写真をまとめて
 * 登録した操作だけで API の 1 台がメモリの上限を超え、ほかの店舗の操作も含めて応答が切れる
 */
let last: Promise<unknown> = Promise.resolve();
export function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const turn = last.then(work, work);
  last = turn.catch(() => undefined);
  return turn;
}

/** 縦長に切り抜いた写真の幅の上限。一般向けアプリは 1024px に縮めて表示する */
const PORTRAIT_WIDTH = 1440;
/** 切り抜いた後の高さがこれより小さいと、画面いっぱいに表示したときに粗く見える */
const PORTRAIT_SMALL_BELOW = 1280;

/** 文字を読み取るときの長い辺。これより大きくても、読み取りの側で縮められる */
const READING_EDGE = 2560;

export type TakenImage = {
  path: string;
  width: number;
  height: number;
  warnings: ImageWarning[];
};

export type PortraitImage = Omit<TakenImage, 'path'> & { webp: Buffer };

/** 縦横比 9:16 で切り抜く範囲。`focal` は残す位置で、CSS の object-position と同じ数え方 */
export function portraitCrop(
  { width, height }: { width: number; height: number },
  focal: Focal,
): { left: number; top: number; width: number; height: number } {
  const isWide = width / height > MENU_PHOTO_RATIO;
  const cropped = {
    width: isWide ? Math.max(1, Math.round(height * MENU_PHOTO_RATIO)) : width,
    height: isWide ? height : Math.max(1, Math.round(width / MENU_PHOTO_RATIO)),
  };
  return {
    left: Math.round(((width - cropped.width) * focal.x) / 100),
    top: Math.round(((height - cropped.height) * focal.y) / 100),
    ...cropped,
  };
}

/** 届いた画像 1 枚を、向きと大きさをそろえて置く。撮った場所などの付いてきた情報は、ここで消える */
@Injectable()
export class ImageIntake {
  constructor(private readonly files: StoreImageFiles) {}

  async take(storeId: string, request: Request): Promise<TakenImage> {
    const original = await readImage(request);
    return oneAtATime(() => this.place(storeId, original));
  }

  private async place(storeId: string, original: Buffer): Promise<TakenImage> {
    const { width, height, warnings } = await inspect(original);
    const directory = storeImageDirectory(
      env.API_NODE_ENV,
      storeId,
      randomUUID(),
    );
    for (const size of Object.keys(STORE_IMAGE_SIZES) as StoreImageSize[]) {
      const edge = STORE_IMAGE_SIZES[size];
      const resized = await open(original)
        .rotate()
        .resize({
          width: edge,
          height: edge,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality: 82 })
        .toBuffer();
      await this.files.save(storeImageFile(directory, size), resized);
    }
    return { path: storeImagePath(directory), width, height, warnings };
  }

  /** 料理の写真を、一般向けアプリの投稿と同じ縦長に切り抜いて渡す。置き場所は呼び出し側が決める */
  async takePortrait(request: Request, focal: Focal): Promise<PortraitImage> {
    const original = await readImage(request);
    return oneAtATime(async () => {
      const { warnings, ...size } = await inspect(original);
      const crop = portraitCrop(size, focal);
      const { data, info } = await open(original)
        .rotate()
        .extract(crop)
        .resize({ width: PORTRAIT_WIDTH, withoutEnlargement: true })
        .webp({ quality: 90 })
        .toBuffer({ resolveWithObject: true });
      return {
        webp: data,
        width: info.width,
        height: info.height,
        warnings: [
          ...(crop.height < PORTRAIT_SMALL_BELOW ? (['small'] as const) : []),
          ...warnings.filter((warning) => warning !== 'small'),
        ],
      };
    });
  }

  /** 届いた画像を、どこにも置かずに渡す（メニュー表の読み取り）。向きをそろえた JPEG にする */
  async prepareForReading(
    request: Request,
  ): Promise<{ jpeg: Buffer; warnings: ImageWarning[] }> {
    const original = await readImage(request);
    return oneAtATime(async () => {
      const { warnings } = await inspect(original);
      const jpeg = await open(original)
        .rotate()
        .resize({
          width: READING_EDGE,
          height: READING_EDGE,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .jpeg({ quality: 88 })
        .toBuffer();
      return { jpeg, warnings };
    });
  }
}

/** この店が上げた画像か。ほかの店の画像や、外の URL を付けさせない */
export function assertOwnImage(storeId: string, path: string | null): void {
  if (path !== null && parseStoreImagePath(path)?.storeId !== storeId)
    throw unprocessable('IMAGE_UNREADABLE', 'image does not belong to store');
}

const open = (buffer: Buffer) =>
  sharp(buffer, { failOn: 'error', limitInputPixels: MAX_PIXELS });

async function inspect(original: Buffer): Promise<Omit<TakenImage, 'path'>> {
  try {
    const { info, data } = await open(original)
      .rotate()
      .resize({ width: 640, height: 640, fit: 'inside' })
      .greyscale()
      .png()
      .toBuffer({ resolveWithObject: true });
    const { sharpness, channels } = await sharp(data).stats();
    const source = await open(original).metadata();
    // EXIF の向きが横倒し（5〜8）なら、縦と横が入れ替わる
    const isTurned = (source.orientation ?? 1) >= 5;
    const [width, height] = isTurned
      ? [source.height, source.width]
      : [source.width, source.height];
    if (!width || !height || !info.width) throw new Error('no size');
    const warnings: ImageWarning[] = [];
    if (Math.max(width, height) < SMALL_BELOW) warnings.push('small');
    if (sharpness < BLURRY_BELOW) warnings.push('blurry');
    if (channels[0].mean < DARK_BELOW) warnings.push('dark');
    return { width, height, warnings };
  } catch {
    throw unprocessable('IMAGE_UNREADABLE', 'image could not be decoded');
  }
}

/**
 * 本文をそのまま読む。
 *
 * 【設計】ミドルウェアで先に読むと、鍵の無い相手の 20MB もメモリに載せてしまう。
 * 権限を確かめた後の、口の中で読む。
 */
async function readImage(request: Request): Promise<Buffer> {
  const type = String(request.headers['content-type'] ?? '').split(';')[0];
  if (!(IMAGE_TYPES as readonly string[]).includes(type))
    throw unprocessable('IMAGE_UNREADABLE', 'content-type is not an image');
  if (Number(request.headers['content-length'] ?? 0) > MAX_IMAGE_BYTES)
    throw unprocessable('IMAGE_TOO_LARGE');
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > MAX_IMAGE_BYTES) throw unprocessable('IMAGE_TOO_LARGE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

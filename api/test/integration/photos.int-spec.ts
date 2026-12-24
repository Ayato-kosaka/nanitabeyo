import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ItemsResult, PublicPhotos } from '@shared/contracts/menus';
import type {
  CreatedPhoto,
  PhotoList,
  UploadedImage,
} from '@shared/contracts/storeMedia';
import { parseStoreImagePath } from '@shared/domain/storeImage';
import sharp = require('sharp');
import { type Caller, startTestApi, type TestApi } from './support/api';
import { createTestUser, type TestUser } from './support/auth';
import {
  createTestRestaurant,
  createTestStore,
  type TestStore,
} from './support/store';

let api: TestApi;
let store: TestStore;
let restaurantId: string;

const uploader = (user: TestUser, type = 'image/jpeg'): Caller =>
  api.caller({ authorization: `Bearer ${user.token}`, 'content-type': type });
/** 上半分が白、下半分が黒の画像。向きが直ったかを、画素で確かめられる */
const picture = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#000' } })
    .composite([
      {
        input: {
          create: {
            width,
            height: Math.floor(height / 2),
            channels: 3,
            background: '#fff',
          },
        },
        gravity: 'north',
      },
    ])
    .jpeg();
const add = async (kind = 'interior', id = randomUUID()) =>
  uploader(store.manager)<CreatedPhoto>(
    'post',
    store.path(`/photos?id=${id}&kind=${kind}`),
    await picture(1600, 1200).toBuffer(),
  );
const fileOf = (path: string, size = '') =>
  join(
    process.env.BUSINESS_MEDIA_LOCAL_DIR as string,
    parseStoreImagePath(path)?.directory as string,
    size,
  );
const readPublic = async () => {
  const visitor = createTestUser({ isAnonymous: true });
  const reply = await api.caller({
    authorization: `Bearer ${visitor.token}`,
  })<PublicPhotos>('get', `/v1/restaurants/${restaurantId}/photos`);
  return reply.data;
};

beforeAll(async () => {
  api = await startTestApi();
  store = await createTestStore(api);
  restaurantId = await createTestRestaurant(api, '写真の店');
  await api.db.stores.update({
    where: { id: store.storeId },
    data: {
      restaurant_id: restaurantId,
      verification_status: 'verified',
      verified_at: new Date(),
    },
  });
});
afterAll(() => api.close());

describe('写真を上げる', () => {
  it('横倒しで撮った写真を立てて、3 つの大きさで置く。撮った場所は残さない', async () => {
    const sideways = await picture(3000, 1500)
      .withExif({ IFD0: { Copyright: 'secret' } })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const reply = await uploader(store.manager)<UploadedImage>(
      'post',
      store.path('/media/images'),
      sideways,
    );
    expect(reply.status).toBe(201);
    expect(reply.data).toMatchObject({
      width: 1500,
      height: 3000,
      image: { focal: { x: 50, y: 50 } },
    });
    const { path } = reply.data.image;
    expect(readdirSync(fileOf(path)).sort()).toEqual([
      'full.webp',
      'medium.webp',
      'thumb.webp',
    ]);
    const full = await sharp(fileOf(path, 'full.webp')).metadata();
    expect([full.width, full.height, full.exif]).toEqual([
      1024,
      2048,
      undefined,
    ]);
    // 6 は «右へ 90 度回して見る»。上の白い半分が、右の半分に来る
    const { data, info } = await sharp(fileOf(path, 'thumb.webp'))
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const middle = Math.floor(info.height / 2) * info.width * info.channels;
    expect(data[middle]).toBeLessThan(40);
    expect(data[middle + (info.width - 1) * info.channels]).toBeGreaterThan(
      215,
    );
  });

  it('小さい・ぼけた写真は、上げられるが理由を返す。画像でないものは受けない', async () => {
    const small = await uploader(store.manager)<UploadedImage>(
      'post',
      store.path('/media/images'),
      await sharp(await picture(400, 300).toBuffer())
        .blur(8)
        .jpeg()
        .toBuffer(),
    );
    expect(small.data.warnings).toEqual(['small', 'blurry']);
    const text = Buffer.from('not an image');
    for (const type of ['image/jpeg', 'application/pdf']) {
      const reply = await uploader(store.manager, type)(
        'post',
        store.path('/media/images'),
        text,
      );
      expect([type, reply.code]).toEqual([type, 'IMAGE_UNREADABLE']);
    }
    const huge = await uploader(store.manager)(
      'post',
      store.path('/media/images'),
      Buffer.alloc(21 * 1024 * 1024),
    );
    expect(huge.code).toBe('IMAGE_TOO_LARGE');
  });

  it('同じ写真の送り直しは 1 枚。スタッフは上げられない', async () => {
    const id = randomUUID();
    await add('food', id);
    await add('food', id);
    const { data } = await store.manager.call<PhotoList>(
      'get',
      store.path('/photos'),
    );
    expect(data.photos.filter((photo) => photo.id === id)).toHaveLength(1);
    const refused = await uploader(store.staff)(
      'post',
      store.path(`/photos?id=${randomUUID()}&kind=food`),
      await picture(1000, 800).toBuffer(),
    );
    expect(refused.code).toBe('PERMISSION_DENIED');
  });
});

describe('代表の 1 枚と、見せる・見せない', () => {
  it('代表は 1 枚だけ。元の写真は残り、ピント位置は別に持てる', async () => {
    const first = (await add('exterior')).data.photo;
    const second = (await add('interior')).data.photo;
    const setCover = (photoId: string, focal?: { x: number; y: number }) =>
      store.manager.call('put', store.path('/photos/cover'), {
        photoId,
        focal,
      });
    await Promise.all([setCover(first.id), setCover(second.id)]);
    const last = await setCover(second.id, { x: 20, y: 80 });
    expect(last.data).toMatchObject({
      kind: 'cover',
      image: { focal: { x: 20, y: 80 }, fullUrl: second.image.fullUrl },
    });
    const { data } = await store.manager.call<PhotoList>(
      'get',
      store.path('/photos'),
    );
    expect(data.photos.filter((photo) => photo.kind === 'cover')).toHaveLength(
      1,
    );
    expect(data.photos.find((photo) => photo.id === second.id)).toMatchObject({
      kind: 'interior',
      image: { focal: { x: 50, y: 50 } },
    });

    const shown = await readPublic();
    expect(shown.cover?.image.focal).toEqual({ x: 20, y: 80 });
    expect(shown.photos.map((photo) => photo.id)).toContain(first.id);
    expect(shown.photos.map((photo) => photo.id)).not.toContain(second.id);

    await store.manager.call('patch', store.path(`/photos/${first.id}`), {
      isPublished: false,
      caption: ' 外観 ',
    });
    expect((await readPublic()).photos.map((photo) => photo.id)).not.toContain(
      first.id,
    );
  });

  it('並べ替えが効き、代表に使っている写真を消しても、代表の画像は残る', async () => {
    const [a, b] = [(await add()).data.photo, (await add()).data.photo];
    await store.manager.call('put', store.path('/photos/order'), {
      ids: [b.id, a.id],
    });
    const { data } = await store.manager.call<PhotoList>(
      'get',
      store.path('/photos'),
    );
    const ids = data.photos.map((photo) => photo.id);
    expect(ids.indexOf(b.id)).toBeLessThan(ids.indexOf(a.id));

    await store.manager.call('put', store.path('/photos/cover'), {
      photoId: a.id,
    });
    await store.manager.call('delete', store.path(`/photos/${a.id}`));
    expect(existsSync(fileOf(a.image.path, 'full.webp'))).toBe(true);
    const { cover } = await readPublic();
    expect(cover?.image.fullUrl).toBe(a.image.fullUrl);
    await store.manager.call('delete', store.path(`/photos/${cover?.id}`));
    expect(existsSync(fileOf(a.image.path))).toBe(false);
    await store.manager.call('delete', store.path(`/photos/${b.id}`));
    expect(existsSync(fileOf(b.image.path))).toBe(false);
  });

  it('上げた画像を品に付けられ、客のページから開ける', async () => {
    const uploaded = await uploader(store.manager)<UploadedImage>(
      'post',
      store.path('/media/images'),
      await picture(1200, 900).toBuffer(),
    );
    const menuId = randomUUID();
    const itemId = randomUUID();
    await store.manager.call('post', store.path('/menus'), {
      id: menuId,
      name: '本日',
      kind: 'dinner',
    });
    const created = await store.manager.call<ItemsResult>(
      'post',
      store.path(`/menus/${menuId}/items`),
      {
        items: [
          { id: itemId, name: '丼', imagePath: uploaded.data.image.path },
        ],
      },
    );
    const url = new URL(created.data.items[0].image?.thumbUrl as string);
    const image = await api.caller()('get', url.pathname);
    expect(image.status).toBe(200);
    const outside = await api.caller()(
      'get',
      '/v1/store-media/..%2f..%2fetc%2fpasswd',
    );
    expect(outside.status).toBe(404);
  });
});

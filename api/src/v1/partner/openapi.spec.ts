import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { buildOpenApi } from './openapi';
import { PartnerController } from './partner.controller';

const FILE = resolve(
  __dirname,
  '../../../../docs/api/partner-pos.openapi.json',
);
type Document = {
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, unknown> };
};
const document = buildOpenApi() as Document;

describe('公開する API の文書', () => {
  it('書き出してあるファイルが、いまの契約と同じ（直し方: UPDATE_PARTNER_OPENAPI=1 を付けて流す）', () => {
    const text = `${JSON.stringify(document, null, '\t')}\n`;
    if (process.env.UPDATE_PARTNER_OPENAPI) writeFileSync(FILE, text);
    expect(existsSync(FILE)).toBe(true);
    expect(JSON.parse(readFileSync(FILE, 'utf8'))).toEqual(JSON.parse(text));
  });

  it('実際の API と、載っている API が過不足なく同じ', () => {
    const proto = PartnerController.prototype as unknown as Record<
      string,
      object
    >;
    const real = Object.getOwnPropertyNames(proto).flatMap((name) => {
      const path = Reflect.getMetadata(PATH_METADATA, proto[name]) as string;
      const method = Reflect.getMetadata(METHOD_METADATA, proto[name]) as
        | RequestMethod
        | undefined;
      return method !== undefined
        ? [
            `${RequestMethod[method].toLowerCase()} /${path.replace(/:\w+/, '{}')}`,
          ]
        : [];
    });
    const written = Object.entries(document.paths).flatMap(([path, methods]) =>
      Object.keys(methods).map(
        (method) => `${method} ${path.replace(/\{\w+\}/, '{}')}`,
      ),
    );
    expect(written.sort()).toEqual(real.sort());
  });

  it('参照先の無い $ref が無い', () => {
    const names = [
      ...JSON.stringify(document).matchAll(/#\/components\/schemas\/(\w+)/g),
    ].map((match) => match[1]);
    expect(names.length).toBeGreaterThan(20);
    for (const name of names) {
      expect(Object.keys(document.components.schemas)).toContain(name);
    }
  });
});

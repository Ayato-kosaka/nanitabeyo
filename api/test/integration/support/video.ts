/** 長さの情報だけを持つ mp4。映像のデータは無く、再生はできない */
export function mp4Of(seconds: number, handler: 'vide' | 'soun' = 'vide') {
  const box = (type: string, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    const header = Buffer.alloc(8);
    header.writeUInt32BE(body.length + 8);
    header.write(type, 4, 'latin1');
    return Buffer.concat([header, body]);
  };
  /** 版・作成日時・更新日時の 12 バイトの後に、時間の単位と長さが並ぶ */
  const time = (type: string) => {
    const body = Buffer.alloc(24);
    body.writeUInt32BE(1000, 12);
    body.writeUInt32BE(seconds * 1000, 16);
    return box(type, body);
  };
  const kind = Buffer.alloc(24);
  kind.write(handler, 8, 'latin1');
  return Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\0\0isom', 'latin1')),
    box('mdat', Buffer.alloc(64)),
    box(
      'moov',
      time('mvhd'),
      box('trak', box('mdia', time('mdhd'), box('hdlr', kind))),
    ),
  ]);
}

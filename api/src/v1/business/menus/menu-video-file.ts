/**
 * #2246 動画のファイル（mp4・mov）の先頭の情報から、長さを読む。
 *
 * 【設計】端末が送った長さを信頼せず、保存先のファイルから読む。ファイル全体は読み込まず、
 * 長さが入っている `moov` の部分だけを範囲指定で読む。変換を始める前に判定するため、変換処理の結果を使わない。
 */
type ReadRange = (start: number, length: number) => Promise<Buffer>;
type Box = { type: string; start: number; end: number };

/** `moov` の大きさの上限。120 秒の動画では 1MB 程度に収まる */
const MAX_MOOV_BYTES = 16 * 1024 * 1024;
const MAX_TOP_BOXES = 200;
/** 先頭に置かれる種類。ほかの形式のファイルを除く */
const FIRST_BOXES = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip']);

function boxAt(header: Buffer, start: number, limit: number): Box | null {
  if (header.length < 8) return null;
  let size = header.readUInt32BE(0);
  let headerSize = 8;
  if (size === 1) {
    if (header.length < 16) return null;
    size = Number(header.readBigUInt64BE(8));
    headerSize = 16;
  } else if (size === 0) size = limit - start;
  const end = start + size;
  if (size < headerSize || end > limit) return null;
  return {
    type: header.toString('latin1', 4, 8),
    start: start + headerSize,
    end,
  };
}

function childrenOf(moov: Buffer, { start, end }: Omit<Box, 'type'>): Box[] {
  const boxes: Box[] = [];
  for (let at = start; at < end; ) {
    const box = boxAt(moov.subarray(at, at + 16), at, end);
    if (!box) break;
    boxes.push(box);
    at = box.end;
  }
  return boxes;
}

/** `mvhd`・`mdhd`。どちらも «時間の単位» と «長さ» を同じ位置に持つ */
function durationMsOf(moov: Buffer, box: Box | undefined): number {
  if (!box) return 0;
  const isLong = moov[box.start] === 1;
  const at = box.start + (isLong ? 20 : 12);
  if (at + (isLong ? 12 : 8) > box.end) return 0;
  const scale = moov.readUInt32BE(at);
  const length = isLong
    ? Number(moov.readBigUInt64BE(at + 4))
    : moov.readUInt32BE(at + 4);
  return scale === 0 ? 0 : (length / scale) * 1000;
}

/** 映像を含む mp4・mov の長さ（ミリ秒）。読めないファイルは null */
export async function readVideoDurationMs(
  read: ReadRange,
  byteSize: number,
): Promise<number | null> {
  let moovBox: Box | null = null;
  for (let at = 0, count = 0; at < byteSize && count < MAX_TOP_BOXES; count++) {
    const header = await read(at, Math.min(16, byteSize - at));
    const box = boxAt(header, at, byteSize);
    if (!box || (at === 0 && !FIRST_BOXES.has(box.type))) return null;
    if (box.type === 'moov') {
      moovBox = box;
      break;
    }
    at = box.end;
  }
  if (!moovBox || moovBox.end - moovBox.start > MAX_MOOV_BYTES) return null;
  const moov = await read(moovBox.start, moovBox.end - moovBox.start);
  const boxes = childrenOf(moov, { start: 0, end: moov.length });
  const videos = boxes
    .filter((box) => box.type === 'trak')
    .flatMap((track) => childrenOf(moov, track))
    .filter((box) => box.type === 'mdia')
    .map((media) => childrenOf(moov, media))
    .filter((parts) => {
      const handler = parts.find((part) => part.type === 'hdlr');
      return (
        handler !== undefined &&
        moov.toString('latin1', handler.start + 8, handler.start + 12) ===
          'vide'
      );
    });
  if (videos.length === 0) return null;
  // 全体の長さと映像の長さの長い方。片方だけを短く書いたファイルを通さない
  const durationMs = Math.max(
    durationMsOf(
      moov,
      boxes.find((box) => box.type === 'mvhd'),
    ),
    ...videos.map((parts) =>
      durationMsOf(
        moov,
        parts.find((part) => part.type === 'mdhd'),
      ),
    ),
  );
  return durationMs > 0 && Number.isFinite(durationMs)
    ? Math.round(durationMs)
    : null;
}

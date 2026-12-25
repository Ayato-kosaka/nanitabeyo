import type { McpServer } from '@modelcontextprotocol/server';
import type { Timeline } from './timeline';

/**
 * #2281 対話の画面の中に、予約を時間帯の図として表示するためのページ（MCP Apps の ui リソース）。
 *
 * 【設計】
 * - 画面拡張に対応した AI サービスは、道具の `_meta.ui.resourceUri` からこのページを読み、道具の結果
 *   （structuredContent.timeline）を渡す。対応していない相手は、同じ結果の文章と表だけを使う。
 * - 外部への通信・保存・画面からの操作は持たない（csp に接続先を 1 つも書かない）。表示する値はすべて
 *   textContent で入れ、入力された文章が画面の要素や命令として解釈されないようにする。
 * - 色と文字は、相手の画面が渡す値（--color-* / --font-sans）を優先し、無ければ下の既定値を使う。
 */
export const TIMELINE_URI = 'ui://nanitabeyo/reservation-timeline.html';
export const UI_MIME_TYPE = 'text/html;profile=mcp-app';

/** 道具の `_meta`。2 つ目は、同じ意味を別の名前で読む AI サービスのため */
export const TIMELINE_META = {
  ui: { resourceUri: TIMELINE_URI, visibility: ['model'] },
  'openai/outputTemplate': TIMELINE_URI,
};

export function registerTimelineView(server: McpServer): void {
  server.registerResource(
    'reservation-timeline',
    TIMELINE_URI,
    {
      title: '予約のタイムライン',
      description: '予約を、卓と時間帯の図で表示する画面',
      mimeType: UI_MIME_TYPE,
    },
    () => ({
      contents: [
        {
          uri: TIMELINE_URI,
          mimeType: UI_MIME_TYPE,
          text: TIMELINE_HTML,
          _meta: {
            ui: {
              csp: { connectDomains: [], resourceDomains: [] },
              prefersBorder: true,
            },
          },
        },
      ],
    }),
  );
}

type Tone = Timeline['rows'][number]['bars'][number]['tone'];
const LIGHT: Record<Tone, [bg: string, line: string, ink: string]> = {
  confirmed: ['#ffffff', '#8a9099', '#111827'],
  pending: ['#fff1d6', '#b45309', '#7a4a00'],
  seated: ['#dce8f6', '#1d5fbf', '#173f7a'],
  done: ['#f3f4f6', '#c4c9d1', '#4b5563'],
  blocked: ['#e5e7eb', '#8a9099', '#374151'],
};
const DARK: typeof LIGHT = {
  confirmed: ['#2b313b', '#9ca3af', '#f9fafb'],
  pending: ['#4a3410', '#f0b04a', '#ffe2ad'],
  seated: ['#1d3557', '#7fb0ee', '#dce8f6'],
  done: ['#20252d', '#4b5563', '#b6bcc6'],
  blocked: ['#374151', '#6b7280', '#d1d5db'],
};
/** 暗い画面の色は :where で重ねる。詳細度を上げると、対象の予約の枠の色（.bar.target）まで上書きする */
const tones = (palette: typeof LIGHT) =>
  Object.entries(palette)
    .map(
      ([tone, [bg, line, ink]]) =>
        `.${tone}{background:${bg};border-color:${line};color:${ink}}`,
    )
    .join('');

const STYLE = `
:root{color-scheme:light dark;--bg:var(--color-background-primary,#fff);--ink:var(--color-text-primary,#111827);--sub:var(--color-text-secondary,#4b5563);--grid:var(--color-border-tertiary,#e5e7eb);--now:#c8401f;--target:#c8401f}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 var(--font-sans,system-ui,-apple-system,"Hiragino Sans","Noto Sans JP","Noto Sans CJK JP",sans-serif)}
main{padding:16px}
h1{margin:0;font-size:16px;font-weight:600}
.sub{margin:2px 0 12px;color:var(--sub);font-size:13px}
.scroll{overflow-x:auto}
.chart{min-width:max(100%,var(--min));display:grid;grid-template-columns:minmax(64px,auto) 1fr}
.name{position:sticky;left:0;z-index:2;background:var(--bg);padding:0 12px 0 0;display:flex;flex-direction:column;justify-content:center;font-weight:600;max-width:140px;overflow-wrap:anywhere}
.name small{font-weight:400;color:var(--sub);font-size:12px}
.hours,.lane{position:relative}
.hours{height:20px;color:var(--sub);font-size:12px;font-variant-numeric:tabular-nums}
.hours span{position:absolute;transform:translateX(-50%)}
.hours span:first-child{transform:none}
.hours span.last{transform:translateX(-100%)}
.lane{height:48px;border-top:1px solid var(--grid);background:repeating-linear-gradient(to right,var(--grid) 0 1px,transparent 1px calc(100%/var(--hours)))}
.bar{position:absolute;top:4px;bottom:4px;border:1px solid;border-radius:6px;padding:2px 8px;overflow:hidden;font-size:13px;line-height:1.35;white-space:nowrap}
.bar p{margin:0;display:flex;flex-wrap:wrap;column-gap:4px;height:1.35em;overflow:hidden}
.bar b{flex:none;font-weight:600;font-variant-numeric:tabular-nums}
.bar span{flex:1 1 2.5em;min-width:2.5em;overflow:hidden;text-overflow:ellipsis}
.bar i{display:block;font-style:normal;font-size:12px;overflow:hidden;text-overflow:ellipsis}
.bar.target{border:2px solid var(--target)}
.bar.earlier,.bar.later{padding:2px 6px}
.bar.earlier{border-left-style:dashed;border-top-left-radius:0;border-bottom-left-radius:0}
.bar.later{border-right-style:dashed;border-top-right-radius:0;border-bottom-right-radius:0}
.now{position:absolute;top:0;bottom:0;width:2px;background:var(--now);z-index:1}
.empty{color:var(--sub);margin:0}
${tones(LIGHT)}
:root[data-theme=dark]{--bg:var(--color-background-primary,#171b21);--ink:var(--color-text-primary,#f9fafb);--sub:var(--color-text-secondary,#b6bcc6);--grid:var(--color-border-tertiary,#374151);--now:#ff8a6b;--target:#ff8a6b}
${tones(DARK).replace(/\./g, ':where(:root[data-theme=dark]) .')}
`;

/** ページの中だけで動く。値は structuredContent.timeline の形（Timeline）を前提とし、違う形なら表示しない */
const SCRIPT = `
(() => {
  const root = document.documentElement;
  const main = document.querySelector('main');
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const time = (minute) => Math.floor(minute / 60) + ':' + String(minute % 60).padStart(2, '0');
  const TONES = ['confirmed', 'pending', 'seated', 'done', 'blocked'];

  const APP = { name: 'nanitabeyo-reservation-timeline', version: '1.0.0' };

  let nextId = 1;
  const waiting = new Map();
  const post = (message) => parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
  const request = (method, params) => new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    post({ id, method, params });
  });

  const applyHost = (context) => {
    if (!context) return;
    const isDark = context.theme ? context.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = isDark ? 'dark' : 'light';
    const variables = context.styles && context.styles.variables;
    for (const [name, value] of Object.entries(variables || {})) {
      if (name.startsWith('--') && typeof value === 'string') root.style.setProperty(name, value);
    }
  };

  const draw = (timeline) => {
    if (!timeline || !Array.isArray(timeline.rows)) return;
    const from = Number(timeline.startMinute);
    const span = Number(timeline.endMinute) - from;
    if (!(span > 0)) return;
    const hours = Math.round(span / 60);
    const at = (minute) => ((minute - from) / span) * 100 + '%';

    main.replaceChildren(make('h1', '', timeline.title), make('p', 'sub', timeline.subtitle));
    if (timeline.rows.length === 0) {
      main.append(make('p', 'empty', '予約はありません'));
      return;
    }
    const chart = make('div', 'chart');
    chart.style.setProperty('--hours', hours);
    // 1 件の予約の前後（6 時間以内）は、スマートフォンの幅に収める。1 日の図は、文字を読める幅を優先して横に動かす
    chart.style.setProperty('--min', (hours <= 6 ? 64 + hours * 46 : 100 + hours * 64) + 'px');
    const scale = make('div', 'hours');
    scale.setAttribute('aria-hidden', 'true');
    for (let i = 0; i <= hours; i++) {
      const label = make('span', i === hours ? 'last' : '', time(from + i * 60));
      label.style.left = (i / hours) * 100 + '%';
      scale.append(label);
    }
    chart.append(make('div', 'name'), scale);
    for (const row of timeline.rows) {
      const name = make('div', 'name', row.label);
      if (row.note) name.append(make('small', '', row.note));
      const lane = make('div', 'lane');
      for (const bar of row.bars) {
        // 表示する時間帯をまたぐ予約は端で切り、続きがあることを破線で示す。時刻は元の値のまま表示する
        const start = Math.max(from, bar.startMinute);
        const end = Math.min(from + span, bar.endMinute);
        if (end <= start) continue;
        const tone = TONES.includes(bar.tone) ? bar.tone : 'confirmed';
        const node = make('div', ['bar', tone, bar.isTarget && 'target', start > bar.startMinute && 'earlier', end < bar.endMinute && 'later'].filter(Boolean).join(' '));
        const period = time(bar.startMinute) + '〜' + time(bar.endMinute);
        node.style.left = at(start);
        node.style.width = ((end - start) / span) * 100 + '%';
        // 時刻は必ず全部を表示する。名前は幅に合わせて省略し、2 文字分の幅が無ければ折り返して隠す
        const line = make('p', '');
        line.append(make('b', '', time(bar.startMinute)), make('span', '', bar.label));
        node.append(line, make('i', '', bar.statusText));
        node.title = period + ' ' + bar.label + ' ' + bar.statusText;
        node.setAttribute('role', 'img');
        node.setAttribute('aria-label', row.label + ' ' + node.title);
        lane.append(node);
      }
      const now = timeline.nowMinute;
      if (typeof now === 'number' && now >= from && now <= from + span) {
        const line = make('div', 'now');
        line.style.left = at(now);
        lane.append(line);
      }
      chart.append(name, lane);
    }
    const scroll = make('div', 'scroll');
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', timeline.title);
    scroll.append(chart);
    main.append(scroll);
    const target = chart.querySelector('.target') || chart.querySelector('.now');
    if (target) scroll.scrollLeft = target.offsetLeft - 120;
  };

  addEventListener('message', (event) => {
    if (event.source !== parent) return;
    const message = event.data;
    if (!message || message.jsonrpc !== '2.0') return;
    if (message.id !== undefined && !message.method) {
      const resolve = waiting.get(message.id);
      waiting.delete(message.id);
      if (resolve) resolve(message.result);
      return;
    }
    const params = message.params || {};
    if (message.method === 'ui/notifications/tool-result') draw(params.structuredContent && params.structuredContent.timeline);
    if (message.method === 'ui/notifications/host-context-changed') applyHost(params);
    if (message.method === 'ui/resource-teardown' && message.id !== undefined) post({ id: message.id, result: {} });
  });

  applyHost({});
  request('ui/initialize', {
    protocolVersion: '2026-01-26',
    // 相手の版によって、読む名前が違う
    appInfo: APP,
    clientInfo: APP,
    appCapabilities: { availableDisplayModes: ['inline'] },
  }).then((result) => {
    applyHost(result && result.hostContext);
    post({ method: 'ui/notifications/initialized' });
  });
  new ResizeObserver(() => {
    post({ method: 'ui/notifications/size-changed', params: { height: Math.ceil(root.getBoundingClientRect().height) } });
  }).observe(root);
})();
`;

export const TIMELINE_HTML = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>予約のタイムライン</title>
<style>${STYLE}</style>
</head>
<body><main aria-live="polite"></main><script>${SCRIPT}</script></body>
</html>`;

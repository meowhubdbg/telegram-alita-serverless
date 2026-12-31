// Generic in-memory stand-in for the platform SDK.
import { matches, applySet } from './mock-db.mjs';

const state = (globalThis.__mock ??= {
  calls: [],        // { method, params }
  tables: new Map(), // tableName -> Map(pk -> row)
  kv: new Map(),
  admins: new Set(), // "chatId:userId" -> administrator
  creators: new Set(),
  botAdminIn: new Set(), // chatIds where the bot is admin
  fetchRoutes: [],   // { match, response } overrides, checked first
  msgSeq: 1000,
});

function tableMap(t) {
  if (!state.tables.has(t.tableName)) state.tables.set(t.tableName, new Map());
  return state.tables.get(t.tableName);
}

export const db = {
  insert(t) {
    let values;
    let conflict = null;
    let returning = false;
    const chain = {
      values(v) { values = v; return chain; },
      onConflictDoUpdate(cfg) { conflict = cfg; return chain; },
      onConflictDoNothing() { conflict = 'nothing'; return chain; },
      returning() { returning = true; return chain; },
      async run() {
        const map = tableMap(t);
        const pk = values[t.pkKey];
        const existing = map.get(pk);
        let row;
        if (existing && conflict === 'nothing') {
          row = existing;
        } else if (existing && conflict) {
          row = applySet({ ...existing }, conflict.set);
          map.set(pk, row);
        } else {
          row = { ...values };
          map.set(pk, row);
        }
        return returning ? [{ ...row }] : { rowsAffected: 1, rows: [] };
      },
    };
    return chain;
  },
  select() {
    let t;
    let cond;
    let order;
    let limitN;
    const chain = {
      from(table) { t = table; return chain; },
      where(c) { cond = c; return chain; },
      orderBy(o) { order = o; return chain; },
      limit(n) { limitN = n; return chain; },
      async all() {
        let rows = [...tableMap(t).values()].filter((r) => matches(r, cond));
        if (order) {
          rows.sort((a, b) =>
            order.__order === 'desc'
              ? (b[order.key] ?? 0) - (a[order.key] ?? 0)
              : (a[order.key] ?? 0) - (b[order.key] ?? 0),
          );
        }
        if (limitN) rows = rows.slice(0, limitN);
        return rows.map((r) => ({ ...r }));
      },
      async get() {
        const rows = await chain.all();
        return rows[0] ?? null;
      },
    };
    return chain;
  },
  update(t) {
    let set;
    let cond;
    const chain = {
      set(s) { set = s; return chain; },
      where(c) { cond = c; return chain; },
      async run() {
        let n = 0;
        for (const [pk, row] of tableMap(t)) {
          if (matches(row, cond)) {
            tableMap(t).set(pk, applySet({ ...row }, set));
            n++;
          }
        }
        return { rowsAffected: n, rows: [] };
      },
    };
    return chain;
  },
  delete(t) {
    let cond;
    const chain = {
      where(c) { cond = c; return chain; },
      async run() {
        let n = 0;
        for (const [pk, row] of [...tableMap(t)]) {
          if (matches(row, cond)) {
            tableMap(t).delete(pk);
            n++;
          }
        }
        return { rowsAffected: n, rows: [] };
      },
    };
    return chain;
  },
  async $count(t, cond) {
    return [...tableMap(t).values()].filter((r) => matches(r, cond)).length;
  },
};

export class InputFile {
  constructor(bytes, filename, opts) {
    this.bytes = bytes;
    this.filename = filename;
    this.type = opts?.type;
  }
}

const BOT_ID = 999;

export const api = new Proxy(
  {},
  {
    get(_target, method) {
      return async (params = {}) => {
        state.calls.push({ method, params });
        switch (method) {
          case 'getMe':
            return { id: BOT_ID, username: 'md_test_bot', first_name: 'MD' };
          case 'sendMessage':
          case 'sendPhoto':
          case 'sendAudio':
            return { message_id: ++state.msgSeq };
          case 'sendDice':
            return { message_id: ++state.msgSeq, dice: { value: 4, emoji: params.emoji } };
          case 'getChatMember': {
            const key = `${params.chat_id}:${params.user_id}`;
            if (params.user_id === BOT_ID) {
              return { status: state.botAdminIn.has(params.chat_id) ? 'administrator' : 'member' };
            }
            if (state.creators.has(key)) return { status: 'creator' };
            if (state.admins.has(key)) return { status: 'administrator' };
            return { status: 'member' };
          }
          case 'getChatAdministrators':
            return [
              { status: 'creator', user: { id: 1, first_name: 'בוס', username: 'boss' } },
              { status: 'administrator', user: { id: 2, first_name: 'עוזר' } },
            ];
          case 'getChatMemberCount':
            return 42;
          case 'getChat':
            return state.chatInfo?.[params.chat_id] ??
              { id: params.chat_id, type: 'supergroup', title: 'קבוצה' };
          case 'exportChatInviteLink':
          case 'createChatInviteLink':
            return 'https://t.me/+testlink';
          case 'getFileContent':
            return state.fileBytes ?? new TextEncoder().encode('{}');
          case 'sendDocument':
          case 'sendSticker':
          case 'sendVideo':
          case 'sendAnimation':
          case 'sendVoice':
            return { message_id: ++state.msgSeq };
          default:
            return true;
        }
      };
    },
  },
);

export const kv = {
  async get(key) {
    return state.kv.has(key) ? state.kv.get(key) : null;
  },
  async set(key, value) {
    state.kv.set(key, value);
    return true;
  },
  async delete(key) {
    return state.kv.delete(key);
  },
  async incr(key, by = 1) {
    const next = (state.kv.get(key) ?? 0) + by;
    state.kv.set(key, next);
    return next;
  },
};

export const cache = kv;

export const tasks = {
  async enqueue(name, input, options) {
    (state.tasks ??= []).push({ name, input, options });
    return undefined;
  },
};

function makeResponse({ status = 200, json, text, bytes, url }) {
  const bodyBytes =
    bytes ?? new TextEncoder().encode(text ?? JSON.stringify(json ?? {}));
  return {
    ok: status >= 200 && status < 300,
    status,
    url: url ?? '',
    headers: { get: () => null, has: () => false },
    async json() { return json ?? JSON.parse(new TextDecoder().decode(bodyBytes)); },
    async text() { return text ?? new TextDecoder().decode(bodyBytes); },
    // No arrayBuffer: the real SDK documents json/text/stream only,
    // so tests exercise the stream path in fetchBytes.
    body: (async function* () { yield bodyBytes; })(),
  };
}

const ROUTES = [
  ['api.qrserver.com', { bytes: new Uint8Array([137, 80, 78, 71]) }],
  ['is.gd', { text: 'https://is.gd/abc123\n' }],
  ['tinyurl.com', { text: 'https://tinyurl.com/xyz' }],
  ['api.mymemory.translated.net', { json: { responseData: { translatedText: 'שלום עולם' } } }],
  ['translate.googleapis.com', { json: [[['שלום', 'hello']]] }],
  ['wttr.in', {
    json: {
      current_condition: [{
        temp_C: '24', FeelsLikeC: '25', humidity: '50', windspeedKmph: '10',
        lang_he: [{ value: 'בהיר' }], weatherDesc: [{ value: 'Clear' }],
      }],
      nearest_area: [{ areaName: [{ value: 'Tel Aviv' }] }],
    },
  }],
  ['api.frankfurter.dev', { json: { amount: 100, base: 'USD', date: '2026-12-22', rates: { ILS: 335.08 } } }],
  ['api.thecatapi.com', { json: [{ url: 'https://cdn2.thecatapi.com/images/x.jpg' }] }],
  ['dog.ceo', { json: { message: 'https://images.dog.ceo/x.jpg', status: 'success' } }],
  ['translate.google.com/translate_tts', { bytes: new Uint8Array([255, 251, 1, 2]) }],
  ['api.cas.chat', { json: { ok: false } }],
  ['api.lols.bot', { json: { ok: true, banned: false } }],
  ['api.github.com', { json: {
    full_name: 'Divkix/Alita_Robot', description: 'Group manager',
    stargazers_count: 255, forks_count: 325, open_issues_count: 3,
    language: 'Go', updated_at: '2026-12-13T00:00:00Z',
    html_url: 'https://github.com/Divkix/Alita_Robot',
  } }],
  ['wikipedia.org', { json: {
    title: 'חתול', extract: 'חתול הוא יונק טורף קטן.',
    content_urls: { desktop: { page: 'https://he.wikipedia.org/wiki/חתול' } },
  } }],
  ['api.urbandictionary.com', { json: { list: [{
    word: 'yeet', definition: 'to throw [something] hard',
    thumbs_up: 100, thumbs_down: 5,
  }] } }],
];

export async function fetch(url) {
  const u = String(url);
  for (const route of state.fetchRoutes) {
    if (u.includes(route.match)) return makeResponse({ ...route.response, url: u });
  }
  for (const [match, response] of ROUTES) {
    if (u.includes(match)) return makeResponse({ ...response, url: u });
  }
  return makeResponse({ status: 200, text: '<html>ok</html>', url: u });
}

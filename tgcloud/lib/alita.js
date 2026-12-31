// Alita Robot adaptation for Telegram Serverless.
// Group-management suite (Rose/Alita-style) integrated into the MD bot.
// No npm, no timers, no filesystem — delays are background tasks.
import { api, db, fetch, kv, tasks, InputFile } from 'sdk';
import { eq, and, desc } from 'sdk/db';
import {
  users, groups, members, warnings,
  alitaSettings, alitaNotes, alitaFilters, alitaBlacklist, alitaReactions,
  alitaApprovals, alitaCaptcha, alitaJoined, alitaBanLog, alitaFederations,
  alitaFedChats, alitaFedAdmins, alitaFbans, alitaRecurring,
  alitaSpamSamples, alitaConnections, alitaTeam,
} from '../schema.js';

// Bot owner for the Dev module (Nahmn, set 2026-12-31). Enables
// /adddev /chatlist etc. for this user only (plus team he adds).
export const BOT_OWNER_ID = 8731568544;

const now = () => Math.floor(Date.now() / 1000);
const esc = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

function token(n = 8) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  const buf = new Uint8Array(n);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(buf);
  else for (let i = 0; i < n; i++) buf[i] = Math.floor(Math.random() * 256);
  for (const b of buf) out += chars[b % chars.length];
  return out;
}

function displayName(user) {
  if (!user) return 'משתמש';
  return (
    [user.first_name, user.last_name].filter(Boolean).join(' ') ||
    (user.username ? '@' + user.username : 'משתמש')
  );
}

const mention = (id, name) =>
  `<a href="tg://user?id=${id}">${esc(name ?? 'משתמש')}</a>`;

let botIdCache = null;
async function botId() {
  if (!botIdCache) botIdCache = (await api.getMe()).id;
  return botIdCache;
}

// ctx = { msg, chatId (target group), replyChatId, pm (bool), from }
function makeCtx(message, targetChatId = null) {
  return {
    msg: message,
    from: message.from,
    chatId: targetChatId ?? message.chat.id,
    replyChatId: message.chat.id,
    chatType: targetChatId ? 'supergroup' : message.chat.type,
    title: message.chat.title ?? null,
    pm: message.chat.type === 'private',
  };
}
const isGroupCtx = (ctx) => ctx.chatType === 'group' || ctx.chatType === 'supergroup';

async function sendTo(chatId, text, extra = {}) {
  return api.sendMessage({ chat_id: chatId, text, ...extra });
}

async function replyCtx(ctx, text, extra = {}) {
  const params = { chat_id: ctx.replyChatId, text, ...extra };
  if (ctx.replyChatId === ctx.msg.chat.id && ctx.msg.message_id) {
    params.reply_parameters = { message_id: ctx.msg.message_id };
  }
  const sent = await api.sendMessage(params);
  // Ephemeral mode: bot replies in the group delete themselves later.
  if (isGroupCtx(ctx) && ctx.replyChatId === ctx.chatId && sent?.message_id) {
    try {
      const s = await loadSettings(ctx.chatId);
      if (s?.ephemeral) {
        await enqueueSafe('alitaDelete', {
          chatId: ctx.chatId, messageId: sent.message_id,
        }, 120);
      }
    } catch { /* best effort */ }
  }
  return sent;
}

async function enqueueSafe(name, input, delay) {
  try {
    await tasks.enqueue(name, input, delay ? { delay: Math.min(delay, 86400) } : undefined);
    return true;
  } catch {
    return false;
  }
}

async function tryApi(fn) {
  try { return await fn(); } catch { return null; }
}

// ---------------------------------------------------------------- settings

function defaultSettings() {
  return {
    welcome: { enabled: true, text: null, clean: false, lastMsgId: null },
    goodbye: { enabled: false, text: null, clean: false, lastMsgId: null },
    cleanService: false,
    autoApprove: false,
    rules: null,
    privateRules: false,
    rulesBtn: null,
    locks: {},
    nightmode: { enabled: false, start: 23, end: 7, active: false },
    flood: { limit: 0, mode: 'mute', delete: false, duration: 3600 },
    blacklistAction: 'mute',
    blacklistDuration: 3600,
    warn: { limit: 3, mode: 'kick', time: 0, duration: 3600 },
    captcha: {
      enabled: false, join: false, mode: 'math', time: 120,
      action: 'kick', maxAttempts: 3,
    },
    antiraid: {
      enabled: false, threshold: 5, window: 60, actionTime: 3600,
      auto: false, until: 0,
    },
    reports: { enabled: true, blocked: [], automute: false },
    disabled: {},
    disabledDelete: false,
    log: { chatId: null, categories: {} },
    allowConnect: true,
    timezone: 'Asia/Jerusalem',
    tzOffset: 2,
    spamdb: false,
    aispam: false,
    spamfilter: { enabled: false, threshold: 0.8, action: 'mute' },
    probation: { enabled: false, hours: 24 },
    digest: { enabled: false, lastSent: 0 },
    ephemeral: false,
    anonAdmin: false,
    privNote: false,
    antichannelpin: false,
    cleanLinked: false,
    permapin: null,
    lang: 'he',
  };
}

function deepMerge(base, over) {
  if (!over || typeof over !== 'object') return base;
  for (const [k, v] of Object.entries(over)) {
    if (v && typeof v === 'object' && !Array.isArray(v) &&
        base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      deepMerge(base[k], v);
    } else {
      base[k] = v;
    }
  }
  return base;
}

// Returns settings object, or null when the group never configured Alita
// (watchers early-exit on null — one cheap select per message).
async function loadSettings(chatId) {
  const row = await db.select().from(alitaSettings)
    .where(eq(alitaSettings.id, chatId)).get();
  if (!row) return null;
  let parsed = {};
  try { parsed = JSON.parse(row.json || '{}'); } catch { parsed = {}; }
  return deepMerge(defaultSettings(), parsed);
}

async function getSettings(chatId) {
  return (await loadSettings(chatId)) ?? defaultSettings();
}

async function saveSettings(chatId, settings) {
  const json = JSON.stringify(settings);
  await db.insert(alitaSettings)
    .values({ id: chatId, json, updated: now() })
    .onConflictDoUpdate({
      target: alitaSettings.id, set: { json, updated: now() },
    })
    .run();
  return settings;
}

// Touch = make sure a settings row exists so watchers know to look closer.
async function touchSettings(chatId) {
  const s = await loadSettings(chatId);
  if (!s) await saveSettings(chatId, defaultSettings());
}

// ---------------------------------------------------------------- permissions

const isAdminStatus = (s) => s === 'administrator' || s === 'creator';

async function memberStatus(chatId, userId, { cacheIt = false } = {}) {
  const key = `adm:${chatId}:${userId}`;
  if (cacheIt) {
    const hit = await kv.get(key).catch(() => null);
    if (hit && now() - hit.t < 30) return hit.s;
  }
  let status = 'left';
  try {
    const m = await api.getChatMember({ chat_id: chatId, user_id: userId });
    status = m.status;
  } catch { /* left */ }
  if (cacheIt) await kv.set(key, { s: status, t: now() }, { ttl: 60 }).catch(() => {});
  return status;
}

async function isAdmin(chatId, userId, opts) {
  return isAdminStatus(await memberStatus(chatId, userId, opts));
}

async function isApproved(chatId, userId) {
  const row = await db.select().from(alitaApprovals)
    .where(eq(alitaApprovals.id, `${chatId}:${userId}`)).get();
  return Boolean(row);
}

// Gate for group admin commands. Replies in Hebrew, returns false if blocked.
async function requireAdmin(ctx, { needBotAdmin = true, ownerOnly = false } = {}) {
  if (!isGroupCtx(ctx)) {
    await replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות (או אחרי /connect מהפרטי).');
    return false;
  }
  const status = await memberStatus(ctx.chatId, ctx.from.id);
  if (!isAdminStatus(status)) {
    await replyCtx(ctx, '⛔ רק מנהלי הקבוצה יכולים להשתמש בפקודה הזו.');
    return false;
  }
  if (ownerOnly && status !== 'creator') {
    await replyCtx(ctx, '👑 רק יוצר הקבוצה יכול לעשות את זה.');
    return false;
  }
  if (needBotAdmin) {
    const my = await memberStatus(ctx.chatId, await botId());
    if (!isAdminStatus(my)) {
      await replyCtx(ctx, '⚠️ אני לא מנהל בקבוצה הזו. תן לי הרשאת מנהל ואז אוכל לעזור.');
      return false;
    }
  }
  return true;
}

async function actorName(ctx) {
  const s = await loadSettings(ctx.chatId);
  return s?.anonAdmin ? 'מנהל' : displayName(ctx.from);
}

// ---------------------------------------------------------------- targets & durations

// "10m" "2h" "1d" "1w" "90s" or bare number = minutes.
function parseDuration(tok) {
  if (!tok) return null;
  const m = String(tok).match(/^(\d+)([smhdw])?$/i);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  const mult = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[
    (m[2] ?? 'm').toLowerCase()
  ];
  return n * mult;
}

function fmtDuration(sec) {
  if (!sec) return 'לצמיתות';
  if (sec % 604800 === 0) return `${sec / 604800} שבועות`;
  if (sec % 86400 === 0) return `${sec / 86400} ימים`;
  if (sec % 3600 === 0) return `${sec / 3600} שעות`;
  if (sec % 60 === 0) return `${sec / 60} דקות`;
  return `${sec} שניות`;
}

// Resolve target user from reply / @username (seen members) / numeric id /
// text_mention. Returns { user, rest } where rest = args minus target token.
async function resolveTarget(ctx, args) {
  const msg = ctx.msg;
  const mentionEnt = (msg.entities ?? []).find((e) => e.type === 'text_mention');
  if (mentionEnt?.user) return { user: mentionEnt.user, rest: args.trim() };
  if (msg.reply_to_message?.from) {
    return { user: msg.reply_to_message.from, rest: args.trim() };
  }
  const parts = args.trim().split(/\s+/).filter(Boolean);
  const first = parts[0] ?? '';
  if (/^-?\d+$/.test(first) && first.replace('-', '').length >= 5) {
    return {
      user: { id: parseInt(first, 10), first_name: first },
      rest: parts.slice(1).join(' '),
    };
  }
  if (first.startsWith('@')) {
    const uname = first.slice(1).toLowerCase();
    const rows = await db.select().from(members)
      .where(eq(members.groupId, ctx.chatId)).all();
    const found = rows.find((r) => (r.username ?? '').toLowerCase() === uname);
    if (found) {
      return {
        user: { id: found.userId, first_name: found.name ?? first, username: found.username },
        rest: parts.slice(1).join(' '),
      };
    }
    const all = await db.select().from(users).all();
    const u = all.find((r) => (r.username ?? '').toLowerCase() === uname);
    if (u) return { user: { id: u.id, first_name: u.name ?? first, username: u.username }, rest: parts.slice(1).join(' ') };
  }
  return { user: null, rest: args.trim() };
}

// Split "10m סיבה" / "סיבה" into { durationSec, reason }.
function parseDurationReason(rest) {
  const parts = String(rest ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length && /^\d+[smhdw]$/i.test(parts[0])) {
    return { durationSec: parseDuration(parts[0]), reason: parts.slice(1).join(' ') };
  }
  if (parts.length && /^\d+$/.test(parts[0]) && parts.length > 1) {
    return { durationSec: parseDuration(parts[0]), reason: parts.slice(1).join(' ') };
  }
  if (parts.length === 1 && /^\d+$/.test(parts[0])) {
    return { durationSec: parseDuration(parts[0]), reason: '' };
  }
  return { durationSec: null, reason: String(rest ?? '').trim() };
}

async function needTarget(ctx, args) {
  const { user, rest } = await resolveTarget(ctx, args);
  if (!user) {
    await replyCtx(ctx, '↩️ הגב להודעה של המשתמש, או ציין @שם־משתמש / מזהה, ואז שלח את הפקודה.');
    return null;
  }
  if (user.is_bot) {
    await replyCtx(ctx, '🤖 אי אפשר לעשות את זה לבוט.');
    return null;
  }
  return { user, rest };
}

// ---------------------------------------------------------------- punishments

const FULL_PERMS = {
  can_send_messages: true, can_send_audios: true, can_send_documents: true,
  can_send_photos: true, can_send_videos: true, can_send_video_notes: true,
  can_send_voice_notes: true, can_send_polls: true,
  can_send_other_messages: true, can_add_web_page_previews: true,
  can_change_info: false, can_invite_users: true,
  can_pin_messages: false, can_manage_topics: false,
};
const NO_PERMS = Object.fromEntries(Object.keys(FULL_PERMS).map((k) => [k, false]));
const RESTRICT_PERMS = {
  ...FULL_PERMS,
  can_send_audios: false, can_send_documents: false, can_send_photos: false,
  can_send_videos: false, can_send_video_notes: false,
  can_send_voice_notes: false, can_send_polls: false,
  can_send_other_messages: false, can_add_web_page_previews: false,
};

async function logBan(chatId, userId, action, reason, byId, until = 0) {
  await tryApi(() => db.insert(alitaBanLog).values({
    id: token(12), chatId, userId, action,
    reason: reason ?? '', byId: byId ?? 0, until, created: now(),
  }).run());
}

const LOG_CATEGORIES = [
  'ban', 'kick', 'mute', 'warn', 'flood', 'blacklist', 'captcha',
  'report', 'fed', 'join', 'leave', 'admin', 'lock', 'spam',
];

async function logEvent(chatId, category, text) {
  try {
    const s = await loadSettings(chatId);
    if (!s?.log?.chatId) return;
    if (s.log.categories?.[category] === false) return;
    await sendTo(s.log.chatId, `📋 #${category}\n${text}`);
  } catch { /* best effort */ }
}

// Apply mute/kick/ban/tban/tmute/warn/none to a user. Returns true on success.
async function applyAction(chatId, user, action, { durationSec = null, reason = '', byId = 0 } = {}) {
  const until = durationSec ? now() + durationSec : 0;
  try {
    if (action === 'none') return true;
    if (action === 'mute' || action === 'tmute') {
      const params = { chat_id: chatId, user_id: user.id, permissions: NO_PERMS };
      if (until) params.until_date = until;
      await api.restrictChatMember(params);
    } else if (action === 'kick') {
      await api.banChatMember({ chat_id: chatId, user_id: user.id });
      await api.unbanChatMember({ chat_id: chatId, user_id: user.id, only_if_banned: true });
    } else if (action === 'ban' || action === 'tban') {
      const params = { chat_id: chatId, user_id: user.id };
      if (until) params.until_date = until;
      await api.banChatMember(params);
    } else if (action === 'warn') {
      return warnUser(chatId, user, reason, byId);
    } else {
      return false;
    }
  } catch {
    return false;
  }
  await logBan(chatId, user.id, action, reason, byId, until);
  return true;
}

const ACTION_HE = {
  mute: 'הושתק 🔇', tmute: 'הושתק זמנית 🔇', kick: 'הורחק 👢',
  ban: 'נחסם 🚫', tban: 'נחסם זמנית 🚫', warn: 'קיבל אזהרה ⚠️', none: 'ללא פעולה',
};

async function warnUser(chatId, user, reason = '', byId = 0) {
  const s = await getSettings(chatId);
  const limit = s.warn.limit || 3;
  const id = `${chatId}:${user.id}`;
  const existing = await db.select().from(warnings).where(eq(warnings.id, id)).get();
  const count = (existing?.count ?? 0) + 1;
  await db.insert(warnings)
    .values({ id, groupId: chatId, userId: user.id, count })
    .onConflictDoUpdate({ target: warnings.id, set: { count } })
    .run();
  await logBan(chatId, user.id, 'warn', reason, byId);
  await logEvent(chatId, 'warn',
    `⚠️ ${displayName(user)} (${user.id}) קיבל אזהרה ${count}/${limit}` +
    (reason ? `\nסיבה: ${reason}` : ''));
  if (count >= limit) {
    await db.delete(warnings).where(eq(warnings.id, id)).run();
    const mode = s.warn.mode || 'kick';
    await applyAction(chatId, user, mode, {
      durationSec: (mode === 'tban' || mode === 'tmute') ? s.warn.duration : null,
      reason: 'הגיע למגבלת אזהרות', byId,
    });
    return { count, limit, punished: mode };
  }
  return { count, limit, punished: null };
}

// Buttons syntax: [טקסט](buttonurl://https://...) possibly several per line.
function parseButtons(text) {
  const rows = [];
  const clean = String(text ?? '').replace(
    /\[([^\]]+)\]\(buttonurl:\/\/([^)\s]+)\)/g,
    (_m, label, url) => {
      rows.push([{ text: label, url }]);
      return '';
    },
  ).replace(/\n{3,}/g, '\n\n').trim();
  return { text: clean, keyboard: rows.length ? { inline_keyboard: rows } : undefined };
}

function fillVars(text, user, chat) {
  return String(text ?? '')
    .replace(/\{first\}/g, esc(user?.first_name ?? ''))
    .replace(/\{last\}/g, esc(user?.last_name ?? ''))
    .replace(/\{fullname\}/g, esc(displayName(user)))
    .replace(/\{username\}/g, user?.username ? '@' + esc(user.username) : esc(displayName(user)))
    .replace(/\{mention\}/g, user ? mention(user.id, displayName(user)) : '')
    .replace(/\{id\}/g, String(user?.id ?? ''))
    .replace(/\{chatname\}/g, esc(chat?.title ?? 'הקבוצה'))
    .replace(/\{count\}/g, String(chat?.memberCount ?? ''));
}

async function sendRich(chatId, rawText, user, chat, extra = {}) {
  const filled = fillVars(rawText, user, chat);
  const { text, keyboard } = parseButtons(filled);
  const params = { chat_id: chatId, text: text || '👋', parse_mode: 'HTML', ...extra };
  if (keyboard && !params.reply_markup) params.reply_markup = keyboard;
  try {
    return await api.sendMessage(params);
  } catch {
    // HTML may be malformed by user text — retry plain.
    return sendTo(chatId, String(rawText ?? ''), extra).catch(() => null);
  }
}

const onOff = (v) => (v ? 'פעיל ✅' : 'כבוי ❌');
function parseOnOff(arg) {
  const a = String(arg ?? '').trim().toLowerCase();
  if (['on', 'yes', 'true', '1', 'הפעל', 'דלוק'].includes(a)) return true;
  if (['off', 'no', 'false', '0', 'כבה', 'כבוי'].includes(a)) return false;
  return null;
}

// ---------------------------------------------------------------- help data

export const ALITA_MODULES = {
  admin: ['👮 מנהלים', [
    ['adminlist', 'רשימת מנהלים'], ['promote', 'קידום למנהל'], ['demote', 'הורדה ממנהל'],
    ['title', 'תואר למנהל'], ['invitelink', 'קישור הזמנה'], ['anonadmin', 'מנהלים אנונימיים'],
    ['admincache', 'רענון מטמון מנהלים'], ['clearadmincache', 'ניקוי מטמון מנהלים'],
    ['setgtitle', 'שם הקבוצה'], ['setgpic', 'תמונת הקבוצה'], ['setgdesc', 'תיאור הקבוצה'],
    ['timezone', 'אזור זמן'], ['ephemeral', 'הודעות בוט נמחקות'],
  ]],
  bans: ['🚫 חסימות והרחקות', [
    ['ban', 'חסימה'], ['sban', 'חסימה שקטה'], ['dban', 'חסימה + מחיקת הודעה'],
    ['tban', 'חסימה זמנית'], ['unban', 'ביטול חסימה'], ['kick', 'הרחקה'],
    ['skick', 'הרחקה שקטה'], ['dkick', 'הרחקה + מחיקה'], ['kickme', 'הרחק אותי'],
    ['banme', 'חסום אותי'], ['restrict', 'הגבלת מדיה'], ['unrestrict', 'ביטול הגבלה'],
    ['unbanall', 'ביטול כל החסימות'], ['baninfo', 'מידע על חסימה'], ['banlist', 'רשימת חסומים'],
  ]],
  mutes: ['🔇 השתקות', [
    ['mute', 'השתקה'], ['smute', 'השתקה שקטה'], ['dmute', 'השתקה + מחיקה'],
    ['tmute', 'השתקה זמנית'], ['unmute', 'ביטול השתקה'],
  ]],
  warns: ['⚠️ אזהרות', [
    ['warn', 'אזהרה'], ['swarn', 'אזהרה שקטה'], ['dwarn', 'אזהרה + מחיקה'],
    ['warns', 'אזהרות משתמש'], ['rmwarn', 'הסרת אזהרה'], ['resetwarns', 'איפוס אזהרות'],
    ['resetallwarns', 'איפוס כל האזהרות'], ['warnings', 'הגדרות/אזהרות'],
    ['setwarnlimit', 'מגבלת אזהרות'], ['setwarntime', 'תוקף אזהרה'], ['setwarnmode', 'עונש במגבלה'],
  ]],
  locks: ['🔒 נעילות', [
    ['lock', 'נעילת סוג תוכן'], ['unlock', 'פתיחת נעילה'], ['locks', 'נעילות פעילות'],
    ['locktypes', 'סוגי נעילות'], ['nightmode', 'מצב לילה'],
  ]],
  blacklist: ['⛔ רשימה שחורה', [
    ['blacklists', 'מילים חסומות'], ['addblacklist', 'הוספת מילה'],
    ['rmblacklist', 'הסרת מילה'], ['blaction', 'פעולה על מילה חסומה'],
    ['remallbl', 'מחיקת כל הרשימה'],
  ]],
  antiflood: ['🌊 אנטי־הצפה', [
    ['flood', 'מצב הצפה'], ['setflood', 'מגבלת הודעות'],
    ['setfloodmode', 'פעולה על הצפה'], ['delflood', 'מחיקת הודעות הצפה'],
  ]],
  captcha: ['🧩 קאפצ׳ה', [
    ['captcha', 'קאפצ׳ה למצטרפים'], ['captchajoin', 'קאפצ׳ה בבקשת הצטרפות'],
    ['captchamode', 'מצב math/text'], ['captchatime', 'זמן לפתרון'],
    ['captchaaction', 'פעולה אם לא פתר'], ['captchamaxattempts', 'ניסיונות מרביים'],
    ['captchapending', 'ממתינים לקאפצ׳ה'], ['captchaclear', 'ניקוי ממתינים'],
  ]],
  greetings: ['👋 ברכות', [
    ['welcome', 'ברכת הצטרפות'], ['setwelcome', 'טקסט ברכה'], ['resetwelcome', 'איפוס ברכה'],
    ['goodbye', 'הודעת עזיבה'], ['setgoodbye', 'טקסט עזיבה'], ['resetgoodbye', 'איפוס עזיבה'],
    ['cleanwelcome', 'מחיקת ברכה קודמת'], ['cleangoodbye', 'מחיקת עזיבה קודמת'],
    ['cleanservice', 'מחיקת הודעות מערכת'], ['autoapprove', 'אישור הצטרפות אוטומטי'],
  ]],
  notes: ['📝 הערות', [
    ['save', 'שמירת הערה'], ['get', 'שליפת הערה'], ['notes', 'רשימת הערות'],
    ['clear', 'מחיקת הערה'], ['clearall', 'מחיקת כל ההערות'], ['privnote', 'הערות בפרטי'],
  ]],
  filters: ['🎯 מסננים', [
    ['filter', 'מסנן מילה → תשובה'], ['filters', 'רשימת מסננים'],
    ['stop', 'מחיקת מסנן'], ['stopall', 'מחיקת כל המסננים'],
  ]],
  rules: ['📜 חוקים', [
    ['rules', 'חוקי הקבוצה'], ['setrules', 'קביעת חוקים'], ['resetrules', 'מחיקת חוקים'],
    ['privaterules', 'חוקים בפרטי'], ['rulesbtn', 'כפתור חוקים'], ['resetrulesbutton', 'איפוס כפתור'],
  ]],
  approvals: ['✅ אישורים', [
    ['approve', 'אישור משתמש (פטור ממסננים)'], ['unapprove', 'ביטול אישור'],
    ['approval', 'האם מאושר'], ['approved', 'רשימת מאושרים'], ['unapproveall', 'ביטול כל האישורים'],
  ]],
  federations: ['🌐 פדרציות', [
    ['newfed', 'פדרציה חדשה'], ['renamefed', 'שינוי שם'], ['delfed', 'מחיקת פדרציה'],
    ['fedinfo', 'מידע פדרציה'], ['fedadmins', 'מנהלי פדרציה'], ['fedpromote', 'קידום בפדרציה'],
    ['feddemote', 'הורדה בפדרציה'], ['feddemoteme', 'הורד אותי'], ['joinfed', 'צירוף קבוצה'],
    ['leavefed', 'עזיבת פדרציה'], ['chatfed', 'פדרציית הקבוצה'], ['myfeds', 'הפדרציות שלי'],
    ['fban', 'חסימת פדרציה'], ['unfban', 'ביטול fban'], ['fedstat', 'סטטוס fban'],
    ['fedreason', 'הצגת סיבה'], ['fednotif', 'התראות פדרציה'], ['quietfed', 'פדרציה שקטה'],
    ['subfed', 'מנוי לפדרציה'], ['unsubfed', 'ביטול מנוי'], ['fedsubs', 'מנויים'],
    ['fbanlist', 'ייצוא fbans'], ['importfbans', 'ייבוא fbans'], ['setfedlog', 'לוג פדרציה'],
    ['unsetfedlog', 'ביטול לוג פדרציה'],
  ]],
  connections: ['🔗 חיבורים', [
    ['connect', 'חיבור קבוצה מהפרטי'], ['disconnect', 'ניתוק'], ['reconnect', 'חיבור מחדש'],
    ['connection', 'החיבור הנוכחי'], ['settings', 'הגדרות קבוצה'], ['allowconnect', 'אפשר חיבורים'],
  ]],
  backup: ['💾 גיבוי', [
    ['export', 'ייצוא הגדרות לקובץ'], ['import', 'ייבוא מקובץ'], ['reset', 'איפוס הגדרות'],
  ]],
  disabling: ['🚷 השבתת פקודות', [
    ['disable', 'השבתת פקודה'], ['enable', 'הפעלת פקודה'],
    ['disableable', 'פקודות ניתנות להשבתה'], ['disabled', 'מושבתות'], ['disabledel', 'מחיקת פקודה מושבתת'],
  ]],
  logchannels: ['📋 ערוץ לוג', [
    ['setlog', 'קביעת ערוץ לוג'], ['unsetlog', 'ביטול לוג'], ['logchannel', 'ערוץ הלוג'],
    ['logcategories', 'קטגוריות לוג'], ['log', 'הפעלת קטגוריה'], ['nolog', 'כיבוי קטגוריה'],
  ]],
  pins: ['📌 נעיצות', [
    ['pin', 'נעיצה'], ['unpin', 'ביטול נעיצה'], ['unpinall', 'ביטול כל הנעיצות'],
    ['pinned', 'ההודעה הנעוצה'], ['permapin', 'נעיצה קבועה'],
    ['antichannelpin', 'נגד נעיצת ערוץ'], ['cleanlinked', 'מחיקת הודעות ערוץ מקושר'],
  ]],
  purges: ['🧹 ניקוי', [
    ['del', 'מחיקת הודעה'], ['purge', 'מחיקת כמה הודעות'],
    ['purgefrom', 'סימון התחלה'], ['purgeto', 'מחיקה עד כאן'],
  ]],
  reports: ['🚨 דיווחים', [
    ['report', 'דיווח למנהלים'], ['reports', 'הגדרות דיווחים'],
  ]],
  reactions: ['❤️ תגובות', [
    ['addreaction', 'תגובה למילה'], ['removereaction', 'הסרת תגובה'],
    ['reactions', 'רשימת תגובות'], ['resetreactions', 'איפוס תגובות'],
  ]],
  spam: ['🛡️ אנטי־ספאם', [
    ['aispam', 'מסנן ספאם חכם מקומי'], ['spamdb', 'בדיקת CAS/lols'],
    ['spamfilter', 'מסנן דמיון לספאם'], ['spam', 'סימון הודעה כספאם'],
    ['spamsamples', 'דוגמאות ספאם'], ['forgetspam', 'שכחת דוגמאות'],
    ['antiraid', 'אנטי־רייד'], ['raidtime', 'זמן רייד'], ['raidactiontime', 'משך פעולת רייד'],
    ['autoantiraid', 'אנטי־רייד אוטומטי'], ['probation', 'תקופת ניסיון למצטרפים'],
  ]],
  misc: ['🧰 שונות', [
    ['info', 'מידע על משתמש'], ['id', 'מזהים'], ['ping', 'פינג'], ['stat', 'סטטיסטיקת קבוצה'],
    ['tell', 'שליחת הודעה למשתמש'], ['removebotkeyboard', 'הסרת מקלדת'],
    ['stickerid', 'מזהה סטיקר'], ['zombies', 'ניקוי חשבונות מחוקים'],
    ['github', 'מידע על ריפו'], ['wiki', 'ויקיפדיה'], ['ud', 'מילון סלנג'],
    ['runs', 'משפט ריצה'], ['markdownhelp', 'עזרת עיצוב'], ['recurring', 'הודעות מתוזמנות'],
    ['digest', 'סיכום שבועי'], ['lang', 'שפה'],
  ]],
  dev: ['👨‍💻 מפתחים', [
    ['adddev', 'הוספת מפתח'], ['addsudo', 'הוספת סודו'], ['remdev', 'הסרת מפתח'],
    ['remsudo', 'הסרת סודו'], ['teamusers', 'צוות הבוט'], ['chatinfo', 'מידע צ׳אט'],
    ['chatlist', 'רשימת קבוצות'], ['leavechat', 'יציאה מקבוצה'],
  ]],
};

export const ALITA_COMMAND_NAMES = new Set(
  Object.values(ALITA_MODULES).flatMap(([, cmds]) => cmds.map(([n]) => n)),
);
// Aliases (Alita-compatible + Hebrew where sensible).
const ALIASES = {
  admins: 'adminlist', blocklists: 'blacklists', addblocklist: 'addblacklist',
  rmblocklist: 'rmblacklist', blaction: 'blaction', remallbl: 'remallbl',
  resetwarn: 'resetwarns', delete: 'del', start: 'start', help: 'help',
  commands: 'commands', extend: 'extend', about: 'about', donate: 'donate',
  setfloodmode: 'setfloodmode',
};
for (const n of ALITA_COMMAND_NAMES) ALIASES[n] = n;
Object.assign(ALIASES, {
  help: 'help', commands: 'commands', extend: 'extend', donate: 'donate',
  admins: 'adminlist', blocklists: 'blacklists', addblocklist: 'addblacklist',
  rmblocklist: 'rmblacklist', resetwarn: 'resetwarns',
});

// Commands a group admin may disable for regular members.
export const DISABLEABLE = [
  'joke', 'quote', 'fact', 'truth', 'dare', 'ball8', 'rate', 'ship', 'luck',
  'cat', 'dog', 'dice', 'dart', 'basket', 'football', 'slot', 'bowling',
  'quiz', 'rps', 'guess', 'coin', 'random', 'choose', 'calc', 'qr', 'short',
  'tr', 'weather', 'currency', 'pass', 'uuid', 'b64', 'unb64', 'reverse',
  'upper', 'lower', 'check', 'tts', 'top', 'tagall', 'github', 'wiki', 'ud',
  'runs', 'info', 'stat', 'get', 'notes', 'filters', 'rules',
];

// ---------------------------------------------------------------- admin cmds

async function cmdAdminList(ctx) {
  if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
  try {
    const admins = await api.getChatAdministrators({ chat_id: ctx.chatId });
    const lines = admins.map(
      (a) => `${a.status === 'creator' ? '👑' : '🛡️'} ${displayName(a.user)}` +
        (a.user.username ? ` (@${a.user.username})` : '') +
        (a.custom_title ? ` — ${a.custom_title}` : ''),
    );
    await replyCtx(ctx, '🛡️ מנהלי הקבוצה:\n' + lines.join('\n'));
  } catch {
    await replyCtx(ctx, '❌ לא הצלחתי להביא את רשימת המנהלים.');
  }
}

const ADMIN_RIGHTS = {
  can_change_info: true, can_delete_messages: true, can_invite_users: true,
  can_restrict_members: true, can_pin_messages: true, can_manage_topics: true,
  can_manage_video_chats: true, can_promote_members: false, is_anonymous: false,
};

async function cmdPromote(ctx, args, demote = false) {
  if (!(await requireAdmin(ctx))) return;
  const t = await needTarget(ctx, args);
  if (!t) return;
  try {
    await api.promoteChatMember({
      chat_id: ctx.chatId, user_id: t.user.id,
      ...(demote
        ? Object.fromEntries(Object.keys(ADMIN_RIGHTS).map((k) => [k, false]))
        : ADMIN_RIGHTS),
    });
    await replyCtx(ctx, demote
      ? `⬇️ ${displayName(t.user)} כבר לא מנהל.`
      : `⬆️ ${displayName(t.user)} קודם למנהל 🛡️`);
    await logEvent(ctx.chatId, 'admin',
      `${demote ? '⬇️ הורד ממנהל' : '⬆️ קודם למנהל'}: ${displayName(t.user)} (${t.user.id})`);
  } catch (e) {
    await replyCtx(ctx, '❌ נכשל: ' + (e.description ?? e.message));
  }
}

async function cmdTitle(ctx, args) {
  if (!(await requireAdmin(ctx))) return;
  const t = await needTarget(ctx, args);
  if (!t) return;
  const title = t.rest.trim();
  if (!title) return replyCtx(ctx, 'שימוש: /title <תואר> (בתגובה למנהל)');
  try {
    await api.setChatAdministratorCustomTitle({
      chat_id: ctx.chatId, user_id: t.user.id, custom_title: title.slice(0, 16),
    });
    await replyCtx(ctx, `🏷️ התואר של ${displayName(t.user)}: ${title.slice(0, 16)}`);
  } catch (e) {
    await replyCtx(ctx, '❌ נכשל (המשתמש חייב להיות מנהל): ' + (e.description ?? e.message));
  }
}

async function cmdInviteLink(ctx) {
  if (!(await requireAdmin(ctx))) return;
  try {
    const link = await api.exportChatInviteLink({ chat_id: ctx.chatId });
    await replyCtx(ctx, '🔗 קישור הזמנה:\n' + link);
  } catch (e) {
    await replyCtx(ctx, '❌ לא הצלחתי ליצור קישור: ' + (e.description ?? e.message));
  }
}

async function settingsToggle(ctx, args, get, set, label) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const s = await getSettings(ctx.chatId);
  const v = parseOnOff(args);
  if (v === null) {
    return replyCtx(ctx, `${label}: ${onOff(get(s))}\nשימוש: on/off`);
  }
  set(s, v);
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx, `${label}: ${onOff(v)}`);
}

async function cmdGroupEdit(ctx, args, kind) {
  if (!(await requireAdmin(ctx))) return;
  try {
    if (kind === 'title') {
      if (!args.trim()) return replyCtx(ctx, 'שימוש: /setgtitle <שם חדש>');
      await api.setChatTitle({ chat_id: ctx.chatId, title: args.trim().slice(0, 128) });
      await replyCtx(ctx, '✏️ שם הקבוצה שונה ל: ' + args.trim());
    } else if (kind === 'desc') {
      await api.setChatDescription({ chat_id: ctx.chatId, description: args.trim().slice(0, 255) });
      await replyCtx(ctx, '✏️ תיאור הקבוצה עודכן.');
    } else if (kind === 'pic') {
      const photo = ctx.msg.reply_to_message?.photo?.at(-1);
      if (!photo) return replyCtx(ctx, '↩️ הגב לתמונה עם /setgpic');
      const bytes = await api.getFileContent(photo.file_id);
      await api.setChatPhoto({
        chat_id: ctx.chatId,
        photo: new InputFile(bytes, 'group.jpg', { type: 'image/jpeg' }),
      });
      await replyCtx(ctx, '🖼️ תמונת הקבוצה עודכנה.');
    }
  } catch (e) {
    await replyCtx(ctx, '❌ נכשל: ' + (e.description ?? e.message));
  }
}

const TZ_OFFSETS = {
  'Asia/Jerusalem': 2, 'Europe/London': 0, 'Europe/Berlin': 1,
  'America/New_York': -5, 'America/Los_Angeles': -8, 'Asia/Dubai': 4,
  'Europe/Moscow': 3, 'Asia/Kolkata': 5.5, UTC: 0,
};

async function cmdTimezone(ctx, args) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const s = await getSettings(ctx.chatId);
  const arg = args.trim();
  if (!arg) {
    return replyCtx(ctx,
      `🕐 אזור הזמן של הקבוצה: ${s.timezone} (UTC${s.tzOffset >= 0 ? '+' : ''}${s.tzOffset})\n` +
      'שימוש: /timezone Asia/Jerusalem או /timezone +2');
  }
  const num = arg.match(/^([+-]?\d+(?:\.\d+)?)$/);
  if (num) {
    s.tzOffset = parseFloat(num[1]);
    s.timezone = 'UTC' + (s.tzOffset >= 0 ? '+' : '') + s.tzOffset;
  } else if (arg in TZ_OFFSETS) {
    s.timezone = arg;
    s.tzOffset = TZ_OFFSETS[arg];
  } else {
    return replyCtx(ctx, '❌ אזור זמן לא מוכר. נסה Asia/Jerusalem או +2');
  }
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx, `🕐 אזור הזמן נקבע: ${s.timezone}`);
}

function localHour(s, date = new Date()) {
  return (date.getUTCHours() + s.tzOffset + 24) % 24;
}

// ---------------------------------------------------------------- bans/mutes

async function punishCommand(ctx, args, kind) {
  // kind: ban|sban|dban|tban|kick|skick|dkick|mute|smute|dmute|tmute|restrict
  if (!(await requireAdmin(ctx))) return;
  const t = await needTarget(ctx, args);
  if (!t) return;
  if (await isAdmin(ctx.chatId, t.user.id)) {
    return replyCtx(ctx, '🛡️ אי אפשר לעשות את זה למנהל.');
  }
  const silent = kind.startsWith('s');
  const del = kind.startsWith('d');
  const base = kind.replace(/^[sd]/, '');
  const { durationSec, reason } = parseDurationReason(t.rest);
  if ((base === 'tban' || base === 'tmute') && !durationSec) {
    return replyCtx(ctx, `שימוש: /${kind} 2h סיבה (10m/2h/1d/1w)`);
  }
  const action = base === 'restrict' ? 'restrict' : base;
  let ok;
  if (action === 'restrict') {
    const params = { chat_id: ctx.chatId, user_id: t.user.id, permissions: RESTRICT_PERMS };
    if (durationSec) params.until_date = now() + durationSec;
    ok = Boolean(await tryApi(() => api.restrictChatMember(params)));
    if (ok) await logBan(ctx.chatId, t.user.id, 'restrict', reason, ctx.from.id, params.until_date ?? 0);
  } else {
    ok = await applyAction(ctx.chatId, t.user, action, {
      durationSec: (action === 'ban' || action === 'mute' || action.startsWith('t'))
        ? durationSec : null,
      reason, byId: ctx.from.id,
    });
  }
  if (!ok) return replyCtx(ctx, '❌ הפעולה נכשלה. בדוק שיש לי הרשאות מנהל מלאות.');
  if (del && ctx.msg.reply_to_message) {
    await tryApi(() => api.deleteMessage({
      chat_id: ctx.chatId, message_id: ctx.msg.reply_to_message.message_id,
    }));
  }
  const cat = action.includes('ban') ? 'ban' : action.includes('mute') ? 'mute' : 'kick';
  await logEvent(ctx.chatId, cat,
    `${ACTION_HE[action] ?? action}: ${displayName(t.user)} (${t.user.id})` +
    (durationSec ? ` ל־${fmtDuration(durationSec)}` : '') +
    (reason ? `\nסיבה: ${reason}` : '') + `\nעל ידי: ${await actorName(ctx)}`);
  if (silent) {
    await tryApi(() => api.deleteMessage({
      chat_id: ctx.chatId, message_id: ctx.msg.message_id,
    }));
    return;
  }
  const verb = {
    ban: 'נחסם 🚫', tban: 'נחסם 🚫', kick: 'הורחק 👢',
    mute: 'הושתק 🔇', tmute: 'הושתק 🔇', restrict: 'הוגבל (בלי מדיה) 🚧',
  }[action];
  await replyCtx(ctx,
    `${verb.split(' ')[1] ?? ''} ${displayName(t.user)} ${verb.split(' ')[0]}` +
    (durationSec ? ` ל־${fmtDuration(durationSec)}` : '') +
    (reason ? `\nסיבה: ${reason}` : ''));
}

async function cmdUnban(ctx, args) {
  if (!(await requireAdmin(ctx))) return;
  const t = await needTarget(ctx, args);
  if (!t) return;
  try {
    await api.unbanChatMember({
      chat_id: ctx.chatId, user_id: t.user.id, only_if_banned: true,
    });
    await logBan(ctx.chatId, t.user.id, 'unban', '', ctx.from.id);
    await replyCtx(ctx, `✅ החסימה של ${displayName(t.user)} הוסרה.`);
  } catch (e) {
    await replyCtx(ctx, '❌ הסרת החסימה נכשלה: ' + (e.description ?? e.message));
  }
}

async function cmdUnmute(ctx, args, unrestrict = false) {
  if (!(await requireAdmin(ctx))) return;
  const t = await needTarget(ctx, args);
  if (!t) return;
  try {
    await api.restrictChatMember({
      chat_id: ctx.chatId, user_id: t.user.id, permissions: FULL_PERMS,
    });
    await replyCtx(ctx, unrestrict
      ? `✅ ההגבלה של ${displayName(t.user)} הוסרה.`
      : `🔊 ${displayName(t.user)} יכול לכתוב שוב.`);
  } catch (e) {
    await replyCtx(ctx, '❌ נכשל: ' + (e.description ?? e.message));
  }
}

async function cmdSelfPunish(ctx, kind) {
  if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
  if (await isAdmin(ctx.chatId, ctx.from.id)) {
    return replyCtx(ctx, '🛡️ אתה מנהל, לא מרחיק את עצמך ככה 😄');
  }
  const ok = await applyAction(ctx.chatId, ctx.from, kind, { byId: ctx.from.id });
  await replyCtx(ctx, ok
    ? (kind === 'kick' ? '👢 ביקשת, קיבלת. להתראות!' : '🚫 חסמת את עצמך. ביי!')
    : '❌ לא הצלחתי. אולי אין לי הרשאות.');
}

async function cmdBanInfo(ctx, args) {
  if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
  const t = await needTarget(ctx, args);
  if (!t) return;
  const rows = (await db.select().from(alitaBanLog)
    .where(and(eq(alitaBanLog.chatId, ctx.chatId), eq(alitaBanLog.userId, t.user.id)))
    .orderBy(desc(alitaBanLog.created)).all()).slice(0, 5);
  if (!rows.length) return replyCtx(ctx, `ℹ️ אין רישומי ענישה ל${displayName(t.user)} בקבוצה הזו.`);
  const lines = rows.map((r) =>
    `• ${r.action} — ${new Date(r.created * 1000).toISOString().slice(0, 10)}` +
    (r.reason ? ` (${r.reason})` : '') +
    (r.until ? ` עד ${new Date(r.until * 1000).toISOString().slice(0, 16).replace('T', ' ')}` : ''));
  await replyCtx(ctx, `ℹ️ היסטוריית ${displayName(t.user)}:\n` + lines.join('\n'));
}

async function cmdBanList(ctx) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const rows = await db.select().from(alitaBanLog)
    .where(eq(alitaBanLog.chatId, ctx.chatId)).orderBy(desc(alitaBanLog.created)).all();
  const banned = new Map();
  for (const r of rows) {
    if (banned.has(r.userId)) continue;
    if (r.action === 'ban' || r.action === 'tban') banned.set(r.userId, r);
    else if (r.action === 'unban') banned.set(r.userId, null);
  }
  const list = [...banned.values()].filter(Boolean);
  if (!list.length) return replyCtx(ctx, '🚫 אין חסומים רשומים בקבוצה הזו.');
  await replyCtx(ctx, '🚫 חסומים:\n' + list.map((r) =>
    `• ${r.userId}${r.reason ? ' — ' + r.reason : ''}`).join('\n'));
}

async function cmdUnbanAll(ctx) {
  if (!(await requireAdmin(ctx))) return;
  const rows = await db.select().from(alitaBanLog)
    .where(eq(alitaBanLog.chatId, ctx.chatId)).all();
  const ids = [...new Set(rows
    .filter((r) => r.action === 'ban' || r.action === 'tban')
    .map((r) => r.userId))];
  let done = 0;
  for (const id of ids) {
    const ok = await tryApi(() => api.unbanChatMember({
      chat_id: ctx.chatId, user_id: id, only_if_banned: true,
    }));
    if (ok !== null) { done++; await logBan(ctx.chatId, id, 'unban', 'unbanall', ctx.from.id); }
  }
  await replyCtx(ctx, `✅ הוסרו חסימות של ${done} משתמשים.`);
}

// ---------------------------------------------------------------- warns cmds

async function cmdWarn(ctx, args, kind = 'warn') {
  if (!(await requireAdmin(ctx))) return;
  const t = await needTarget(ctx, args);
  if (!t) return;
  if (await isAdmin(ctx.chatId, t.user.id)) {
    return replyCtx(ctx, '🛡️ אי אפשר להזהיר מנהל.');
  }
  const reason = t.rest.trim();
  const res = await warnUser(ctx.chatId, t.user, reason, ctx.from.id);
  if (kind === 'dwarn' && ctx.msg.reply_to_message) {
    await tryApi(() => api.deleteMessage({
      chat_id: ctx.chatId, message_id: ctx.msg.reply_to_message.message_id,
    }));
  }
  if (kind === 'swarn') {
    await tryApi(() => api.deleteMessage({
      chat_id: ctx.chatId, message_id: ctx.msg.message_id,
    }));
    return;
  }
  if (res.punished) {
    await replyCtx(ctx,
      `⚠️ ${displayName(t.user)} הגיע ל־${res.limit} אזהרות ו${ACTION_HE[res.punished] ?? 'נענש'}.`);
  } else {
    await replyCtx(ctx,
      `⚠️ ${displayName(t.user)} קיבל אזהרה (${res.count}/${res.limit}).` +
      (reason ? `\nסיבה: ${reason}` : ''));
  }
}

async function cmdWarns(ctx, args) {
  if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
  const { user } = await resolveTarget(ctx, args);
  const target = user ?? ctx.from;
  const s = await getSettings(ctx.chatId);
  const row = await db.select().from(warnings)
    .where(eq(warnings.id, `${ctx.chatId}:${target.id}`)).get();
  await replyCtx(ctx,
    `⚠️ ל${displayName(target)} יש ${row?.count ?? 0}/${s.warn.limit} אזהרות.`);
}

async function cmdWarnings(ctx, args) {
  // Alita /warnings = warn settings; existing bot behavior = user's warnings.
  // With a target (reply/@/id) show the user; bare + admin shows settings;
  // bare + member shows own warnings (backwards compatible).
  if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
  const { user } = await resolveTarget(ctx, args);
  if (user) return cmdWarns(ctx, args);
  if (await isAdmin(ctx.chatId, ctx.from.id)) {
    const s = await getSettings(ctx.chatId);
    return replyCtx(ctx,
      '⚠️ הגדרות אזהרות:\n' +
      `• מגבלה: ${s.warn.limit} (/setwarnlimit)\n` +
      `• עונש במגבלה: ${ACTION_HE[s.warn.mode] ?? s.warn.mode} (/setwarnmode)\n` +
      `• תוקף אזהרה: ${s.warn.time ? fmtDuration(s.warn.time) : 'ללא תוקף'} (/setwarntime)\n` +
      'לראות אזהרות של משתמש: /warns בתגובה אליו.');
  }
  return cmdWarns(ctx, args);
}

async function cmdRmWarn(ctx, args) {
  if (!(await requireAdmin(ctx))) return;
  const t = await needTarget(ctx, args);
  if (!t) return;
  const id = `${ctx.chatId}:${t.user.id}`;
  const row = await db.select().from(warnings).where(eq(warnings.id, id)).get();
  const count = Math.max(0, (row?.count ?? 0) - 1);
  if (count === 0) await db.delete(warnings).where(eq(warnings.id, id)).run();
  else {
    await db.insert(warnings)
      .values({ id, groupId: ctx.chatId, userId: t.user.id, count })
      .onConflictDoUpdate({ target: warnings.id, set: { count } }).run();
  }
  await replyCtx(ctx, `✅ הוסרה אזהרה ל${displayName(t.user)} (נשארו ${count}).`);
}

async function cmdResetWarns(ctx, args) {
  if (!(await requireAdmin(ctx))) return;
  const t = await needTarget(ctx, args);
  if (!t) return;
  await db.delete(warnings).where(eq(warnings.id, `${ctx.chatId}:${t.user.id}`)).run();
  await replyCtx(ctx, `✅ האזהרות של ${displayName(t.user)} אופסו.`);
}

async function cmdResetAllWarns(ctx) {
  if (!(await requireAdmin(ctx, { ownerOnly: true }))) return;
  const rows = await db.select().from(warnings)
    .where(eq(warnings.groupId, ctx.chatId)).all();
  for (const r of rows) await db.delete(warnings).where(eq(warnings.id, r.id)).run();
  await replyCtx(ctx, `✅ אופסו אזהרות של ${rows.length} משתמשים.`);
}

// ---------------------------------------------------------------- pins & purges

async function cmdPin(ctx, args, perma = false) {
  if (!(await requireAdmin(ctx))) return;
  const target = ctx.msg.reply_to_message;
  if (!target) return replyCtx(ctx, '↩️ הגב להודעה שרוצים לנעוץ.');
  try {
    await api.pinChatMessage({
      chat_id: ctx.chatId, message_id: target.message_id,
      disable_notification: true,
    });
    if (perma) {
      const s = await getSettings(ctx.chatId);
      s.permapin = target.message_id;
      await saveSettings(ctx.chatId, s);
    }
    await replyCtx(ctx, perma ? '📌 ננעץ קבוע (אחזיר אם יבוטל).' : '📌 ההודעה ננעצה.');
  } catch (e) {
    await replyCtx(ctx, '❌ הנעיצה נכשלה: ' + (e.description ?? e.message));
  }
}

async function cmdUnpin(ctx, all = false) {
  if (!(await requireAdmin(ctx))) return;
  try {
    if (all) {
      await api.unpinAllChatMessages({ chat_id: ctx.chatId });
      const s = await getSettings(ctx.chatId);
      s.permapin = null;
      await saveSettings(ctx.chatId, s);
      await replyCtx(ctx, '📌 כל הנעיצות הוסרו.');
    } else {
      const params = { chat_id: ctx.chatId };
      if (ctx.msg.reply_to_message) params.message_id = ctx.msg.reply_to_message.message_id;
      await api.unpinChatMessage(params);
      await replyCtx(ctx, '📌 הנעיצה הוסרה.');
    }
  } catch (e) {
    await replyCtx(ctx, '❌ הסרת הנעיצה נכשלה: ' + (e.description ?? e.message));
  }
}

async function cmdPinned(ctx) {
  if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
  const chat = await tryApi(() => api.getChat({ chat_id: ctx.chatId }));
  const pinned = chat?.pinned_message;
  if (!pinned) return replyCtx(ctx, '📌 אין הודעה נעוצה (או שאין לי גישה לראות).');
  await replyCtx(ctx, '📌 ההודעה הנעוצה:\n' +
    (pinned.text ?? pinned.caption ?? `[מדיה #${pinned.message_id}]`).slice(0, 500));
}

async function cmdDel(ctx) {
  if (!(await requireAdmin(ctx))) return;
  if (!ctx.msg.reply_to_message) return replyCtx(ctx, '↩️ הגב להודעה שרוצים למחוק.');
  try {
    await api.deleteMessage({
      chat_id: ctx.chatId, message_id: ctx.msg.reply_to_message.message_id,
    });
    await api.deleteMessage({ chat_id: ctx.chatId, message_id: ctx.msg.message_id });
  } catch (e) {
    await replyCtx(ctx, '❌ המחיקה נכשלה: ' + (e.description ?? e.message));
  }
}

async function deleteRange(chatId, fromId, toId) {
  let deleted = 0;
  const lo = Math.min(fromId, toId);
  const hi = Math.max(fromId, toId);
  for (let id = hi; id >= lo && hi - id < 100; id--) {
    const ok = await tryApi(() => api.deleteMessage({ chat_id: chatId, message_id: id }));
    if (ok !== null) deleted++;
  }
  return deleted;
}

async function cmdPurge(ctx, args) {
  if (!(await requireAdmin(ctx))) return;
  const n = Math.min(100, Math.max(1, parseInt(args, 10) || 10));
  const end = ctx.msg.message_id;
  const deleted = await deleteRange(ctx.chatId, end - n, end);
  await sendTo(ctx.chatId, `🧹 נמחקו ${deleted} הודעות.`).catch(() => {});
}

async function cmdPurgeFrom(ctx) {
  if (!(await requireAdmin(ctx))) return;
  if (!ctx.msg.reply_to_message) return replyCtx(ctx, '↩️ הגב להודעה הראשונה למחיקה.');
  await kv.set(`purge:${ctx.chatId}:${ctx.from.id}`,
    ctx.msg.reply_to_message.message_id, { ttl: 600 });
  await replyCtx(ctx, '🧹 סומן. עכשיו הגב להודעה האחרונה עם /purgeto');
}

async function cmdPurgeTo(ctx) {
  if (!(await requireAdmin(ctx))) return;
  if (!ctx.msg.reply_to_message) return replyCtx(ctx, '↩️ הגב להודעה האחרונה למחיקה.');
  const from = await kv.get(`purge:${ctx.chatId}:${ctx.from.id}`);
  if (!from) return replyCtx(ctx, 'קודם סמן התחלה עם /purgefrom בתגובה להודעה.');
  await kv.delete(`purge:${ctx.chatId}:${ctx.from.id}`);
  const deleted = await deleteRange(
    ctx.chatId, from, ctx.msg.reply_to_message.message_id);
  await sendTo(ctx.chatId, `🧹 נמחקו ${deleted} הודעות.`).catch(() => {});
}

// ---------------------------------------------------------------- locks

export const LOCK_TYPES = {
  link: 'קישורים', url: 'קישורים (שם נרדף)', forward: 'העברות',
  sticker: 'סטיקרים', gif: 'גיפים', animation: 'אנימציות (שם נרדף)',
  photo: 'תמונות', video: 'סרטונים', audio: 'אודיו', voice: 'הודעות קוליות',
  document: 'קבצים', file: 'קבצים (שם נרדף)', contact: 'אנשי קשר',
  location: 'מיקומים', poll: 'סקרים', inline: 'דרך בוטים אינליין',
  bots: 'הוספת בוטים', rtl: 'טקסט RTL', cyrillic: 'קירילית',
  arabic: 'ערבית', hebrew: 'עברית', english: 'אנגלית', emoji: 'אימוג׳י',
  emojionly: 'הודעות אימוג׳י בלבד', cashtag: 'קאשטאג ($)', hashtag: 'האשטאג (#)',
  mention: 'תיוגים', phone: 'מספרי טלפון', email: 'אימיילים',
  command: 'פקודות', text: 'טקסט', media: 'כל המדיה', all: 'הכל',
};
const LOCK_ALIAS = { url: 'link', animation: 'gif', file: 'document' };

const LINK_RE = /(https?:\/\/|www\.|t\.me\/|telegram\.me\/|bit\.ly\/|tinyurl\.com\/|is\.gd\/)/i;

export function lockMatches(message, type) {
  const text = message.text ?? message.caption ?? '';
  const entities = [...(message.entities ?? []), ...(message.caption_entities ?? [])];
  switch (type) {
    case 'all': return true;
    case 'link':
      return LINK_RE.test(text) ||
        entities.some((e) => e.type === 'url' || e.type === 'text_link');
    case 'forward': return Boolean(message.forward_origin || message.forward_from || message.forward_from_chat);
    case 'sticker': return Boolean(message.sticker);
    case 'gif': return Boolean(message.animation);
    case 'photo': return Boolean(message.photo);
    case 'video': return Boolean(message.video || message.video_note);
    case 'audio': return Boolean(message.audio);
    case 'voice': return Boolean(message.voice);
    case 'document': return Boolean(message.document);
    case 'contact': return Boolean(message.contact);
    case 'location': return Boolean(message.location || message.venue);
    case 'poll': return Boolean(message.poll);
    case 'inline': return Boolean(message.via_bot);
    case 'bots': return (message.new_chat_members ?? []).some((u) => u.is_bot);
    case 'rtl': return /[\u0590-\u05FF\u0600-\u06FF]/.test(text);
    case 'cyrillic': return /[\u0400-\u04FF]/.test(text);
    case 'arabic': return /[\u0600-\u06FF]/.test(text);
    case 'hebrew': return /[\u0590-\u05FF]/.test(text);
    case 'english': return /[A-Za-z]{2,}/.test(text);
    case 'emoji': return /\p{Extended_Pictographic}/u.test(text);
    case 'emojionly':
      return text.trim().length > 0 &&
        !/[\p{L}\p{N}]/u.test(text) && /\p{Extended_Pictographic}/u.test(text);
    case 'cashtag': return entities.some((e) => e.type === 'cashtag') || /\$[A-Za-z]{2,}/.test(text);
    case 'hashtag': return entities.some((e) => e.type === 'hashtag') || /#\S+/.test(text);
    case 'mention': return entities.some((e) => e.type === 'mention' || e.type === 'text_mention') || /@[A-Za-z0-9_]{3,}/.test(text);
    case 'phone': return entities.some((e) => e.type === 'phone_number') || /(\+?\d[\d\s-]{7,}\d)/.test(text);
    case 'email': return entities.some((e) => e.type === 'email') || /[\w.+-]+@[\w-]+\.[\w.]+/.test(text);
    case 'command': return (message.text ?? '').trim().startsWith('/');
    case 'text': return Boolean(message.text);
    case 'media': return Boolean(
      message.photo || message.video || message.audio || message.voice ||
      message.document || message.sticker || message.animation || message.video_note);
    default: return false;
  }
}

async function cmdLock(ctx, args, unlock = false) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const s = await getSettings(ctx.chatId);
  const types = args.trim().toLowerCase().split(/[\s,]+/).filter(Boolean)
    .map((t) => LOCK_ALIAS[t] ?? t);
  if (!types.length) {
    return replyCtx(ctx, `שימוש: /${unlock ? 'unlock' : 'lock'} <סוג>\nסוגים: /locktypes`);
  }
  const bad = types.filter((t) => !(t in LOCK_TYPES));
  if (bad.length) return replyCtx(ctx, '❌ סוג לא מוכר: ' + bad.join(', ') + '\nראה /locktypes');
  for (const t of types) {
    if (unlock) delete s.locks[t];
    else s.locks[t] = true;
  }
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx, unlock
    ? '🔓 נפתח: ' + types.join(', ')
    : '🔒 ננעל: ' + types.join(', ') + ' (הודעות כאלה של לא־מנהלים יימחקו)');
}

async function cmdLocks(ctx) {
  if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
  const s = await getSettings(ctx.chatId);
  const active = Object.keys(s.locks ?? {});
  await replyCtx(ctx, active.length
    ? '🔒 נעילות פעילות:\n' + active.map((t) => `• ${t} — ${LOCK_TYPES[t] ?? ''}`).join('\n')
    : '🔓 אין נעילות פעילות. /lock <סוג> כדי לנעול.');
}

async function cmdNightmode(ctx, args) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const s = await getSettings(ctx.chatId);
  const parts = args.trim().split(/\s+/).filter(Boolean);
  const v = parseOnOff(parts[0]);
  if (v === null) {
    return replyCtx(ctx,
      `🌙 מצב לילה: ${onOff(s.nightmode.enabled)} (${s.nightmode.start}:00–${s.nightmode.end}:00, ${s.timezone})\n` +
      'שימוש: /nightmode on [שעת־התחלה שעת־סיום] / /nightmode off\n' +
      'בשעות האלה הודעות של לא־מנהלים נמחקות.');
  }
  s.nightmode.enabled = v;
  if (parts[1] !== undefined && parts[2] !== undefined) {
    s.nightmode.start = Math.min(23, Math.max(0, parseInt(parts[1], 10) || 23));
    s.nightmode.end = Math.min(23, Math.max(0, parseInt(parts[2], 10) || 7));
  }
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx, `🌙 מצב לילה: ${onOff(v)} (${s.nightmode.start}:00–${s.nightmode.end}:00)`);
}

function inNight(s) {
  if (!s.nightmode.enabled) return false;
  const h = Math.floor(localHour(s));
  const { start, end } = s.nightmode;
  return start <= end ? (h >= start && h < end) : (h >= start || h < end);
}

// ---------------------------------------------------------------- blacklist

async function cmdBlacklists(ctx) {
  if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
  const rows = await db.select().from(alitaBlacklist)
    .where(eq(alitaBlacklist.chatId, ctx.chatId)).all();
  const s = await getSettings(ctx.chatId);
  await replyCtx(ctx, rows.length
    ? `⛔ מילים חסומות (פעולה: ${ACTION_HE[s.blacklistAction] ?? s.blacklistAction}):\n` +
      rows.map((r) => '• ' + r.word).join('\n')
    : '⛔ הרשימה השחורה ריקה. /addblacklist <מילה>');
}

async function cmdAddBlacklist(ctx, args, remove = false) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const words = args.split(/[,\n]/).map((w) => w.trim().toLowerCase()).filter(Boolean);
  if (!words.length) {
    return replyCtx(ctx, `שימוש: /${remove ? 'rmblacklist' : 'addblacklist'} <מילה>[, מילה2]`);
  }
  await touchSettings(ctx.chatId);
  for (const word of words) {
    const id = `${ctx.chatId}:${word}`;
    if (remove) await db.delete(alitaBlacklist).where(eq(alitaBlacklist.id, id)).run();
    else {
      await db.insert(alitaBlacklist)
        .values({ id, chatId: ctx.chatId, word })
        .onConflictDoNothing().run();
    }
  }
  await replyCtx(ctx, remove
    ? '✅ הוסר מהרשימה השחורה: ' + words.join(', ')
    : '⛔ נוסף לרשימה השחורה: ' + words.join(', '));
}

const BL_ACTIONS = ['mute', 'kick', 'ban', 'warn', 'none', 'tban', 'tmute'];
async function cmdBlAction(ctx, args) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const s = await getSettings(ctx.chatId);
  const parts = args.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!parts.length) {
    return replyCtx(ctx,
      `⛔ פעולת רשימה שחורה: ${ACTION_HE[s.blacklistAction] ?? s.blacklistAction}\n` +
      'אפשרויות: ' + BL_ACTIONS.join(', ') + '\nשימוש: /blaction mute [2h]');
  }
  if (!BL_ACTIONS.includes(parts[0])) {
    return replyCtx(ctx, '❌ פעולה לא מוכרת. אפשרויות: ' + BL_ACTIONS.join(', '));
  }
  s.blacklistAction = parts[0];
  const dur = parseDuration(parts[1]);
  if (dur) s.blacklistDuration = dur;
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx, `⛔ פעולת רשימה שחורה: ${ACTION_HE[s.blacklistAction]}` +
    (dur ? ` ל־${fmtDuration(dur)}` : ''));
}

async function cmdRemAllBl(ctx) {
  if (!(await requireAdmin(ctx))) return;
  const rows = await db.select().from(alitaBlacklist)
    .where(eq(alitaBlacklist.chatId, ctx.chatId)).all();
  for (const r of rows) await db.delete(alitaBlacklist).where(eq(alitaBlacklist.id, r.id)).run();
  await replyCtx(ctx, `✅ הרשימה השחורה נוקתה (${rows.length} מילים).`);
}

// ---------------------------------------------------------------- antiflood settings

async function cmdFlood(ctx, args, kind) {
  const s = await getSettings(ctx.chatId);
  if (kind === 'status') {
    if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
    return replyCtx(ctx,
      `🌊 אנטי־הצפה: ${s.flood.limit ? `עד ${s.flood.limit} הודעות ברצף` : 'כבוי'}\n` +
      `פעולה: ${ACTION_HE[s.flood.mode] ?? s.flood.mode}` +
      (s.flood.mode.startsWith('t') ? ` ל־${fmtDuration(s.flood.duration)}` : '') +
      `\nמחיקת הודעות הצפה: ${onOff(s.flood.delete)}`);
  }
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  if (kind === 'set') {
    const arg = args.trim().toLowerCase();
    if (arg === 'off' || arg === '0') s.flood.limit = 0;
    else {
      const n = parseInt(arg, 10);
      if (!n || n < 2) return replyCtx(ctx, 'שימוש: /setflood <מספר הודעות> או /setflood off');
      s.flood.limit = n;
    }
    await saveSettings(ctx.chatId, s);
    return replyCtx(ctx, s.flood.limit
      ? `🌊 אנטי־הצפה: יותר מ־${s.flood.limit} הודעות ברצף = ${ACTION_HE[s.flood.mode]}`
      : '🌊 אנטי־הצפה כובה.');
  }
  if (kind === 'mode') {
    const parts = args.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!BL_ACTIONS.includes(parts[0])) {
      return replyCtx(ctx, 'שימוש: /setfloodmode <' + BL_ACTIONS.join('|') + '> [משך]');
    }
    s.flood.mode = parts[0];
    const dur = parseDuration(parts[1]);
    if (dur) s.flood.duration = dur;
    await saveSettings(ctx.chatId, s);
    return replyCtx(ctx, `🌊 פעולת הצפה: ${ACTION_HE[s.flood.mode]}` +
      (dur ? ` ל־${fmtDuration(dur)}` : ''));
  }
  if (kind === 'del') {
    const v = parseOnOff(args);
    if (v === null) return replyCtx(ctx, `מחיקת הודעות הצפה: ${onOff(s.flood.delete)}\nשימוש: /delflood on/off`);
    s.flood.delete = v;
    await saveSettings(ctx.chatId, s);
    return replyCtx(ctx, `🧹 מחיקת הודעות הצפה: ${onOff(v)}`);
  }
}

// ---------------------------------------------------------------- greetings & rules

async function cmdGreeting(ctx, args, which) {
  const s = await getSettings(ctx.chatId);
  const g = s[which];
  const label = which === 'welcome' ? 'ברכת הצטרפות' : 'הודעת עזיבה';
  const v = parseOnOff(args);
  if (v === null) {
    if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
    return replyCtx(ctx,
      `👋 ${label}: ${onOff(g.enabled)}\n` +
      (g.text ? `טקסט:\n${g.text}\n` : 'טקסט: ברירת מחדל\n') +
      `שימוש: /${which} on/off, /set${which} <טקסט>`);
  }
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  g.enabled = v;
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx, `👋 ${label}: ${onOff(v)}`);
}

async function cmdSetGreeting(ctx, args, which) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  if (!args.trim()) {
    return replyCtx(ctx,
      `שימוש: /set${which} <טקסט>\nמשתנים: {first} {fullname} {username} {mention} {id} {chatname}\n` +
      'כפתור: [טקסט](buttonurl://https://example.com)');
  }
  const s = await getSettings(ctx.chatId);
  s[which].text = args.trim();
  s[which].enabled = true;
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx, `✅ ${which === 'welcome' ? 'ברכת ההצטרפות' : 'הודעת העזיבה'} נשמרה.`);
}

async function cmdResetGreeting(ctx, which) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const s = await getSettings(ctx.chatId);
  s[which].text = null;
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx, '✅ אופס לברירת מחדל.');
}

async function cmdRules(ctx) {
  if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
  const s = await getSettings(ctx.chatId);
  if (!s.rules) return replyCtx(ctx, '📜 עוד לא נקבעו חוקים. מנהל יכול לקבוע עם /setrules');
  const target = s.privateRules ? ctx.from.id : ctx.replyChatId;
  try {
    await sendRich(target, '📜 חוקי הקבוצה:\n\n' + s.rules, ctx.from,
      { title: ctx.title });
    if (s.privateRules && ctx.replyChatId !== ctx.from.id) {
      await replyCtx(ctx, '📜 שלחתי לך את החוקים בפרטי.');
    }
  } catch {
    await replyCtx(ctx, '❌ לא הצלחתי לשלוח. פתח צ׳אט פרטי עם הבוט קודם (/start).');
  }
}

// ---------------------------------------------------------------- notes

function mediaOf(message) {
  if (!message) return null;
  if (message.photo) return { fileId: message.photo.at(-1).file_id, fileType: 'photo' };
  if (message.document) return { fileId: message.document.file_id, fileType: 'document' };
  if (message.sticker) return { fileId: message.sticker.file_id, fileType: 'sticker' };
  if (message.video) return { fileId: message.video.file_id, fileType: 'video' };
  if (message.animation) return { fileId: message.animation.file_id, fileType: 'animation' };
  if (message.audio) return { fileId: message.audio.file_id, fileType: 'audio' };
  if (message.voice) return { fileId: message.voice.file_id, fileType: 'voice' };
  return null;
}

async function sendNote(chatId, note, user, chat) {
  const { text, keyboard } = parseButtons(fillVars(note.content ?? '', user, chat));
  const extra = {};
  if (keyboard) extra.reply_markup = keyboard;
  if (note.fileId && note.fileType) {
    const method = {
      photo: 'sendPhoto', document: 'sendDocument', sticker: 'sendSticker',
      video: 'sendVideo', animation: 'sendAnimation', audio: 'sendAudio',
      voice: 'sendVoice',
    }[note.fileType];
    const field = {
      photo: 'photo', document: 'document', sticker: 'sticker',
      video: 'video', animation: 'animation', audio: 'audio', voice: 'voice',
    }[note.fileType];
    if (method) {
      const params = { chat_id: chatId, [field]: note.fileId, ...extra };
      if (text && note.fileType !== 'sticker') {
        params.caption = text;
        params.parse_mode = 'HTML';
      }
      const sent = await tryApi(() => api[method](params));
      if (sent !== null) return sent;
    }
  }
  return sendRich(chatId, note.content ?? '', user, chat, extra);
}

async function cmdSaveNote(ctx, args) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const m = args.trim().match(/^(\S+)\s*([\s\S]*)$/);
  if (!m) return replyCtx(ctx, 'שימוש: /save <שם> <טקסט> (או בתגובה למדיה)');
  const name = m[1].toLowerCase().replace(/^#/, '');
  let content = m[2].trim();
  const media = mediaOf(ctx.msg.reply_to_message);
  if (!content && ctx.msg.reply_to_message?.text) {
    content = ctx.msg.reply_to_message.text;
  }
  if (!content && !media) return replyCtx(ctx, 'שימוש: /save <שם> <טקסט>');
  await touchSettings(ctx.chatId);
  const row = {
    id: `${ctx.chatId}:${name}`, chatId: ctx.chatId, name, content,
    fileId: media?.fileId ?? null, fileType: media?.fileType ?? null,
  };
  await db.insert(alitaNotes).values(row)
    .onConflictDoUpdate({
      target: alitaNotes.id,
      set: { content, fileId: row.fileId, fileType: row.fileType },
    }).run();
  await replyCtx(ctx, `📝 ההערה #${name} נשמרה. שליפה: /get ${name} או #${name}`);
}

async function getNote(chatId, name) {
  return db.select().from(alitaNotes)
    .where(eq(alitaNotes.id, `${chatId}:${String(name).toLowerCase().replace(/^#/, '')}`))
    .get();
}

async function cmdGetNote(ctx, args) {
  if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
  const name = args.trim().split(/\s+/)[0];
  if (!name) return replyCtx(ctx, 'שימוש: /get <שם הערה>');
  const note = await getNote(ctx.chatId, name);
  if (!note) return replyCtx(ctx, `📝 אין הערה בשם #${name}. רשימה: /notes`);
  const s = await getSettings(ctx.chatId);
  const target = s.privNote ? ctx.from.id : ctx.replyChatId;
  await sendNote(target, note, ctx.from, { title: ctx.title });
  if (s.privNote && ctx.replyChatId !== ctx.from.id) {
    await replyCtx(ctx, '📝 שלחתי בפרטי.');
  }
}

async function cmdNotes(ctx) {
  if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
  const rows = await db.select().from(alitaNotes)
    .where(eq(alitaNotes.chatId, ctx.chatId)).all();
  await replyCtx(ctx, rows.length
    ? '📝 הערות:\n' + rows.map((r) => '• #' + r.name).join('\n')
    : '📝 אין הערות. מנהל שומר עם /save <שם> <טקסט>');
}

async function cmdClearNote(ctx, args, all = false) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  if (all) {
    const rows = await db.select().from(alitaNotes)
      .where(eq(alitaNotes.chatId, ctx.chatId)).all();
    for (const r of rows) await db.delete(alitaNotes).where(eq(alitaNotes.id, r.id)).run();
    return replyCtx(ctx, `✅ נמחקו ${rows.length} הערות.`);
  }
  const name = args.trim().split(/\s+/)[0]?.toLowerCase().replace(/^#/, '');
  if (!name) return replyCtx(ctx, 'שימוש: /clear <שם>');
  await db.delete(alitaNotes).where(eq(alitaNotes.id, `${ctx.chatId}:${name}`)).run();
  await replyCtx(ctx, `✅ ההערה #${name} נמחקה.`);
}

// ---------------------------------------------------------------- filters & reactions

async function cmdFilter(ctx, args) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const m = args.trim().match(/^(?:"([^"]+)"|(\S+))\s+([\s\S]+)$/);
  if (!m) {
    return replyCtx(ctx,
      'שימוש: /filter <מילה> <תשובה>\nלמילה עם רווחים: /filter "שתי מילים" תשובה');
  }
  const keyword = (m[1] ?? m[2]).toLowerCase();
  await touchSettings(ctx.chatId);
  await db.insert(alitaFilters)
    .values({
      id: `${ctx.chatId}:${keyword}`, chatId: ctx.chatId,
      keyword, content: m[3].trim(),
    })
    .onConflictDoUpdate({
      target: alitaFilters.id, set: { content: m[3].trim() },
    }).run();
  await replyCtx(ctx, `🎯 מסנן נשמר: כשמישהו כותב "${keyword}" אענה אוטומטית.`);
}

async function cmdFilters(ctx) {
  if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
  const rows = await db.select().from(alitaFilters)
    .where(eq(alitaFilters.chatId, ctx.chatId)).all();
  await replyCtx(ctx, rows.length
    ? '🎯 מסננים:\n' + rows.map((r) => '• ' + r.keyword).join('\n')
    : '🎯 אין מסננים. /filter <מילה> <תשובה>');
}

async function cmdStopFilter(ctx, args, all = false) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  if (all) {
    const rows = await db.select().from(alitaFilters)
      .where(eq(alitaFilters.chatId, ctx.chatId)).all();
    for (const r of rows) await db.delete(alitaFilters).where(eq(alitaFilters.id, r.id)).run();
    return replyCtx(ctx, `✅ נמחקו ${rows.length} מסננים.`);
  }
  const keyword = args.trim().toLowerCase().replace(/^"|"$/g, '');
  if (!keyword) return replyCtx(ctx, 'שימוש: /stop <מילה>');
  await db.delete(alitaFilters).where(eq(alitaFilters.id, `${ctx.chatId}:${keyword}`)).run();
  await replyCtx(ctx, `✅ המסנן "${keyword}" נמחק.`);
}

async function cmdReaction(ctx, args, kind) {
  if (kind === 'list') {
    if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
    const rows = await db.select().from(alitaReactions)
      .where(eq(alitaReactions.chatId, ctx.chatId)).all();
    return replyCtx(ctx, rows.length
      ? '❤️ תגובות:\n' + rows.map((r) => `• ${r.keyword} → ${r.emoji}`).join('\n')
      : '❤️ אין תגובות. /addreaction <מילה> <אימוג׳י>');
  }
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  if (kind === 'reset') {
    const rows = await db.select().from(alitaReactions)
      .where(eq(alitaReactions.chatId, ctx.chatId)).all();
    for (const r of rows) await db.delete(alitaReactions).where(eq(alitaReactions.id, r.id)).run();
    return replyCtx(ctx, '✅ כל התגובות אופסו.');
  }
  const parts = args.trim().split(/\s+/).filter(Boolean);
  if (kind === 'remove') {
    const keyword = (parts[0] ?? '').toLowerCase();
    if (!keyword) return replyCtx(ctx, 'שימוש: /removereaction <מילה>');
    await db.delete(alitaReactions)
      .where(eq(alitaReactions.id, `${ctx.chatId}:${keyword}`)).run();
    return replyCtx(ctx, `✅ התגובה למילה "${keyword}" הוסרה.`);
  }
  // add: /addreaction <מילה> <אימוג׳י>
  const emoji = parts.at(-1);
  const keyword = parts.slice(0, -1).join(' ').toLowerCase();
  if (!keyword || !emoji || !/\p{Extended_Pictographic}/u.test(emoji)) {
    return replyCtx(ctx, 'שימוש: /addreaction <מילה> <אימוג׳י>');
  }
  await touchSettings(ctx.chatId);
  await db.insert(alitaReactions)
    .values({ id: `${ctx.chatId}:${keyword}`, chatId: ctx.chatId, keyword, emoji })
    .onConflictDoUpdate({ target: alitaReactions.id, set: { emoji } }).run();
  await replyCtx(ctx, `❤️ כשמישהו כותב "${keyword}" אגיב ${emoji}`);
}

// ---------------------------------------------------------------- approvals

async function cmdApprove(ctx, args, kind) {
  if (kind === 'list') {
    if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
    const rows = await db.select().from(alitaApprovals)
      .where(eq(alitaApprovals.chatId, ctx.chatId)).all();
    return replyCtx(ctx, rows.length
      ? '✅ מאושרים (פטורים ממסננים/נעילות):\n' +
        rows.map((r) => `• ${r.name ?? r.userId} (${r.userId})`).join('\n')
      : '✅ אין מאושרים. /approve בתגובה למשתמש');
  }
  if (kind === 'check') {
    if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
    const { user } = await resolveTarget(ctx, args);
    const target = user ?? ctx.from;
    const ok = await isApproved(ctx.chatId, target.id);
    return replyCtx(ctx, ok
      ? `✅ ${displayName(target)} מאושר ופטור ממסננים.`
      : `ℹ️ ${displayName(target)} לא מאושר.`);
  }
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  if (kind === 'all') {
    const rows = await db.select().from(alitaApprovals)
      .where(eq(alitaApprovals.chatId, ctx.chatId)).all();
    for (const r of rows) await db.delete(alitaApprovals).where(eq(alitaApprovals.id, r.id)).run();
    return replyCtx(ctx, `✅ בוטלו אישורים של ${rows.length} משתמשים.`);
  }
  const t = await needTarget(ctx, args);
  if (!t) return;
  const id = `${ctx.chatId}:${t.user.id}`;
  if (kind === 'approve') {
    await touchSettings(ctx.chatId);
    await db.insert(alitaApprovals)
      .values({ id, chatId: ctx.chatId, userId: t.user.id, name: displayName(t.user) })
      .onConflictDoNothing().run();
    await replyCtx(ctx, `✅ ${displayName(t.user)} אושר — פטור מנעילות, רשימה שחורה, הצפה וקאפצ׳ה.`);
  } else {
    await db.delete(alitaApprovals).where(eq(alitaApprovals.id, id)).run();
    await replyCtx(ctx, `ℹ️ האישור של ${displayName(t.user)} בוטל.`);
  }
}

// ---------------------------------------------------------------- captcha

const CAPTCHA_WORDS = ['חתול', 'כלב', 'שמש', 'ירח', 'ים', 'הר', 'פרח', 'ספר', 'בית', 'עץ'];

async function startCaptcha(chatId, user, s, { joinRequest = false } = {}) {
  const mode = s.captcha.mode;
  let question;
  let answer;
  let choices;
  if (mode === 'text') {
    answer = pick(CAPTCHA_WORDS);
    const others = CAPTCHA_WORDS.filter((w) => w !== answer)
      .sort(() => Math.random() - 0.5).slice(0, 3);
    choices = [...others, answer].sort(() => Math.random() - 0.5);
    question = `🧩 ${displayName(user)}, כדי להצטרף בחר את המילה: ${answer}`;
  } else {
    const a = randInt(2, 19);
    const b = randInt(2, 19);
    answer = String(a + b);
    const set = new Set([a + b]);
    while (set.size < 4) set.add(Math.max(0, a + b + randInt(-6, 6)));
    choices = [...set].sort(() => Math.random() - 0.5).map(String);
    question = `🧩 ${displayName(user)}, כמה זה ${a} + ${b}?`;
  }
  await db.insert(alitaCaptcha)
    .values({
      id: `${chatId}:${user.id}`, chatId, userId: user.id, answer,
      attempts: 0, expires: now() + (s.captcha.time || 120),
      joinRequest: joinRequest ? 1 : 0, held: '', name: displayName(user),
    })
    .onConflictDoUpdate({
      target: alitaCaptcha.id,
      set: {
        answer, attempts: 0, expires: now() + (s.captcha.time || 120),
        joinRequest: joinRequest ? 1 : 0, held: '',
      },
    }).run();
  if (!joinRequest) {
    await tryApi(() => api.restrictChatMember({
      chat_id: chatId, user_id: user.id,
      permissions: { ...NO_PERMS, can_send_messages: false },
    }));
  }
  const buttons = choices.map((c) => [{
    text: c, callback_data: `alita:cap:${chatId}:${user.id}:${c}`,
  }]);
  const dest = joinRequest ? user.id : chatId;
  await sendTo(dest,
    question + `\nיש לך ${fmtDuration(s.captcha.time || 120)} לענות, אחרת ${ACTION_HE[s.captcha.action] ?? 'תורחק'}.`,
    { reply_markup: { inline_keyboard: buttons } }).catch(() => null);
  await enqueueSafe('captchaTimeout',
    { chatId, userId: user.id }, (s.captcha.time || 120) + 5);
}

async function solveCaptcha(chatId, user, joinRequest) {
  await db.delete(alitaCaptcha).where(eq(alitaCaptcha.id, `${chatId}:${user.id}`)).run();
  if (joinRequest) {
    await tryApi(() => api.approveChatJoinRequest({ chat_id: chatId, user_id: user.id }));
  } else {
    await tryApi(() => api.restrictChatMember({
      chat_id: chatId, user_id: user.id, permissions: FULL_PERMS,
    }));
  }
}

async function failCaptcha(chatId, userId, s, joinRequest) {
  await db.delete(alitaCaptcha).where(eq(alitaCaptcha.id, `${chatId}:${userId}`)).run();
  if (joinRequest) {
    await tryApi(() => api.declineChatJoinRequest({ chat_id: chatId, user_id: userId }));
    return;
  }
  const action = s.captcha.action || 'kick';
  await applyAction(chatId, { id: userId }, action, {
    durationSec: action.startsWith('t') ? 3600 : null,
    reason: 'לא פתר קאפצ׳ה',
  });
  await logEvent(chatId, 'captcha', `🧩 ${userId} לא פתר קאפצ׳ה ו${ACTION_HE[action] ?? 'נענש'}`);
}

export async function handleCaptchaTimeout(input) {
  const { chatId, userId } = input ?? {};
  if (!chatId || !userId) return;
  const row = await db.select().from(alitaCaptcha)
    .where(eq(alitaCaptcha.id, `${chatId}:${userId}`)).get();
  if (!row || row.expires > now()) return; // solved or renewed
  const s = await getSettings(chatId);
  await failCaptcha(chatId, userId, s, Boolean(row.joinRequest));
  await sendTo(chatId, `🧩 ${row.name ?? userId} לא פתר את הקאפצ׳ה בזמן.`).catch(() => {});
}

async function onCaptchaCallback(query, parts) {
  // alita:cap:<chatId>:<userId>:<choice>
  const chatId = parseInt(parts[2], 10);
  const userId = parseInt(parts[3], 10);
  const choice = parts.slice(4).join(':');
  if (query.from.id !== userId) {
    return api.answerCallbackQuery({
      callback_query_id: query.id, text: 'הקאפצ׳ה הזו לא בשבילך 🙂', show_alert: true,
    });
  }
  const row = await db.select().from(alitaCaptcha)
    .where(eq(alitaCaptcha.id, `${chatId}:${userId}`)).get();
  if (!row) {
    return api.answerCallbackQuery({
      callback_query_id: query.id, text: 'הקאפצ׳ה כבר לא פעילה', show_alert: true,
    });
  }
  const s = await getSettings(chatId);
  if (choice === row.answer) {
    await solveCaptcha(chatId, query.from, Boolean(row.joinRequest));
    await api.answerCallbackQuery({ callback_query_id: query.id, text: '✅ נכון, ברוך הבא!' });
    await tryApi(() => api.editMessageText({
      chat_id: query.message.chat.id, message_id: query.message.message_id,
      text: `✅ ${displayName(query.from)} פתר את הקאפצ׳ה. ברוך הבא!`,
    }));
    return;
  }
  const attempts = (row.attempts ?? 0) + 1;
  if (attempts >= (s.captcha.maxAttempts || 3)) {
    await failCaptcha(chatId, userId, s, Boolean(row.joinRequest));
    await api.answerCallbackQuery({
      callback_query_id: query.id, text: '❌ יותר מדי ניסיונות', show_alert: true,
    });
    return;
  }
  await db.update(alitaCaptcha).set({ attempts })
    .where(eq(alitaCaptcha.id, row.id)).run();
  await api.answerCallbackQuery({
    callback_query_id: query.id,
    text: `❌ טעות (${attempts}/${s.captcha.maxAttempts})`, show_alert: true,
  });
}

async function cmdCaptcha(ctx, args, kind) {
  const s = await getSettings(ctx.chatId);
  if (kind === 'pending') {
    if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
    const rows = await db.select().from(alitaCaptcha)
      .where(eq(alitaCaptcha.chatId, ctx.chatId)).all();
    return replyCtx(ctx, rows.length
      ? '🧩 ממתינים לקאפצ׳ה:\n' + rows.map((r) =>
        `• ${r.name ?? r.userId} (${r.userId})` +
        (r.held ? `\n  הודעות מוחזקות: ${r.held.slice(0, 200)}` : '')).join('\n')
      : '🧩 אין ממתינים לקאפצ׳ה.');
  }
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  if (kind === 'clear') {
    const rows = await db.select().from(alitaCaptcha)
      .where(eq(alitaCaptcha.chatId, ctx.chatId)).all();
    for (const r of rows) {
      await db.delete(alitaCaptcha).where(eq(alitaCaptcha.id, r.id)).run();
      await tryApi(() => api.restrictChatMember({
        chat_id: ctx.chatId, user_id: r.userId, permissions: FULL_PERMS,
      }));
    }
    return replyCtx(ctx, `✅ נוקו ${rows.length} ממתיני קאפצ׳ה וההגבלות הוסרו.`);
  }
  if (kind === 'mode') {
    const mode = args.trim().toLowerCase();
    if (mode !== 'math' && mode !== 'text') {
      return replyCtx(ctx, `🧩 מצב קאפצ׳ה: ${s.captcha.mode}\nשימוש: /captchamode math או text`);
    }
    s.captcha.mode = mode;
  } else if (kind === 'time') {
    const sec = parseDuration(args.trim());
    if (!sec) return replyCtx(ctx, `🧩 זמן קאפצ׳ה: ${fmtDuration(s.captcha.time)}\nשימוש: /captchatime 2m`);
    s.captcha.time = Math.min(86400, Math.max(15, sec));
  } else if (kind === 'action') {
    const action = args.trim().toLowerCase();
    if (!['kick', 'ban', 'mute', 'tban', 'tmute'].includes(action)) {
      return replyCtx(ctx, `🧩 פעולת קאפצ׳ה: ${ACTION_HE[s.captcha.action]}\nשימוש: /captchaaction kick|ban|mute|tban|tmute`);
    }
    s.captcha.action = action;
  } else if (kind === 'attempts') {
    const n = parseInt(args, 10);
    if (!n || n < 1) return replyCtx(ctx, `🧩 ניסיונות מרביים: ${s.captcha.maxAttempts}\nשימוש: /captchamaxattempts 3`);
    s.captcha.maxAttempts = Math.min(10, n);
  } else {
    const v = parseOnOff(args);
    if (v === null) {
      return replyCtx(ctx,
        `🧩 קאפצ׳ה למצטרפים: ${onOff(s.captcha.enabled)} | בבקשת הצטרפות: ${onOff(s.captcha.join)}\n` +
        `מצב: ${s.captcha.mode}, זמן: ${fmtDuration(s.captcha.time)}, פעולה: ${ACTION_HE[s.captcha.action]}\n` +
        `שימוש: /${kind === 'join' ? 'captchajoin' : 'captcha'} on/off`);
    }
    if (kind === 'join') s.captcha.join = v;
    else s.captcha.enabled = v;
  }
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx,
    `🧩 קאפצ׳ה: ${onOff(s.captcha.enabled)} | הצטרפות: ${onOff(s.captcha.join)} | ` +
    `מצב ${s.captcha.mode} | זמן ${fmtDuration(s.captcha.time)} | ${ACTION_HE[s.captcha.action]}`);
}

// ---------------------------------------------------------------- antiraid / spam / probation settings

async function cmdAntiraid(ctx, args, kind) {
  const s = await getSettings(ctx.chatId);
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  if (kind === 'raidtime') {
    const n = parseInt(args, 10);
    if (!n) return replyCtx(ctx, `🛡️ חלון רייד: ${s.antiraid.threshold} מצטרפים ב־${s.antiraid.window} שניות\nשימוש: /raidtime <מספר> [שניות]`);
    s.antiraid.threshold = Math.max(2, n);
    const w = parseInt(args.trim().split(/\s+/)[1], 10);
    if (w) s.antiraid.window = w;
  } else if (kind === 'actiontime') {
    const sec = parseDuration(args.trim());
    if (!sec) return replyCtx(ctx, `🛡️ משך פעולת רייד: ${fmtDuration(s.antiraid.actionTime)}\nשימוש: /raidactiontime 1h`);
    s.antiraid.actionTime = sec;
  } else if (kind === 'auto') {
    const v = parseOnOff(args);
    if (v === null) return replyCtx(ctx, `🛡️ אנטי־רייד אוטומטי: ${onOff(s.antiraid.auto)}\nשימוש: /autoantiraid on/off`);
    s.antiraid.auto = v;
    s.antiraid.enabled = v || s.antiraid.enabled;
  } else {
    const v = parseOnOff(args);
    if (v === null) {
      return replyCtx(ctx,
        `🛡️ אנטי־רייד: ${onOff(s.antiraid.enabled)} (אוטומטי: ${onOff(s.antiraid.auto)})\n` +
        (s.antiraid.until > now() ? '⚠️ מצב רייד פעיל עכשיו — מצטרפים מורחקים.\n' : '') +
        'שימוש: /antiraid on/off (on = הפעלת מצב רייד ידנית)');
    }
    s.antiraid.enabled = v;
    s.antiraid.until = v ? now() + s.antiraid.actionTime : 0;
  }
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx,
    `🛡️ אנטי־רייד: ${onOff(s.antiraid.enabled)} | אוטומטי: ${onOff(s.antiraid.auto)} | ` +
    `${s.antiraid.threshold} מצטרפים ב־${s.antiraid.window}ש׳ = רייד ל־${fmtDuration(s.antiraid.actionTime)}`);
}

async function cmdProbation(ctx, args) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const s = await getSettings(ctx.chatId);
  const parts = args.trim().split(/\s+/).filter(Boolean);
  const v = parseOnOff(parts[0]);
  if (v === null) {
    return replyCtx(ctx,
      `🛡️ תקופת ניסיון: ${onOff(s.probation.enabled)} (${s.probation.hours} שעות)\n` +
      'מצטרפים חדשים לא יכולים לשלוח קישורים/מדיה בתקופה הזו.\nשימוש: /probation on [שעות] / off');
  }
  s.probation.enabled = v;
  const h = parseInt(parts[1], 10);
  if (h) s.probation.hours = Math.min(720, Math.max(1, h));
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx, `🛡️ תקופת ניסיון: ${onOff(v)} (${s.probation.hours} שעות)`);
}

// Local heuristic "smart spam" score 0..1 (no external AI key exists).
export function spamScore(text) {
  const t = String(text ?? '');
  if (!t) return 0;
  let score = 0;
  const links = (t.match(/https?:\/\/|t\.me\/|www\./gi) ?? []).length;
  score += Math.min(0.45, links * 0.25);
  const mentions = (t.match(/@[A-Za-z0-9_]{3,}/g) ?? []).length;
  score += Math.min(0.3, mentions * 0.12);
  const letters = t.replace(/[^A-Za-z]/g, '');
  if (letters.length > 12) {
    const caps = letters.replace(/[^A-Z]/g, '').length / letters.length;
    if (caps > 0.7) score += 0.15;
  }
  if (/(.)\1{5,}/.test(t)) score += 0.15;
  if (/(free money|earn \$|crypto giveaway|השקעה בטוחה|כסף קל|רווח מובטח|לחץ כאן|זכית ב)/i.test(t)) {
    score += 0.4;
  }
  if (t.length > 600) score += 0.1;
  return Math.min(1, score);
}

function similarity(a, b) {
  const tok = (s) => new Set(String(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const A = tok(a);
  const B = tok(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / Math.max(A.size, B.size);
}

async function cmdSpam(ctx, args, kind) {
  const s = await getSettings(ctx.chatId);
  if (kind === 'samples') {
    if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
    const rows = await db.select().from(alitaSpamSamples)
      .where(eq(alitaSpamSamples.chatId, ctx.chatId)).all();
    return replyCtx(ctx, rows.length
      ? `🛡️ ${rows.length} דוגמאות ספאם שמורות.`
      : '🛡️ אין דוגמאות ספאם. /spam בתגובה להודעת ספאם');
  }
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  if (kind === 'aispam') {
    const v = parseOnOff(args);
    if (v === null) {
      return replyCtx(ctx,
        `🤖 מסנן ספאם חכם מקומי: ${onOff(s.aispam)}\n` +
        'בכנות: אין כאן AI חיצוני — זה ניתוח מקומי של קישורים/תיוגים/חזרות/ביטויי ספאם.\n' +
        'שימוש: /aispam on/off');
    }
    s.aispam = v;
    await saveSettings(ctx.chatId, s);
    return replyCtx(ctx, `🤖 מסנן ספאם חכם מקומי: ${onOff(v)}`);
  }
  if (kind === 'spamdb') {
    const v = parseOnOff(args);
    if (v === null) {
      return replyCtx(ctx,
        `🛡️ בדיקת SpamDB (CAS + lols.bot) למצטרפים: ${onOff(s.spamdb)}\nשימוש: /spamdb on/off`);
    }
    s.spamdb = v;
    await saveSettings(ctx.chatId, s);
    return replyCtx(ctx, `🛡️ בדיקת SpamDB למצטרפים: ${onOff(v)}`);
  }
  if (kind === 'filter') {
    const parts = args.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const v = parseOnOff(parts[0]);
    if (v === null) {
      return replyCtx(ctx,
        `🛡️ מסנן דמיון לספאם: ${onOff(s.spamfilter.enabled)} (סף ${s.spamfilter.threshold}, פעולה ${ACTION_HE[s.spamfilter.action]})\n` +
        'שימוש: /spamfilter on/off [סף 0-1]');
    }
    s.spamfilter.enabled = v;
    const th = parseFloat(parts[1]);
    if (!Number.isNaN(th) && th > 0 && th <= 1) s.spamfilter.threshold = th;
    await saveSettings(ctx.chatId, s);
    return replyCtx(ctx, `🛡️ מסנן דמיון לספאם: ${onOff(v)} (סף ${s.spamfilter.threshold})`);
  }
  if (kind === 'forget') {
    const rows = await db.select().from(alitaSpamSamples)
      .where(eq(alitaSpamSamples.chatId, ctx.chatId)).all();
    for (const r of rows) await db.delete(alitaSpamSamples).where(eq(alitaSpamSamples.id, r.id)).run();
    return replyCtx(ctx, `✅ נמחקו ${rows.length} דוגמאות ספאם.`);
  }
  // kind === 'mark': /spam in reply to a spam message
  const target = ctx.msg.reply_to_message;
  if (!target?.text) return replyCtx(ctx, '↩️ הגב להודעת הספאם עם /spam');
  await touchSettings(ctx.chatId);
  await db.insert(alitaSpamSamples).values({
    id: token(12), chatId: ctx.chatId, content: target.text, created: now(),
  }).run();
  await tryApi(() => api.deleteMessage({
    chat_id: ctx.chatId, message_id: target.message_id,
  }));
  if (target.from && !target.from.is_bot) {
    await applyAction(ctx.chatId, target.from, s.spamfilter.action, {
      durationSec: 3600, reason: 'ספאם', byId: ctx.from.id,
    });
  }
  await replyCtx(ctx, '🛡️ סומן כספאם, ההודעה נמחקה והדוגמה נשמרה למסנן.');
}

async function spamDbCheck(userId) {
  try {
    const res = await fetch(`https://api.cas.chat/check?user_id=${userId}`);
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data?.ok && data?.result) return 'CAS';
    }
  } catch { /* allow on failure */ }
  try {
    const res = await fetch(`https://api.lols.bot/account?id=${userId}`);
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data?.banned) return 'lols.bot';
    }
  } catch { /* allow on failure */ }
  return null;
}

// ---------------------------------------------------------------- reports

async function notifyAdmins(chatId, text) {
  const admins = await tryApi(() => api.getChatAdministrators({ chat_id: chatId }));
  if (!admins?.length) {
    await sendTo(chatId, text).catch(() => {});
    return;
  }
  const tags = admins.filter((a) => !a.user.is_bot)
    .map((a) => mention(a.user.id, displayName(a.user))).join(' ');
  await sendTo(chatId, `${text}\n${tags}`, { parse_mode: 'HTML' }).catch(() => {});
}

async function doReport(ctx, targetMsg) {
  const s = await getSettings(ctx.chatId);
  if (!s.reports.enabled) return replyCtx(ctx, '🚨 דיווחים כבויים בקבוצה הזו.');
  if ((s.reports.blocked ?? []).includes(ctx.from.id)) {
    return replyCtx(ctx, '🚨 חסום לך לדווח בקבוצה הזו.');
  }
  const reported = targetMsg?.from;
  await notifyAdmins(ctx.chatId,
    `🚨 דיווח מ${esc(displayName(ctx.from))}` +
    (reported ? ` על ${esc(displayName(reported))}` : '') +
    (targetMsg?.text ? `:\n${esc(targetMsg.text.slice(0, 300))}` : ''));
  await logEvent(ctx.chatId, 'report',
    `🚨 ${displayName(ctx.from)} דיווח` +
    (reported ? ` על ${displayName(reported)} (${reported.id})` : ''));
  if (s.reports.automute && reported && !reported.is_bot) {
    const key = `reportCount:${ctx.chatId}:${reported.id}`;
    const count = await kv.incr(key, 1, { ttl: 86400 }).catch(() => 0);
    if (count >= 3) {
      await applyAction(ctx.chatId, reported, 'tmute', {
        durationSec: 3600, reason: 'דיווחים חוזרים',
      });
      await kv.delete(key).catch(() => {});
    }
  }
  await replyCtx(ctx, '🚨 הדיווח נשלח למנהלים.');
}

async function cmdReports(ctx, args) {
  const s = await getSettings(ctx.chatId);
  const parts = args.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!parts.length) {
    if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
    return replyCtx(ctx,
      `🚨 דיווחים: ${onOff(s.reports.enabled)} | השתקה אוטומטית: ${onOff(s.reports.automute)}\n` +
      'שימוש למנהל: /reports on/off, /reports automute on/off, /reports block (בתגובה)');
  }
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  if (parts[0] === 'automute') {
    const v = parseOnOff(parts[1]);
    if (v === null) return replyCtx(ctx, 'שימוש: /reports automute on/off');
    s.reports.automute = v;
  } else if (parts[0] === 'block' || parts[0] === 'unblock') {
    const t = await needTarget(ctx, args.replace(/^\S+\s*/, ''));
    if (!t) return;
    const blocked = new Set(s.reports.blocked ?? []);
    if (parts[0] === 'block') blocked.add(t.user.id);
    else blocked.delete(t.user.id);
    s.reports.blocked = [...blocked];
    await saveSettings(ctx.chatId, s);
    return replyCtx(ctx, parts[0] === 'block'
      ? `🚨 ${displayName(t.user)} חסום מלדווח.`
      : `🚨 ${displayName(t.user)} יכול לדווח שוב.`);
  } else {
    const v = parseOnOff(parts[0]);
    if (v === null) return replyCtx(ctx, 'שימוש: /reports on/off');
    s.reports.enabled = v;
  }
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx, `🚨 דיווחים: ${onOff(s.reports.enabled)} | השתקה אוטומטית: ${onOff(s.reports.automute)}`);
}

// ---------------------------------------------------------------- disabling

async function cmdDisable(ctx, args, enable = false) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const s = await getSettings(ctx.chatId);
  const names = args.trim().toLowerCase().split(/[\s,]+/).filter(Boolean)
    .map((n) => n.replace(/^\//, ''));
  if (!names.length) return replyCtx(ctx, `שימוש: /${enable ? 'enable' : 'disable'} <פקודה>`);
  const bad = names.filter((n) => !DISABLEABLE.includes(n));
  if (bad.length) {
    return replyCtx(ctx, '❌ אי אפשר להשבתית: ' + bad.join(', ') + '\nראה /disableable');
  }
  for (const n of names) {
    if (enable) delete s.disabled[n];
    else s.disabled[n] = true;
  }
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx, enable
    ? '✅ הופעל מחדש: ' + names.map((n) => '/' + n).join(', ')
    : '🚷 הושבת למי שאינו מנהל: ' + names.map((n) => '/' + n).join(', '));
}

// Returns true if the command is disabled for this (non-admin) sender.
export async function alitaCommandGate(message, cmdName) {
  const chat = message.chat;
  if (chat.type !== 'group' && chat.type !== 'supergroup') return false;
  const s = await loadSettings(chat.id);
  if (!s) return false;
  const name = String(cmdName).toLowerCase().replace(/^\//, '');
  if (lockMatches(message, 'command') && s.locks?.command) {
    if (await isAdmin(chat.id, message.from.id, { cacheIt: true })) return false;
    if (await isApproved(chat.id, message.from.id)) return false;
    await tryApi(() => api.deleteMessage({
      chat_id: chat.id, message_id: message.message_id,
    }));
    return true;
  }
  if (!s.disabled?.[name]) return false;
  if (await isAdmin(chat.id, message.from.id, { cacheIt: true })) return false;
  if (s.disabledDelete) {
    await tryApi(() => api.deleteMessage({
      chat_id: chat.id, message_id: message.message_id,
    }));
  } else {
    await sendTo(chat.id, `🚷 הפקודה /${name} מושבתת בקבוצה הזו.`).catch(() => {});
  }
  return true;
}

// ---------------------------------------------------------------- log channels

async function cmdLog(ctx, args, kind) {
  const s = await getSettings(ctx.chatId);
  if (kind === 'show') {
    if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
    return replyCtx(ctx, s.log.chatId
      ? `📋 ערוץ לוג: ${s.log.chatId}`
      : '📋 לא נקבע ערוץ לוג. /setlog <מזהה ערוץ> (הוסף אותי לערוץ כמנהל קודם)');
  }
  if (kind === 'categories') {
    if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
    return replyCtx(ctx, '📋 קטגוריות לוג:\n' + LOG_CATEGORIES.map((c) =>
      `• ${c}: ${s.log.categories?.[c] === false ? 'כבוי ❌' : 'פעיל ✅'}`).join('\n') +
      '\n/log <קטגוריה> / /nolog <קטגוריה>');
  }
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  if (kind === 'set') {
    const id = parseInt(args.trim(), 10);
    if (!id) return replyCtx(ctx, 'שימוש: /setlog <מזהה ערוץ/צ׳אט> (למשל -1001234567890)');
    s.log.chatId = id;
    await saveSettings(ctx.chatId, s);
    await sendTo(id, '📋 ערוץ הלוג חובר. כאן יופיעו פעולות הניהול.').catch(() => {});
    return replyCtx(ctx, `📋 ערוץ הלוג נקבע: ${id}`);
  }
  if (kind === 'unset') {
    s.log.chatId = null;
    await saveSettings(ctx.chatId, s);
    return replyCtx(ctx, '📋 הלוג בוטל.');
  }
  // log / nolog <category|all>
  const cat = args.trim().toLowerCase();
  if (cat !== 'all' && !LOG_CATEGORIES.includes(cat)) {
    return replyCtx(ctx, 'שימוש: /' + kind + ' <קטגוריה|all>\nקטגוריות: ' + LOG_CATEGORIES.join(', '));
  }
  const cats = cat === 'all' ? LOG_CATEGORIES : [cat];
  for (const c of cats) s.log.categories[c] = kind === 'log';
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx, kind === 'log'
    ? `📋 לוג הופעל: ${cat}`
    : `📋 לוג כובה: ${cat}`);
}

// ---------------------------------------------------------------- federations

function fedSettings(fed) {
  let parsed = {};
  try { parsed = JSON.parse(fed.json || '{}'); } catch { parsed = {}; }
  return deepMerge(
    { logChatId: null, quiet: false, reason: true, notif: true, subs: [] },
    parsed,
  );
}
async function saveFed(fed, settings) {
  await db.update(alitaFederations)
    .set({ json: JSON.stringify(settings), name: fed.name })
    .where(eq(alitaFederations.id, fed.id)).run();
}
async function getFed(id) {
  if (!id) return null;
  return db.select().from(alitaFederations)
    .where(eq(alitaFederations.id, String(id))).get();
}
async function chatFed(chatId) {
  const row = await db.select().from(alitaFedChats)
    .where(eq(alitaFedChats.id, chatId)).get();
  return row ? getFed(row.fedId) : null;
}
async function myFeds(userId) {
  return db.select().from(alitaFederations)
    .where(eq(alitaFederations.ownerId, userId)).all();
}
// Resolve which federation a command means: explicit id arg, else the
// group's fed, else (in PM) the user's only/owned fed.
async function resolveFed(ctx, args) {
  const first = args.trim().split(/\s+/)[0];
  if (first) {
    const fed = await getFed(first);
    if (fed) return { fed, rest: args.trim().slice(first.length).trim() };
  }
  if (isGroupCtx(ctx)) {
    const fed = await chatFed(ctx.chatId);
    if (fed) return { fed, rest: args.trim() };
  }
  const owned = await myFeds(ctx.from.id);
  if (owned.length === 1) return { fed: owned[0], rest: args.trim() };
  const adminRows = await db.select().from(alitaFedAdmins)
    .where(eq(alitaFedAdmins.userId, ctx.from.id)).all();
  if (adminRows.length === 1) {
    return { fed: await getFed(adminRows[0].fedId), rest: args.trim() };
  }
  return { fed: null, rest: args.trim() };
}
async function isFedAdmin(fed, userId) {
  if (!fed) return false;
  if (fed.ownerId === userId) return true;
  const row = await db.select().from(alitaFedAdmins)
    .where(eq(alitaFedAdmins.id, `${fed.id}:${userId}`)).get();
  return Boolean(row);
}
async function fedChats(fedId) {
  return db.select().from(alitaFedChats)
    .where(eq(alitaFedChats.fedId, fedId)).all();
}
// Chats where this fed's fbans are enforced: its own + feds subscribed to it.
async function fedEnforcementChats(fedId) {
  const own = await fedChats(fedId);
  const allFeds = await db.select().from(alitaFederations).all();
  const subFedIds = allFeds
    .filter((f) => (fedSettings(f).subs ?? []).includes(fedId))
    .map((f) => f.id);
  const chats = [...own];
  for (const id of subFedIds) chats.push(...await fedChats(id));
  return chats;
}
async function fedLog(fed, text) {
  const fs = fedSettings(fed);
  if (fs.logChatId) await sendTo(fs.logChatId, text).catch(() => {});
}

async function cmdFed(ctx, args, kind) {
  if (kind === 'new') {
    const name = args.trim();
    if (!name) return replyCtx(ctx, 'שימוש: /newfed <שם הפדרציה>');
    const id = token(10);
    await db.insert(alitaFederations).values({
      id, name, ownerId: ctx.from.id, json: '{}', created: now(),
    }).run();
    return replyCtx(ctx,
      `🌐 הפדרציה "${name}" נוצרה!\nמזהה: ${id}\n` +
      'צירוף קבוצה: /joinfed ' + id + ' (בתוך הקבוצה, כיוצר הקבוצה)');
  }
  if (kind === 'my') {
    const owned = await myFeds(ctx.from.id);
    const adminRows = await db.select().from(alitaFedAdmins)
      .where(eq(alitaFedAdmins.userId, ctx.from.id)).all();
    const lines = owned.map((f) => `👑 ${f.name} (${f.id})`);
    for (const r of adminRows) {
      const f = await getFed(r.fedId);
      if (f && f.ownerId !== ctx.from.id) lines.push(`🛡️ ${f.name} (${f.id})`);
    }
    return replyCtx(ctx, lines.length
      ? '🌐 הפדרציות שלך:\n' + lines.join('\n')
      : '🌐 אין לך פדרציות. /newfed <שם>');
  }
  if (kind === 'join' || kind === 'leave' || kind === 'chat') {
    if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
    if (kind === 'chat') {
      const fed = await chatFed(ctx.chatId);
      return replyCtx(ctx, fed
        ? `🌐 הקבוצה בפדרציה "${fed.name}" (${fed.id})`
        : '🌐 הקבוצה לא בפדרציה. /joinfed <מזהה>');
    }
    if (!(await requireAdmin(ctx, { needBotAdmin: false, ownerOnly: true }))) return;
    if (kind === 'leave') {
      await db.delete(alitaFedChats).where(eq(alitaFedChats.id, ctx.chatId)).run();
      return replyCtx(ctx, '🌐 הקבוצה עזבה את הפדרציה.');
    }
    const fed = await getFed(args.trim().split(/\s+/)[0]);
    if (!fed) return replyCtx(ctx, '❌ אין פדרציה כזו. בדוק את המזהה.');
    await touchSettings(ctx.chatId);
    await db.insert(alitaFedChats)
      .values({ id: ctx.chatId, fedId: fed.id, title: ctx.title })
      .onConflictDoUpdate({
        target: alitaFedChats.id, set: { fedId: fed.id, title: ctx.title },
      }).run();
    return replyCtx(ctx, `🌐 הקבוצה הצטרפה לפדרציה "${fed.name}". חסימות פדרציה ייאכפו כאן.`);
  }

  const { fed, rest } = await resolveFed(ctx, args);
  if (!fed) {
    return replyCtx(ctx, '🌐 לא מצאתי פדרציה. ציין מזהה, או הרץ בתוך קבוצה שמחוברת לפדרציה. /myfeds');
  }
  const fs = fedSettings(fed);
  const owner = fed.ownerId === ctx.from.id;
  const admin = await isFedAdmin(fed, ctx.from.id);

  switch (kind) {
    case 'info': {
      const chats = await fedChats(fed.id);
      const fbans = await db.select().from(alitaFbans)
        .where(eq(alitaFbans.fedId, fed.id)).all();
      return replyCtx(ctx,
        `🌐 פדרציה "${fed.name}"\nמזהה: ${fed.id}\nבעלים: ${fed.ownerId}\n` +
        `קבוצות: ${chats.length} | חסימות: ${fbans.length}\n` +
        `שקטה: ${onOff(fs.quiet)} | התראות: ${onOff(fs.notif)} | הצגת סיבה: ${onOff(fs.reason)}`);
    }
    case 'rename': {
      if (!owner) return replyCtx(ctx, '👑 רק בעל הפדרציה יכול לשנות שם.');
      if (!rest) return replyCtx(ctx, 'שימוש: /renamefed <שם חדש>');
      fed.name = rest;
      await saveFed(fed, fs);
      return replyCtx(ctx, `🌐 שם הפדרציה שונה ל"${rest}".`);
    }
    case 'del': {
      if (!owner) return replyCtx(ctx, '👑 רק בעל הפדרציה יכול למחוק אותה.');
      const chats = await fedChats(fed.id);
      for (const c of chats) await db.delete(alitaFedChats).where(eq(alitaFedChats.id, c.id)).run();
      const fbans = await db.select().from(alitaFbans).where(eq(alitaFbans.fedId, fed.id)).all();
      for (const b of fbans) await db.delete(alitaFbans).where(eq(alitaFbans.id, b.id)).run();
      await db.delete(alitaFederations).where(eq(alitaFederations.id, fed.id)).run();
      return replyCtx(ctx, `🌐 הפדרציה "${fed.name}" נמחקה.`);
    }
    case 'admins': {
      const rows = await db.select().from(alitaFedAdmins)
        .where(eq(alitaFedAdmins.fedId, fed.id)).all();
      return replyCtx(ctx,
        `🌐 מנהלי "${fed.name}":\n👑 בעלים: ${fed.ownerId}\n` +
        rows.map((r) => `🛡️ ${r.name ?? r.userId} (${r.userId})`).join('\n'));
    }
    case 'promote': case 'demote': {
      if (!owner) return replyCtx(ctx, '👑 רק בעל הפדרציה ממנה מנהלים.');
      const t = await needTarget(ctx, rest);
      if (!t) return;
      const id = `${fed.id}:${t.user.id}`;
      if (kind === 'promote') {
        await db.insert(alitaFedAdmins)
          .values({ id, fedId: fed.id, userId: t.user.id, name: displayName(t.user) })
          .onConflictDoNothing().run();
        return replyCtx(ctx, `🛡️ ${displayName(t.user)} מנהל בפדרציה "${fed.name}".`);
      }
      await db.delete(alitaFedAdmins).where(eq(alitaFedAdmins.id, id)).run();
      return replyCtx(ctx, `⬇️ ${displayName(t.user)} כבר לא מנהל פדרציה.`);
    }
    case 'demoteme': {
      await db.delete(alitaFedAdmins)
        .where(eq(alitaFedAdmins.id, `${fed.id}:${ctx.from.id}`)).run();
      return replyCtx(ctx, '⬇️ הורדת את עצמך ממנהלי הפדרציה.');
    }
    case 'fban': case 'unfban': {
      if (!admin) return replyCtx(ctx, '🛡️ רק מנהלי הפדרציה יכולים לחסום בה.');
      const t = await needTarget(ctx, rest);
      if (!t) return;
      const reason = t.rest.trim();
      const chats = await fedEnforcementChats(fed.id);
      if (kind === 'fban') {
        await db.insert(alitaFbans)
          .values({
            id: `${fed.id}:${t.user.id}`, fedId: fed.id, userId: t.user.id,
            reason, byId: ctx.from.id, created: now(),
          })
          .onConflictDoUpdate({
            target: alitaFbans.id, set: { reason, byId: ctx.from.id },
          }).run();
        let banned = 0;
        for (const c of chats) {
          const ok = await tryApi(() => api.banChatMember({
            chat_id: c.id, user_id: t.user.id,
          }));
          if (ok !== null) banned++;
          if (fs.notif && !fs.quiet) {
            await sendTo(c.id,
              `🌐 ${displayName(t.user)} נחסם בפדרציה "${fed.name}"` +
              (fs.reason && reason ? `\nסיבה: ${reason}` : '')).catch(() => {});
          }
        }
        await fedLog(fed, `🌐 fban: ${displayName(t.user)} (${t.user.id})` +
          (reason ? ` — ${reason}` : ''));
        return replyCtx(ctx,
          `🌐 ${displayName(t.user)} נחסם בפדרציה "${fed.name}" (${banned} קבוצות)` +
          (reason ? `\nסיבה: ${reason}` : ''));
      }
      await db.delete(alitaFbans)
        .where(eq(alitaFbans.id, `${fed.id}:${t.user.id}`)).run();
      for (const c of chats) {
        await tryApi(() => api.unbanChatMember({
          chat_id: c.id, user_id: t.user.id, only_if_banned: true,
        }));
      }
      await fedLog(fed, `🌐 unfban: ${displayName(t.user)} (${t.user.id})`);
      return replyCtx(ctx, `🌐 החסימה של ${displayName(t.user)} בפדרציה "${fed.name}" הוסרה.`);
    }
    case 'stat': {
      const t = await needTarget(ctx, rest);
      if (!t) return;
      const rows = await db.select().from(alitaFbans)
        .where(eq(alitaFbans.userId, t.user.id)).all();
      if (!rows.length) return replyCtx(ctx, `🌐 ${displayName(t.user)} לא חסום באף פדרציה.`);
      const lines = [];
      for (const r of rows) {
        const f = await getFed(r.fedId);
        lines.push(`• "${f?.name ?? r.fedId}"${r.reason ? ' — ' + r.reason : ''}`);
      }
      return replyCtx(ctx, `🌐 ${displayName(t.user)} חסום ב:\n` + lines.join('\n'));
    }
    case 'reason': case 'notif': case 'quiet': {
      if (!owner) return replyCtx(ctx, '👑 רק בעל הפדרציה משנה הגדרות.');
      const key = kind === 'reason' ? 'reason' : kind === 'notif' ? 'notif' : 'quiet';
      const v = parseOnOff(rest);
      if (v === null) return replyCtx(ctx, `🌐 ${kind}: ${onOff(fs[key])}\nשימוש: on/off`);
      fs[key] = v;
      await saveFed(fed, fs);
      return replyCtx(ctx, `🌐 ${kind === 'quiet' ? 'פדרציה שקטה' : kind}: ${onOff(v)}`);
    }
    case 'sub': case 'unsub': case 'subs': {
      if (kind === 'subs') {
        return replyCtx(ctx, (fs.subs ?? []).length
          ? '🌐 מנויה לחסימות של:\n' + fs.subs.map((id) => '• ' + id).join('\n')
          : '🌐 לא מנויה לאף פדרציה. /subfed <מזהה>');
      }
      if (!owner) return replyCtx(ctx, '👑 רק בעל הפדרציה מנהל מנויים.');
      const targetId = rest.trim().split(/\s+/)[0];
      const target = await getFed(targetId);
      if (!target) return replyCtx(ctx, '❌ אין פדרציה כזו.');
      const subs = new Set(fs.subs ?? []);
      if (kind === 'sub') subs.add(targetId);
      else subs.delete(targetId);
      fs.subs = [...subs];
      await saveFed(fed, fs);
      return replyCtx(ctx, kind === 'sub'
        ? `🌐 "${fed.name}" מנויה עכשיו לחסימות של "${target.name}".`
        : `🌐 המנוי ל"${target.name}" בוטל.`);
    }
    case 'fbanlist': {
      const rows = await db.select().from(alitaFbans)
        .where(eq(alitaFbans.fedId, fed.id)).all();
      const payload = JSON.stringify(rows.map((r) => ({
        user_id: r.userId, reason: r.reason,
      })), null, 2);
      await api.sendDocument({
        chat_id: ctx.replyChatId,
        document: new InputFile(
          new TextEncoder().encode(payload), 'fbans.json',
          { type: 'application/json' }),
        caption: `🌐 ${rows.length} חסימות פדרציה "${fed.name}"`,
      });
      return;
    }
    case 'importfbans': {
      if (!admin) return replyCtx(ctx, '🛡️ רק מנהלי הפדרציה מייבאים חסימות.');
      const doc = ctx.msg.reply_to_message?.document;
      if (!doc) return replyCtx(ctx, '↩️ הגב לקובץ fbans (JSON או שורות "מזהה סיבה") עם /importfbans');
      let text;
      try {
        const bytes = await api.getFileContent(doc.file_id);
        text = new TextDecoder().decode(bytes);
      } catch {
        return replyCtx(ctx, '❌ לא הצלחתי לקרוא את הקובץ (עד 20MB).');
      }
      let entries = [];
      try {
        const parsed = JSON.parse(text);
        entries = (Array.isArray(parsed) ? parsed : []).map((e) => ({
          userId: e.user_id ?? e.userId ?? e.id, reason: e.reason ?? '',
        }));
      } catch {
        entries = text.split('\n').map((line) => {
          const m = line.trim().match(/^(\d+)\s*(.*)$/);
          return m ? { userId: parseInt(m[1], 10), reason: m[2] } : null;
        }).filter(Boolean);
      }
      let imported = 0;
      for (const e of entries) {
        if (!e.userId) continue;
        await db.insert(alitaFbans)
          .values({
            id: `${fed.id}:${e.userId}`, fedId: fed.id,
            userId: Number(e.userId), reason: e.reason ?? '',
            byId: ctx.from.id, created: now(),
          })
          .onConflictDoNothing().run();
        imported++;
      }
      return replyCtx(ctx, `🌐 יובאו ${imported} חסימות לפדרציה "${fed.name}".`);
    }
    case 'setlog': {
      if (!owner) return replyCtx(ctx, '👑 רק בעל הפדרציה קובע לוג.');
      const id = parseInt(rest.trim(), 10);
      if (!id) return replyCtx(ctx, 'שימוש: /setfedlog <מזהה צ׳אט>');
      fs.logChatId = id;
      await saveFed(fed, fs);
      return replyCtx(ctx, `📋 לוג הפדרציה נקבע: ${id}`);
    }
    case 'unsetlog': {
      if (!owner) return replyCtx(ctx, '👑 רק בעל הפדרציה.');
      fs.logChatId = null;
      await saveFed(fed, fs);
      return replyCtx(ctx, '📋 לוג הפדרציה בוטל.');
    }
    default:
      return replyCtx(ctx, '🌐 פקודת פדרציה לא מוכרת. /help federations');
  }
}

// Is this user fban'd in a fed that covers this chat (own or subscribed)?
async function fedBanFor(chatId, userId) {
  const fed = await chatFed(chatId);
  if (!fed) return null;
  const fedIds = [fed.id, ...(fedSettings(fed).subs ?? [])];
  for (const id of fedIds) {
    const row = await db.select().from(alitaFbans)
      .where(eq(alitaFbans.id, `${id}:${userId}`)).get();
    if (row) return { fed, row };
  }
  return null;
}

// ---------------------------------------------------------------- connections

async function cmdConnect(ctx, args) {
  if (ctx.msg.chat.type !== 'private') {
    return replyCtx(ctx, '🔗 /connect עובד מהצ׳אט הפרטי עם הבוט.');
  }
  const arg = args.trim();
  if (!arg) return replyCtx(ctx, 'שימוש: /connect <מזהה קבוצה או @שם־משתמש>');
  let group = null;
  if (/^-?\d+$/.test(arg)) {
    group = await db.select().from(groups).where(eq(groups.id, parseInt(arg, 10))).get();
  } else {
    const uname = arg.replace(/^@/, '').toLowerCase();
    const all = await db.select().from(groups).all();
    group = all.find((g) => (g.title ?? '').toLowerCase() === uname) ?? null;
    if (!group) {
      const chat = await tryApi(() => api.getChat({ chat_id: '@' + uname }));
      if (chat?.id) group = { id: chat.id, title: chat.title };
    }
  }
  if (!group) return replyCtx(ctx, '❌ לא מכיר קבוצה כזו. הוסף אותי לקבוצה ושלח שם הודעה קודם.');
  const status = await memberStatus(group.id, ctx.from.id);
  if (status === 'left' || status === 'kicked') {
    return replyCtx(ctx, '⛔ אתה לא חבר בקבוצה הזו.');
  }
  const s = await getSettings(group.id);
  if (!s.allowConnect && !isAdminStatus(status)) {
    return replyCtx(ctx, '⛔ החיבורים כבויים בקבוצה הזו למי שאינו מנהל.');
  }
  await db.insert(alitaConnections)
    .values({ id: ctx.from.id, chatId: group.id, title: group.title ?? null })
    .onConflictDoUpdate({
      target: alitaConnections.id,
      set: { chatId: group.id, title: group.title ?? null },
    }).run();
  await replyCtx(ctx,
    `🔗 מחובר לקבוצה "${group.title ?? group.id}".\n` +
    'עכשיו פקודות ניהול של אליטה מהפרטי יפעלו על הקבוצה הזו. /disconnect לניתוק.');
}

async function cmdConnection(ctx, kind) {
  const row = await db.select().from(alitaConnections)
    .where(eq(alitaConnections.id, ctx.from.id)).get();
  if (kind === 'disconnect') {
    await db.delete(alitaConnections).where(eq(alitaConnections.id, ctx.from.id)).run();
    return replyCtx(ctx, '🔗 נותקת מהקבוצה.');
  }
  if (kind === 'reconnect') {
    if (!row) return replyCtx(ctx, '🔗 אין חיבור קודם. /connect <קבוצה>');
    const status = await memberStatus(row.chatId, ctx.from.id);
    if (status === 'left' || status === 'kicked') {
      return replyCtx(ctx, '⛔ אתה כבר לא חבר בקבוצה המחוברת.');
    }
    return replyCtx(ctx, `🔗 מחובר מחדש ל"${row.title ?? row.chatId}".`);
  }
  await replyCtx(ctx, row
    ? `🔗 מחובר לקבוצה "${row.title ?? row.chatId}" (${row.chatId})`
    : '🔗 לא מחובר לאף קבוצה. /connect <מזהה קבוצה>');
}

async function settingsSummary(chatId, title) {
  const s = await getSettings(chatId);
  const locks = Object.keys(s.locks ?? {});
  return (
    `⚙️ הגדרות ${title ?? chatId}:\n` +
    `👋 ברכה: ${onOff(s.welcome.enabled)} | עזיבה: ${onOff(s.goodbye.enabled)}\n` +
    `🔒 נעילות: ${locks.length ? locks.join(', ') : 'אין'} | 🌙 לילה: ${onOff(s.nightmode.enabled)}\n` +
    `🌊 הצפה: ${s.flood.limit || 'כבוי'} | ⛔ רשימה שחורה: ${ACTION_HE[s.blacklistAction]}\n` +
    `⚠️ אזהרות: ${s.warn.limit} → ${ACTION_HE[s.warn.mode]}\n` +
    `🧩 קאפצ׳ה: ${onOff(s.captcha.enabled)} | 🛡️ אנטי־רייד: ${onOff(s.antiraid.enabled)}\n` +
    `🤖 ספאם חכם: ${onOff(s.aispam)} | SpamDB: ${onOff(s.spamdb)} | מסנן דמיון: ${onOff(s.spamfilter.enabled)}\n` +
    `📜 חוקים: ${s.rules ? 'יש' : 'אין'} | 📋 לוג: ${s.log.chatId ?? 'אין'}\n` +
    `🔗 חיבורים: ${onOff(s.allowConnect)} | 🕐 ${s.timezone}`
  );
}

// ---------------------------------------------------------------- backup

const BACKUP_MODULES = [
  'settings', 'notes', 'filters', 'blacklist', 'reactions', 'approvals',
  'rules', 'locks', 'warns',
];

async function exportGroup(chatId, modules) {
  const s = await getSettings(chatId);
  const data = { version: 1, chatId, exportedAt: now() };
  const want = (m) => !modules.length || modules.includes(m);
  if (want('settings') || want('locks') || want('rules')) data.settings = s;
  if (want('notes')) {
    data.notes = (await db.select().from(alitaNotes)
      .where(eq(alitaNotes.chatId, chatId)).all())
      .map((n) => ({ name: n.name, content: n.content, fileId: n.fileId, fileType: n.fileType }));
  }
  if (want('filters')) {
    data.filters = (await db.select().from(alitaFilters)
      .where(eq(alitaFilters.chatId, chatId)).all())
      .map((f) => ({ keyword: f.keyword, content: f.content }));
  }
  if (want('blacklist')) {
    data.blacklist = (await db.select().from(alitaBlacklist)
      .where(eq(alitaBlacklist.chatId, chatId)).all()).map((b) => b.word);
  }
  if (want('reactions')) {
    data.reactions = (await db.select().from(alitaReactions)
      .where(eq(alitaReactions.chatId, chatId)).all())
      .map((r) => ({ keyword: r.keyword, emoji: r.emoji }));
  }
  if (want('approvals')) {
    data.approvals = (await db.select().from(alitaApprovals)
      .where(eq(alitaApprovals.chatId, chatId)).all())
      .map((a) => ({ userId: a.userId, name: a.name }));
  }
  if (want('warns')) {
    data.warns = (await db.select().from(warnings)
      .where(eq(warnings.groupId, chatId)).all())
      .map((w) => ({ userId: w.userId, count: w.count }));
  }
  return data;
}

async function importGroup(chatId, data, modules) {
  const want = (m) => !modules.length || modules.includes(m);
  if (data.settings && (want('settings') || want('locks') || want('rules'))) {
    const s = deepMerge(defaultSettings(), data.settings);
    if (!want('settings')) {
      const cur = await getSettings(chatId);
      if (want('locks')) cur.locks = s.locks;
      if (want('rules')) { cur.rules = s.rules; cur.privateRules = s.privateRules; }
      await saveSettings(chatId, cur);
    } else {
      await saveSettings(chatId, s);
    }
  } else {
    await touchSettings(chatId);
  }
  if (want('notes') && Array.isArray(data.notes)) {
    for (const n of data.notes) {
      await db.insert(alitaNotes)
        .values({
          id: `${chatId}:${n.name}`, chatId, name: n.name,
          content: n.content ?? '', fileId: n.fileId ?? null,
          fileType: n.fileType ?? null,
        })
        .onConflictDoUpdate({
          target: alitaNotes.id,
          set: { content: n.content ?? '', fileId: n.fileId ?? null, fileType: n.fileType ?? null },
        }).run();
    }
  }
  if (want('filters') && Array.isArray(data.filters)) {
    for (const f of data.filters) {
      await db.insert(alitaFilters)
        .values({ id: `${chatId}:${f.keyword}`, chatId, keyword: f.keyword, content: f.content ?? '' })
        .onConflictDoUpdate({ target: alitaFilters.id, set: { content: f.content ?? '' } }).run();
    }
  }
  if (want('blacklist') && Array.isArray(data.blacklist)) {
    for (const word of data.blacklist) {
      await db.insert(alitaBlacklist)
        .values({ id: `${chatId}:${word}`, chatId, word })
        .onConflictDoNothing().run();
    }
  }
  if (want('reactions') && Array.isArray(data.reactions)) {
    for (const r of data.reactions) {
      await db.insert(alitaReactions)
        .values({ id: `${chatId}:${r.keyword}`, chatId, keyword: r.keyword, emoji: r.emoji })
        .onConflictDoUpdate({ target: alitaReactions.id, set: { emoji: r.emoji } }).run();
    }
  }
  if (want('approvals') && Array.isArray(data.approvals)) {
    for (const a of data.approvals) {
      await db.insert(alitaApprovals)
        .values({ id: `${chatId}:${a.userId}`, chatId, userId: a.userId, name: a.name ?? null })
        .onConflictDoNothing().run();
    }
  }
  if (want('warns') && Array.isArray(data.warns)) {
    for (const w of data.warns) {
      await db.insert(warnings)
        .values({ id: `${chatId}:${w.userId}`, groupId: chatId, userId: w.userId, count: w.count })
        .onConflictDoUpdate({ target: warnings.id, set: { count: w.count } }).run();
    }
  }
}

async function resetGroup(chatId, modules) {
  const want = (m) => !modules.length || modules.includes(m);
  if (want('settings') || want('locks') || want('rules')) {
    if (!modules.length || want('settings')) {
      await saveSettings(chatId, defaultSettings());
    } else {
      const s = await getSettings(chatId);
      if (want('locks')) s.locks = {};
      if (want('rules')) { s.rules = null; s.rulesBtn = null; }
      await saveSettings(chatId, s);
    }
  }
  const clearTable = async (table, col) => {
    const rows = await db.select().from(table).where(eq(col, chatId)).all();
    for (const r of rows) await db.delete(table).where(eq(table.id, r.id)).run();
  };
  if (want('notes')) await clearTable(alitaNotes, alitaNotes.chatId);
  if (want('filters')) await clearTable(alitaFilters, alitaFilters.chatId);
  if (want('blacklist')) await clearTable(alitaBlacklist, alitaBlacklist.chatId);
  if (want('reactions')) await clearTable(alitaReactions, alitaReactions.chatId);
  if (want('approvals')) await clearTable(alitaApprovals, alitaApprovals.chatId);
  if (want('warns')) await clearTable(warnings, warnings.groupId);
}

function parseModules(args) {
  return args.trim().toLowerCase().split(/[\s,]+/).filter(Boolean)
    .filter((m) => BACKUP_MODULES.includes(m));
}

async function cmdExport(ctx, args) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const modules = parseModules(args);
  const data = await exportGroup(ctx.chatId, modules);
  await api.sendDocument({
    chat_id: ctx.replyChatId,
    document: new InputFile(
      new TextEncoder().encode(JSON.stringify(data, null, 2)),
      'alita-backup.json', { type: 'application/json' }),
    caption: '💾 גיבוי הגדרות הקבוצה' +
      (modules.length ? ` (${modules.join(', ')})` : '') +
      '\nשחזור: /import בתגובה לקובץ',
  });
}

async function cmdImport(ctx, args) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false, ownerOnly: true }))) return;
  const doc = ctx.msg.reply_to_message?.document;
  if (!doc) return replyCtx(ctx, '↩️ הגב לקובץ הגיבוי (alita-backup.json) עם /import');
  let data;
  try {
    const bytes = await api.getFileContent(doc.file_id);
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return replyCtx(ctx, '❌ לא הצלחתי לקרוא את הקובץ. זה גיבוי תקין של הבוט?');
  }
  if (data.version !== 1) return replyCtx(ctx, '❌ גרסת גיבוי לא נתמכת.');
  const modules = parseModules(args);
  const key = token(10);
  await kv.set(`alitaImport:${key}`,
    { chatId: ctx.chatId, data, modules, by: ctx.from.id }, { ttl: 600 });
  await replyCtx(ctx,
    '💾 לייבא את הגיבוי לקבוצה הזו? זה יחליף הגדרות קיימות' +
    (modules.length ? ` (${modules.join(', ')})` : '') + '.',
    {
      reply_markup: {
        inline_keyboard: [[
          { text: '✅ כן, ייבא', callback_data: `alita:import:${key}` },
          { text: '❌ ביטול', callback_data: 'alita:cancel' },
        ]],
      },
    });
}

async function cmdReset(ctx, args) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false, ownerOnly: true }))) return;
  const modules = parseModules(args);
  const key = token(10);
  await kv.set(`alitaReset:${key}`,
    { chatId: ctx.chatId, modules, by: ctx.from.id }, { ttl: 600 });
  await replyCtx(ctx,
    '⚠️ לאפס את הגדרות אליטה בקבוצה' +
    (modules.length ? ` (${modules.join(', ')})` : ' (הכל)') + '? אי אפשר לבטל.',
    {
      reply_markup: {
        inline_keyboard: [[
          { text: '✅ כן, אפס', callback_data: `alita:reset:${key}` },
          { text: '❌ ביטול', callback_data: 'alita:cancel' },
        ]],
      },
    });
}

// ---------------------------------------------------------------- recurring & digest

async function cmdRecurring(ctx, args) {
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const parts = args.trim().split(/\s+/).filter(Boolean);
  const sub = (parts[0] ?? 'list').toLowerCase();
  if (sub === 'list') {
    const rows = (await db.select().from(alitaRecurring)
      .where(eq(alitaRecurring.chatId, ctx.chatId)).all())
      .filter((r) => r.active);
    return replyCtx(ctx, rows.length
      ? '⏰ הודעות מתוזמנות:\n' + rows.map((r) =>
        `• ${r.id} — כל ${fmtDuration(r.intervalSec)}: ${r.content.slice(0, 60)}`).join('\n')
      : '⏰ אין הודעות מתוזמנות.\nשימוש: /recurring add 1d <טקסט>');
  }
  if (sub === 'add') {
    const interval = parseDuration(parts[1]);
    const content = args.trim().split(/\s+/).slice(2).join(' ');
    if (!interval || interval < 60 || !content) {
      return replyCtx(ctx, 'שימוש: /recurring add <מרווח> <טקסט>\nלמשל: /recurring add 1d בוקר טוב קבוצה!');
    }
    const id = token(6);
    await db.insert(alitaRecurring).values({
      id, chatId: ctx.chatId, content, intervalSec: interval,
      nextRun: now() + interval, active: 1,
    }).run();
    await enqueueSafe('recurringTick', { id }, Math.min(interval, 86400));
    return replyCtx(ctx, `⏰ נוסף (${id}): כל ${fmtDuration(interval)} — "${content.slice(0, 60)}"`);
  }
  if (sub === 'del' || sub === 'remove' || sub === 'stop') {
    const id = parts[1];
    if (!id) return replyCtx(ctx, 'שימוש: /recurring del <מזהה>');
    await db.delete(alitaRecurring).where(eq(alitaRecurring.id, id)).run();
    return replyCtx(ctx, `⏰ ההודעה המתוזמנת ${id} נמחקה.`);
  }
  return replyCtx(ctx, 'שימוש: /recurring add <מרווח> <טקסט> | /recurring list | /recurring del <מזהה>');
}

export async function handleRecurringTick(input) {
  const id = input?.id;
  if (!id) return;
  const row = await db.select().from(alitaRecurring)
    .where(eq(alitaRecurring.id, id)).get();
  if (!row || !row.active) return;
  if (row.nextRun > now() + 30) {
    // Woken early (hourly sweep also handles it) — re-arm.
    await enqueueSafe('recurringTick', { id },
      Math.min(row.nextRun - now(), 86400));
    return;
  }
  await db.update(alitaRecurring)
    .set({ nextRun: now() + row.intervalSec })
    .where(eq(alitaRecurring.id, id)).run();
  await sendTo(row.chatId, row.content).catch(() => {});
  await enqueueSafe('recurringTick', { id }, Math.min(row.intervalSec, 86400));
}

async function digestText(chatId) {
  const group = await db.select().from(groups).where(eq(groups.id, chatId)).get();
  const memberRows = await db.select().from(members)
    .where(eq(members.groupId, chatId)).all();
  const weekAgo = now() - 7 * 86400;
  const logs = (await db.select().from(alitaBanLog)
    .where(eq(alitaBanLog.chatId, chatId)).all())
    .filter((r) => r.created >= weekAgo);
  const count = (a) => logs.filter((r) => r.action === a).length;
  return (
    `📰 סיכום שבועי — ${group?.title ?? 'הקבוצה'}\n` +
    `💬 הודעות שהבוט ראה (סה״כ): ${group?.msgs ?? 0}\n` +
    `👥 חברים פעילים שנראו: ${memberRows.length}\n` +
    `⚠️ אזהרות השבוע: ${count('warn')} | 🔇 השתקות: ${count('mute') + count('tmute')}\n` +
    `👢 הרחקות: ${count('kick')} | 🚫 חסימות: ${count('ban') + count('tban')}`
  );
}

async function cmdDigest(ctx, args) {
  const s = await getSettings(ctx.chatId);
  const arg = args.trim().toLowerCase();
  if (arg === 'now') {
    if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
    return replyCtx(ctx, await digestText(ctx.chatId));
  }
  if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
  const v = parseOnOff(arg);
  if (v === null) {
    return replyCtx(ctx,
      `📰 סיכום שבועי: ${onOff(s.digest.enabled)} (יום שני בבוקר, שעון הקבוצה)\n` +
      'שימוש: /digest on/off, /digest now');
  }
  s.digest.enabled = v;
  await saveSettings(ctx.chatId, s);
  await replyCtx(ctx, `📰 סיכום שבועי: ${onOff(v)}`);
}

// ---------------------------------------------------------------- dev module

async function isTeam(userId) {
  if (BOT_OWNER_ID !== null && userId === BOT_OWNER_ID) return 'owner';
  const row = await db.select().from(alitaTeam)
    .where(eq(alitaTeam.id, userId)).get();
  return row?.role ?? null;
}

async function cmdDev(ctx, args, kind) {
  if (BOT_OWNER_ID === null) {
    return replyCtx(ctx,
      '👨‍💻 מודול המפתחים לא מוגדר: בעל הבוט לא נקבע בקוד (BOT_OWNER_ID).\n' +
      'אף אחד לא יכול לתפוס בעלות — צריך לקבוע את המזהה בקוד ולפרוס מחדש.');
  }
  const role = await isTeam(ctx.from.id);
  if (!role) return replyCtx(ctx, '⛔ הפקודה הזו לצוות הבוט בלבד.');
  if (kind === 'teamusers') {
    const rows = await db.select().from(alitaTeam).all();
    return replyCtx(ctx, '👨‍💻 צוות הבוט:\n👑 בעלים: ' + BOT_OWNER_ID + '\n' +
      rows.map((r) => `• ${r.role}: ${r.name ?? r.userId} (${r.id})`).join('\n'));
  }
  if (kind === 'chatlist') {
    const rows = await db.select().from(groups).all();
    return replyCtx(ctx, `👥 ${rows.length} קבוצות:\n` +
      rows.slice(0, 50).map((g) => `• ${g.title ?? ''} (${g.id})`).join('\n'));
  }
  if (kind === 'chatinfo') {
    const id = parseInt(args.trim(), 10) || ctx.chatId;
    const g = await db.select().from(groups).where(eq(groups.id, id)).get();
    return replyCtx(ctx, g
      ? `ℹ️ ${g.title ?? ''} (${g.id})\nהודעות: ${g.msgs}`
      : '❌ לא מכיר את הצ׳אט הזה.');
  }
  if (kind === 'leavechat') {
    const id = parseInt(args.trim(), 10) || ctx.chatId;
    await tryApi(() => api.leaveChat({ chat_id: id }));
    return replyCtx(ctx, `👋 יצאתי מ־${id}.`);
  }
  // adddev/addsudo/remdev/remsudo — owner only
  if (role !== 'owner') return replyCtx(ctx, '👑 רק בעל הבוט מנהל את הצוות.');
  const t = await needTarget(ctx, args);
  if (!t) return;
  if (kind.startsWith('add')) {
    const newRole = kind === 'adddev' ? 'dev' : 'sudo';
    await db.insert(alitaTeam)
      .values({ id: t.user.id, role: newRole, name: displayName(t.user) })
      .onConflictDoUpdate({ target: alitaTeam.id, set: { role: newRole } }).run();
    return replyCtx(ctx, `👨‍💻 ${displayName(t.user)} נוסף כ־${newRole}.`);
  }
  await db.delete(alitaTeam).where(eq(alitaTeam.id, t.user.id)).run();
  return replyCtx(ctx, `👨‍💻 ${displayName(t.user)} הוסר מהצוות.`);
}

// ---------------------------------------------------------------- misc

async function fetchJsonSafe(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'AlitaServerless/1.0' },
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

async function cmdMisc(ctx, args, kind) {
  switch (kind) {
    case 'info': {
      const { user } = await resolveTarget(ctx, args);
      const target = user ?? ctx.from;
      const row = await db.select().from(users).where(eq(users.id, target.id)).get();
      let status = '';
      if (isGroupCtx(ctx)) {
        status = '\n🛡️ סטטוס בקבוצה: ' + await memberStatus(ctx.chatId, target.id);
        const w = await db.select().from(warnings)
          .where(eq(warnings.id, `${ctx.chatId}:${target.id}`)).get();
        status += `\n⚠️ אזהרות: ${w?.count ?? 0}`;
        if (await isApproved(ctx.chatId, target.id)) status += '\n✅ מאושר';
      }
      return replyCtx(ctx,
        `👤 ${displayName(target)}\n🆔 ${target.id}` +
        (target.username ? `\n🔗 @${target.username}` : '') +
        `\n💬 הודעות שהבוט ראה: ${row?.msgs ?? 0}` + status);
    }
    case 'stat': {
      if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
      const group = await db.select().from(groups)
        .where(eq(groups.id, ctx.chatId)).get();
      let count = '?';
      try { count = await api.getChatMemberCount({ chat_id: ctx.chatId }); } catch { /* ? */ }
      const memberRows = await db.select().from(members)
        .where(eq(members.groupId, ctx.chatId)).all();
      return replyCtx(ctx,
        `📊 ${group?.title ?? ctx.title ?? 'הקבוצה'}\n👥 חברים: ${count}\n` +
        `👀 חברים שנראו מדברים: ${memberRows.length}\n💬 הודעות: ${group?.msgs ?? 0}`);
    }
    case 'tell': {
      const t = await needTarget(ctx, args);
      if (!t) return;
      const text = t.rest.trim();
      if (!text) return replyCtx(ctx, 'שימוש: /tell @משתמש <טקסט>');
      try {
        await sendTo(t.user.id, `💬 הודעה מ${displayName(ctx.from)}:\n${text}`);
        return replyCtx(ctx, `✅ ההודעה נשלחה ל${displayName(t.user)} בפרטי.`);
      } catch {
        return replyCtx(ctx, '❌ לא הצלחתי לשלוח בפרטי (אולי הוא לא פתח צ׳אט עם הבוט).');
      }
    }
    case 'removebotkeyboard':
      return sendTo(ctx.replyChatId, '⌨️ המקלדת הוסרה.',
        { reply_markup: { remove_keyboard: true } });
    case 'stickerid': {
      const sticker = ctx.msg.reply_to_message?.sticker;
      if (!sticker) return replyCtx(ctx, '↩️ הגב לסטיקר עם /stickerid');
      return replyCtx(ctx, `🎭 מזהה הסטיקר:\n${sticker.file_id}` +
        (sticker.set_name ? `\nחבילה: ${sticker.set_name}` : ''));
    }
    case 'zombies': {
      if (!(await requireAdmin(ctx))) return;
      const rows = await db.select().from(members)
        .where(eq(members.groupId, ctx.chatId)).limit(50).all();
      let kicked = 0;
      let checked = 0;
      for (const r of rows) {
        const m = await tryApi(() => api.getChatMember({
          chat_id: ctx.chatId, user_id: r.userId,
        }));
        checked++;
        const deleted = m?.user?.is_deleted || m?.status === 'left' && m?.user?.first_name === '';
        if (deleted) {
          await applyAction(ctx.chatId, { id: r.userId }, 'kick', { reason: 'חשבון מחוק' });
          kicked++;
        }
      }
      return replyCtx(ctx,
        `🧟 בדקתי ${checked} חברים שנראו, הורחקו ${kicked} חשבונות מחוקים.`);
    }
    case 'github': {
      const repo = args.trim().replace(/^https?:\/\/github\.com\//, '');
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
        return replyCtx(ctx, 'שימוש: /github owner/repo');
      }
      try {
        const d = await fetchJsonSafe(`https://api.github.com/repos/${repo}`);
        return replyCtx(ctx,
          `🐙 ${d.full_name}\n${d.description ?? ''}\n` +
          `⭐ ${d.stargazers_count} | 🍴 ${d.forks_count} | 🐛 ${d.open_issues_count} issues\n` +
          `שפה: ${d.language ?? '-'} | עודכן: ${(d.updated_at ?? '').slice(0, 10)}\n${d.html_url}`);
      } catch {
        return replyCtx(ctx, '❌ לא מצאתי את הריפו הזה.');
      }
    }
    case 'wiki': {
      const q = args.trim();
      if (!q) return replyCtx(ctx, 'שימוש: /wiki <נושא>');
      for (const lang of ['he', 'en']) {
        try {
          const d = await fetchJsonSafe(
            `https://${lang}.wikipedia.org/api/rest_v1/page/summary/` +
            encodeURIComponent(q.replace(/ /g, '_')));
          if (d?.extract) {
            return replyCtx(ctx,
              `📚 ${d.title}\n${d.extract.slice(0, 800)}\n` +
              (d.content_urls?.desktop?.page ?? ''));
          }
        } catch { /* try next language */ }
      }
      return replyCtx(ctx, '❌ לא מצאתי ערך כזה בוויקיפדיה.');
    }
    case 'ud': {
      const q = args.trim();
      if (!q) return replyCtx(ctx, 'שימוש: /ud <מילה באנגלית>');
      try {
        const d = await fetchJsonSafe(
          'https://api.urbandictionary.com/v0/define?term=' + encodeURIComponent(q));
        const def = d?.list?.[0];
        if (!def) throw new Error('empty');
        return replyCtx(ctx,
          `📖 ${def.word}\n${String(def.definition).replace(/[\[\]]/g, '').slice(0, 600)}\n` +
          `👍 ${def.thumbs_up} 👎 ${def.thumbs_down}`);
      } catch {
        return replyCtx(ctx, '❌ לא מצאתי הגדרה למילה הזו.');
      }
    }
    case 'runs':
      return replyCtx(ctx, '🏃 ' + pick([
        'רוץ פורסט, רוץ!', 'אני לא בורח, אני מתקדם בכיוון ההפוך!',
        'תפסת אותי? בחלומות!', 'מהר יותר מהצל של עצמי!',
        'בורח מהאחריות מאז 2026!', 'אין זמן להסביר, רצים!',
      ]));
    case 'markdownhelp':
      return replyCtx(ctx,
        '✍️ עיצוב בהערות/ברכות/חוקים:\n' +
        'משתנים: {first} {last} {fullname} {username} {mention} {id} {chatname}\n' +
        'כפתור קישור: [טקסט הכפתור](buttonurl://https://example.com)\n' +
        'HTML נתמך: <b>מודגש</b> <i>נטוי</i> <code>קוד</code> <a href="https://example.com">קישור</a>');
    case 'lang':
      return replyCtx(ctx,
        '🌍 השפה של הבוט הזה: עברית 🇮🇱\n' +
        '(אליטה המקורית לא תומכת בעברית — הגרסה הזו כן, וזו השפה היחידה שלה.)');
    case 'donate':
      return replyCtx(ctx,
        '💝 הבוט הזה הוא התאמה של Alita Robot לקוד פתוח.\n' +
        'לתמיכה בפרויקט המקורי: https://github.com/Divkix/Alita_Robot');
    default:
      return replyCtx(ctx, '🤔 פקודה לא מוכרת. /help');
  }
}

// ---------------------------------------------------------------- help cmds

function moduleText(name) {
  const [title, cmds] = ALITA_MODULES[name];
  return title + '\n\n' + cmds.map(([n, d]) => `/${n} — ${d}`).join('\n');
}

async function cmdHelp(ctx, args) {
  const arg = args.trim().toLowerCase();
  if (arg && ALITA_MODULES[arg]) return replyCtx(ctx, moduleText(arg));
  if (arg) {
    const found = Object.entries(ALITA_MODULES)
      .find(([, [, cmds]]) => cmds.some(([n]) => n === arg.replace(/^\//, '')));
    if (found) return replyCtx(ctx, moduleText(found[0]));
  }
  const names = Object.keys(ALITA_MODULES);
  const rows = [];
  for (let i = 0; i < names.length; i += 2) {
    rows.push(names.slice(i, i + 2).map((n) => ({
      text: ALITA_MODULES[n][0], callback_data: `alita:help:${n}`,
    })));
  }
  await sendTo(ctx.replyChatId,
    '🛡️ אליטה — ניהול קבוצות מלא\nבחר מודול, או /help <מודול>.\n' +
    'לכל הפקודות: /extend | לתפריט הכללי: /menu',
    { reply_markup: { inline_keyboard: rows } });
}

async function sendLong(chatId, text) {
  for (let i = 0; i < text.length; i += 3500) {
    await sendTo(chatId, text.slice(i, i + 3500));
  }
}

async function cmdCommands(ctx, extend = false) {
  if (!extend) {
    const lines = Object.entries(ALITA_MODULES).map(([name, [title, cmds]]) =>
      `${title} (${cmds.length}) — /help ${name}`);
    return replyCtx(ctx, '🛡️ מודולי אליטה:\n' + lines.join('\n') +
      '\n\nלרשימה המלאה: /extend');
  }
  const all = Object.keys(ALITA_MODULES).map(moduleText).join('\n\n');
  await sendLong(ctx.replyChatId, '🛡️ כל פקודות אליטה:\n\n' + all);
}

// ---------------------------------------------------------------- dispatch

const GROUP_ADMIN_CMDS = new Set([
  'adminlist', 'promote', 'demote', 'title', 'invitelink', 'anonadmin',
  'admincache', 'clearadmincache', 'setgtitle', 'setgpic', 'setgdesc',
  'timezone', 'ephemeral', 'ban', 'sban', 'dban', 'tban', 'unban', 'kick',
  'skick', 'dkick', 'restrict', 'unrestrict', 'unbanall', 'baninfo',
  'banlist', 'mute', 'smute', 'dmute', 'tmute', 'unmute', 'warn', 'swarn',
  'dwarn', 'warns', 'rmwarn', 'resetwarns', 'resetallwarns', 'warnings',
  'setwarnlimit', 'setwarntime', 'setwarnmode', 'lock', 'unlock', 'locks',
  'locktypes', 'nightmode', 'blacklists', 'addblacklist', 'rmblacklist',
  'blaction', 'remallbl', 'flood', 'setflood', 'setfloodmode', 'delflood',
  'captcha', 'captchajoin', 'captchamode', 'captchatime', 'captchaaction',
  'captchamaxattempts', 'captchapending', 'captchaclear', 'welcome',
  'setwelcome', 'resetwelcome', 'goodbye', 'setgoodbye', 'resetgoodbye',
  'cleanwelcome', 'cleangoodbye', 'cleanservice', 'autoapprove', 'save',
  'get', 'notes', 'clear', 'clearall', 'privnote', 'filter', 'filters',
  'stop', 'stopall', 'rules', 'setrules', 'resetrules', 'privaterules',
  'rulesbtn', 'resetrulesbutton', 'approve', 'unapprove', 'approval',
  'approved', 'unapproveall', 'settings', 'allowconnect', 'export',
  'import', 'reset', 'disable', 'enable', 'disableable', 'disabled',
  'disabledel', 'setlog', 'unsetlog', 'logchannel', 'logcategories',
  'log', 'nolog', 'pin', 'unpin', 'unpinall', 'pinned', 'permapin',
  'antichannelpin', 'cleanlinked', 'del', 'purge', 'purgefrom', 'purgeto',
  'report', 'reports', 'addreaction', 'removereaction', 'reactions',
  'resetreactions', 'aispam', 'spamdb', 'spamfilter', 'spam',
  'spamsamples', 'forgetspam', 'antiraid', 'raidtime', 'raidactiontime',
  'autoantiraid', 'probation', 'recurring', 'digest', 'stat', 'zombies',
  'joinfed', 'leavefed', 'chatfed',
]);

// Returns true if the command was handled by Alita.
export async function alitaCommand(message, rawCmd, args) {
  const name = ALIASES[String(rawCmd).toLowerCase()] ??
    ALIASES[String(rawCmd)];
  if (!name) return false;

  let ctx = makeCtx(message);
  // PM + connection: group admin commands act on the connected group.
  if (message.chat.type === 'private' && GROUP_ADMIN_CMDS.has(name)) {
    const conn = await db.select().from(alitaConnections)
      .where(eq(alitaConnections.id, message.from.id)).get();
    if (conn) {
      ctx = makeCtx(message, conn.chatId);
      ctx.title = conn.title;
    }
  }

  try {
    await dispatchAlita(ctx, name, args ?? '');
  } catch (e) {
    await replyCtx(ctx, '❌ משהו השתבש: ' + (e.description ?? e.message ?? e))
      .catch(() => {});
  }
  return true;
}

async function dispatchAlita(ctx, name, args) {
  const s = () => getSettings(ctx.chatId);
  switch (name) {
    case 'help': return cmdHelp(ctx, args);
    case 'commands': return cmdCommands(ctx, false);
    case 'extend': return cmdCommands(ctx, true);
    case 'adminlist': return cmdAdminList(ctx);
    case 'promote': return cmdPromote(ctx, args, false);
    case 'demote': return cmdPromote(ctx, args, true);
    case 'title': return cmdTitle(ctx, args);
    case 'invitelink': return cmdInviteLink(ctx);
    case 'anonadmin':
      return settingsToggle(ctx, args, (x) => x.anonAdmin,
        (x, v) => { x.anonAdmin = v; }, '🕶️ מנהלים אנונימיים');
    case 'ephemeral':
      return settingsToggle(ctx, args, (x) => x.ephemeral,
        (x, v) => { x.ephemeral = v; }, '⏳ הודעות בוט נמחקות');
    case 'admincache': case 'clearadmincache': {
      if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
      const admins = await tryApi(() => api.getChatAdministrators({ chat_id: ctx.chatId }));
      for (const a of admins ?? []) {
        const key = `adm:${ctx.chatId}:${a.user.id}`;
        if (name === 'admincache') {
          await kv.set(key, { s: a.status, t: now() }, { ttl: 60 }).catch(() => {});
        } else {
          await kv.delete(key).catch(() => {});
        }
      }
      return replyCtx(ctx, name === 'admincache'
        ? `🛡️ מטמון מנהלים רוענן (${admins?.length ?? 0}).`
        : '🛡️ מטמון המנהלים נוקה.');
    }
    case 'setgtitle': return cmdGroupEdit(ctx, args, 'title');
    case 'setgdesc': return cmdGroupEdit(ctx, args, 'desc');
    case 'setgpic': return cmdGroupEdit(ctx, args, 'pic');
    case 'timezone': return cmdTimezone(ctx, args);
    case 'ban': case 'sban': case 'dban': case 'tban':
    case 'kick': case 'skick': case 'dkick':
    case 'mute': case 'smute': case 'dmute': case 'tmute':
    case 'restrict':
      return punishCommand(ctx, args, name);
    case 'unban': return cmdUnban(ctx, args);
    case 'unmute': return cmdUnmute(ctx, args, false);
    case 'unrestrict': return cmdUnmute(ctx, args, true);
    case 'kickme': return cmdSelfPunish(ctx, 'kick');
    case 'banme': return cmdSelfPunish(ctx, 'ban');
    case 'unbanall': return cmdUnbanAll(ctx);
    case 'baninfo': return cmdBanInfo(ctx, args);
    case 'banlist': return cmdBanList(ctx);
    case 'warn': case 'swarn': case 'dwarn': return cmdWarn(ctx, args, name);
    case 'warns': return cmdWarns(ctx, args);
    case 'warnings': return cmdWarnings(ctx, args);
    case 'rmwarn': return cmdRmWarn(ctx, args);
    case 'resetwarns': return cmdResetWarns(ctx, args);
    case 'resetallwarns': return cmdResetAllWarns(ctx);
    case 'setwarnlimit': case 'setwarntime': case 'setwarnmode': {
      if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
      const st = await s();
      if (name === 'setwarnlimit') {
        const n = parseInt(args, 10);
        if (!n || n < 1) return replyCtx(ctx, `⚠️ מגבלת אזהרות: ${st.warn.limit}\nשימוש: /setwarnlimit 3`);
        st.warn.limit = Math.min(20, n);
      } else if (name === 'setwarntime') {
        const sec = args.trim().toLowerCase() === 'off' ? 0 : parseDuration(args.trim());
        if (sec === null) return replyCtx(ctx, 'שימוש: /setwarntime 7d או /setwarntime off');
        st.warn.time = sec;
      } else {
        const parts = args.trim().toLowerCase().split(/\s+/).filter(Boolean);
        if (!['kick', 'ban', 'mute', 'tban', 'tmute'].includes(parts[0])) {
          return replyCtx(ctx, `⚠️ עונש במגבלת אזהרות: ${ACTION_HE[st.warn.mode]}\nשימוש: /setwarnmode kick|ban|mute|tban|tmute [משך]`);
        }
        st.warn.mode = parts[0];
        const dur = parseDuration(parts[1]);
        if (dur) st.warn.duration = dur;
      }
      await saveSettings(ctx.chatId, st);
      return replyCtx(ctx,
        `⚠️ אזהרות: מגבלה ${st.warn.limit} → ${ACTION_HE[st.warn.mode]}` +
        (st.warn.time ? ` | תוקף ${fmtDuration(st.warn.time)}` : ''));
    }
    case 'lock': return cmdLock(ctx, args, false);
    case 'unlock': return cmdLock(ctx, args, true);
    case 'locks': return cmdLocks(ctx);
    case 'locktypes':
      return replyCtx(ctx, '🔒 סוגי נעילות:\n' +
        Object.entries(LOCK_TYPES).map(([t, d]) => `• ${t} — ${d}`).join('\n'));
    case 'nightmode': return cmdNightmode(ctx, args);
    case 'blacklists': return cmdBlacklists(ctx);
    case 'addblacklist': return cmdAddBlacklist(ctx, args, false);
    case 'rmblacklist': return cmdAddBlacklist(ctx, args, true);
    case 'blaction': return cmdBlAction(ctx, args);
    case 'remallbl': return cmdRemAllBl(ctx);
    case 'flood': return cmdFlood(ctx, args, 'status');
    case 'setflood': return cmdFlood(ctx, args, 'set');
    case 'setfloodmode': return cmdFlood(ctx, args, 'mode');
    case 'delflood': return cmdFlood(ctx, args, 'del');
    case 'captcha': return cmdCaptcha(ctx, args, 'main');
    case 'captchajoin': return cmdCaptcha(ctx, args, 'join');
    case 'captchamode': return cmdCaptcha(ctx, args, 'mode');
    case 'captchatime': return cmdCaptcha(ctx, args, 'time');
    case 'captchaaction': return cmdCaptcha(ctx, args, 'action');
    case 'captchamaxattempts': return cmdCaptcha(ctx, args, 'attempts');
    case 'captchapending': return cmdCaptcha(ctx, args, 'pending');
    case 'captchaclear': return cmdCaptcha(ctx, args, 'clear');
    case 'welcome': return cmdGreeting(ctx, args, 'welcome');
    case 'goodbye': return cmdGreeting(ctx, args, 'goodbye');
    case 'setwelcome': return cmdSetGreeting(ctx, args, 'welcome');
    case 'setgoodbye': return cmdSetGreeting(ctx, args, 'goodbye');
    case 'resetwelcome': return cmdResetGreeting(ctx, 'welcome');
    case 'resetgoodbye': return cmdResetGreeting(ctx, 'goodbye');
    case 'cleanwelcome':
      return settingsToggle(ctx, args, (x) => x.welcome.clean,
        (x, v) => { x.welcome.clean = v; }, '🧹 מחיקת ברכה קודמת');
    case 'cleangoodbye':
      return settingsToggle(ctx, args, (x) => x.goodbye.clean,
        (x, v) => { x.goodbye.clean = v; }, '🧹 מחיקת הודעת עזיבה קודמת');
    case 'cleanservice':
      return settingsToggle(ctx, args, (x) => x.cleanService,
        (x, v) => { x.cleanService = v; }, '🧹 מחיקת הודעות מערכת');
    case 'autoapprove':
      return settingsToggle(ctx, args, (x) => x.autoApprove,
        (x, v) => { x.autoApprove = v; }, '✅ אישור הצטרפות אוטומטי');
    case 'save': return cmdSaveNote(ctx, args);
    case 'get': return cmdGetNote(ctx, args);
    case 'notes': return cmdNotes(ctx);
    case 'clear': return cmdClearNote(ctx, args, false);
    case 'clearall': return cmdClearNote(ctx, args, true);
    case 'privnote':
      return settingsToggle(ctx, args, (x) => x.privNote,
        (x, v) => { x.privNote = v; }, '📝 הערות בפרטי');
    case 'filter': return cmdFilter(ctx, args);
    case 'filters': return cmdFilters(ctx);
    case 'stop': return cmdStopFilter(ctx, args, false);
    case 'stopall': return cmdStopFilter(ctx, args, true);
    case 'rules': return cmdRules(ctx);
    case 'setrules': {
      if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
      if (!args.trim()) return replyCtx(ctx, 'שימוש: /setrules <טקסט החוקים>');
      const st = await s();
      st.rules = args.trim();
      await saveSettings(ctx.chatId, st);
      return replyCtx(ctx, '📜 החוקים נשמרו. /rules להצגה.');
    }
    case 'resetrules': {
      if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
      const st = await s();
      st.rules = null;
      await saveSettings(ctx.chatId, st);
      return replyCtx(ctx, '📜 החוקים נמחקו.');
    }
    case 'privaterules':
      return settingsToggle(ctx, args, (x) => x.privateRules,
        (x, v) => { x.privateRules = v; }, '📜 חוקים בפרטי');
    case 'rulesbtn': {
      if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
      const st = await s();
      if (!args.trim()) {
        return replyCtx(ctx, `📜 כפתור חוקים בברכה: ${st.rulesBtn ?? 'אין'}\nשימוש: /rulesbtn <טקסט כפתור>`);
      }
      st.rulesBtn = args.trim();
      await saveSettings(ctx.chatId, st);
      return replyCtx(ctx, `📜 כפתור החוקים בברכה: "${st.rulesBtn}"`);
    }
    case 'resetrulesbutton': {
      if (!(await requireAdmin(ctx, { needBotAdmin: false }))) return;
      const st = await s();
      st.rulesBtn = null;
      await saveSettings(ctx.chatId, st);
      return replyCtx(ctx, '📜 כפתור החוקים אופס.');
    }
    case 'approve': return cmdApprove(ctx, args, 'approve');
    case 'unapprove': return cmdApprove(ctx, args, 'unapprove');
    case 'approval': return cmdApprove(ctx, args, 'check');
    case 'approved': return cmdApprove(ctx, args, 'list');
    case 'unapproveall': return cmdApprove(ctx, args, 'all');
    case 'newfed': return cmdFed(ctx, args, 'new');
    case 'myfeds': return cmdFed(ctx, args, 'my');
    case 'joinfed': return cmdFed(ctx, args, 'join');
    case 'leavefed': return cmdFed(ctx, args, 'leave');
    case 'chatfed': return cmdFed(ctx, args, 'chat');
    case 'fedinfo': return cmdFed(ctx, args, 'info');
    case 'renamefed': return cmdFed(ctx, args, 'rename');
    case 'delfed': return cmdFed(ctx, args, 'del');
    case 'fedadmins': return cmdFed(ctx, args, 'admins');
    case 'fedpromote': return cmdFed(ctx, args, 'promote');
    case 'feddemote': return cmdFed(ctx, args, 'demote');
    case 'feddemoteme': return cmdFed(ctx, args, 'demoteme');
    case 'fban': return cmdFed(ctx, args, 'fban');
    case 'unfban': return cmdFed(ctx, args, 'unfban');
    case 'fedstat': return cmdFed(ctx, args, 'stat');
    case 'fedreason': return cmdFed(ctx, args, 'reason');
    case 'fednotif': return cmdFed(ctx, args, 'notif');
    case 'quietfed': return cmdFed(ctx, args, 'quiet');
    case 'subfed': return cmdFed(ctx, args, 'sub');
    case 'unsubfed': return cmdFed(ctx, args, 'unsub');
    case 'fedsubs': return cmdFed(ctx, args, 'subs');
    case 'fbanlist': return cmdFed(ctx, args, 'fbanlist');
    case 'importfbans': return cmdFed(ctx, args, 'importfbans');
    case 'setfedlog': return cmdFed(ctx, args, 'setlog');
    case 'unsetfedlog': return cmdFed(ctx, args, 'unsetlog');
    case 'connect': return cmdConnect(ctx, args);
    case 'disconnect': return cmdConnection(ctx, 'disconnect');
    case 'reconnect': return cmdConnection(ctx, 'reconnect');
    case 'connection': return cmdConnection(ctx, 'show');
    case 'settings': {
      if (!isGroupCtx(ctx)) {
        return replyCtx(ctx, '⚙️ התחבר לקבוצה עם /connect או הרץ בתוך קבוצה.');
      }
      return replyCtx(ctx, await settingsSummary(ctx.chatId, ctx.title));
    }
    case 'allowconnect':
      return settingsToggle(ctx, args, (x) => x.allowConnect,
        (x, v) => { x.allowConnect = v; }, '🔗 חיבורים מהפרטי');
    case 'export': return cmdExport(ctx, args);
    case 'import': return cmdImport(ctx, args);
    case 'reset': return cmdReset(ctx, args);
    case 'disable': return cmdDisable(ctx, args, false);
    case 'enable': return cmdDisable(ctx, args, true);
    case 'disableable':
      return replyCtx(ctx, '🚷 פקודות שניתן להשבתית:\n' +
        DISABLEABLE.map((n) => '/' + n).join(' '));
    case 'disabled': {
      if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
      const st = await s();
      const list = Object.keys(st.disabled ?? {});
      return replyCtx(ctx, list.length
        ? '🚷 מושבתות בקבוצה:\n' + list.map((n) => '/' + n).join(' ')
        : '✅ אין פקודות מושבתות.');
    }
    case 'disabledel':
      return settingsToggle(ctx, args, (x) => x.disabledDelete,
        (x, v) => { x.disabledDelete = v; }, '🧹 מחיקת פקודה מושבתת');
    case 'setlog': return cmdLog(ctx, args, 'set');
    case 'unsetlog': return cmdLog(ctx, args, 'unset');
    case 'logchannel': return cmdLog(ctx, args, 'show');
    case 'logcategories': return cmdLog(ctx, args, 'categories');
    case 'log': return cmdLog(ctx, args, 'log');
    case 'nolog': return cmdLog(ctx, args, 'nolog');
    case 'pin': return cmdPin(ctx, args, false);
    case 'permapin': return cmdPin(ctx, args, true);
    case 'unpin': return cmdUnpin(ctx, false);
    case 'unpinall': return cmdUnpin(ctx, true);
    case 'pinned': return cmdPinned(ctx);
    case 'antichannelpin':
      return settingsToggle(ctx, args, (x) => x.antichannelpin,
        (x, v) => { x.antichannelpin = v; }, '📌 נגד נעיצת ערוץ מקושר');
    case 'cleanlinked':
      return settingsToggle(ctx, args, (x) => x.cleanLinked,
        (x, v) => { x.cleanLinked = v; }, '🧹 מחיקת הודעות ערוץ מקושר');
    case 'del': return cmdDel(ctx);
    case 'purge': return cmdPurge(ctx, args);
    case 'purgefrom': return cmdPurgeFrom(ctx);
    case 'purgeto': return cmdPurgeTo(ctx);
    case 'report': {
      if (!isGroupCtx(ctx)) return replyCtx(ctx, '👥 הפקודה הזו עובדת רק בקבוצות.');
      return doReport(ctx, ctx.msg.reply_to_message ?? ctx.msg);
    }
    case 'reports': return cmdReports(ctx, args);
    case 'addreaction': return cmdReaction(ctx, args, 'add');
    case 'removereaction': return cmdReaction(ctx, args, 'remove');
    case 'reactions': return cmdReaction(ctx, args, 'list');
    case 'resetreactions': return cmdReaction(ctx, args, 'reset');
    case 'aispam': return cmdSpam(ctx, args, 'aispam');
    case 'spamdb': return cmdSpam(ctx, args, 'spamdb');
    case 'spamfilter': return cmdSpam(ctx, args, 'filter');
    case 'spam': return cmdSpam(ctx, args, 'mark');
    case 'spamsamples': return cmdSpam(ctx, args, 'samples');
    case 'forgetspam': return cmdSpam(ctx, args, 'forget');
    case 'antiraid': return cmdAntiraid(ctx, args, 'main');
    case 'raidtime': return cmdAntiraid(ctx, args, 'raidtime');
    case 'raidactiontime': return cmdAntiraid(ctx, args, 'actiontime');
    case 'autoantiraid': return cmdAntiraid(ctx, args, 'auto');
    case 'probation': return cmdProbation(ctx, args);
    case 'recurring': return cmdRecurring(ctx, args);
    case 'digest': return cmdDigest(ctx, args);
    case 'adddev': return cmdDev(ctx, args, 'adddev');
    case 'addsudo': return cmdDev(ctx, args, 'addsudo');
    case 'remdev': return cmdDev(ctx, args, 'remdev');
    case 'remsudo': return cmdDev(ctx, args, 'remsudo');
    case 'teamusers': return cmdDev(ctx, args, 'teamusers');
    case 'chatinfo': return cmdDev(ctx, args, 'chatinfo');
    case 'chatlist': return cmdDev(ctx, args, 'chatlist');
    case 'leavechat': return cmdDev(ctx, args, 'leavechat');
    case 'info': case 'stat': case 'tell': case 'removebotkeyboard':
    case 'stickerid': case 'zombies': case 'github': case 'wiki':
    case 'ud': case 'runs': case 'markdownhelp': case 'lang': case 'donate':
      return cmdMisc(ctx, args, name);
    default:
      return replyCtx(ctx, '🤔 פקודה לא מוכרת. /help');
  }
}

// ---------------------------------------------------------------- watchers

async function deleteMsg(message) {
  const ok = await tryApi(() => api.deleteMessage({
    chat_id: message.chat.id, message_id: message.message_id,
  }));
  return ok !== null;
}

// Runs on group messages. Returns true if the message was consumed/deleted.
export async function alitaWatcher(message) {
  const chat = message.chat;
  if (chat.type !== 'group' && chat.type !== 'supergroup') return false;
  if (!message.from || message.from.is_bot) {
    // Linked-channel posts arrive with sender_chat and no real user.
    if (message.sender_chat && message.sender_chat.id !== chat.id) {
      const s = await loadSettings(chat.id);
      if (s?.cleanLinked) return deleteMsg(message);
      if (s?.antichannelpin && message.pinned_message) {
        await tryApi(() => api.unpinChatMessage({
          chat_id: chat.id, message_id: message.pinned_message.message_id,
        }));
        return true;
      }
    }
    return false;
  }
  const s = await loadSettings(chat.id);
  if (!s) return false; // Alita never configured here — stay out of the way.

  const user = message.from;
  const text = message.text ?? message.caption ?? '';

  // Captcha-pending: typed answer solves, anything else is held + deleted.
  const cap = await db.select().from(alitaCaptcha)
    .where(eq(alitaCaptcha.id, `${chat.id}:${user.id}`)).get();
  if (cap && !cap.joinRequest) {
    if (text.trim() === cap.answer) {
      await solveCaptcha(chat.id, user, false);
      await sendTo(chat.id, `✅ ${displayName(user)} פתר את הקאפצ׳ה. ברוך הבא!`)
        .catch(() => {});
      return true;
    }
    await db.update(alitaCaptcha)
      .set({ held: ((cap.held ?? '') + '\n' + text).slice(-1000) })
      .where(eq(alitaCaptcha.id, cap.id)).run();
    await deleteMsg(message);
    return true;
  }

  // Federation ban enforcement on sight.
  const fb = await fedBanFor(chat.id, user.id);
  if (fb) {
    await deleteMsg(message);
    await tryApi(() => api.banChatMember({ chat_id: chat.id, user_id: user.id }));
    return true;
  }

  const exempt = (await isApproved(chat.id, user.id)) ||
    (await isAdmin(chat.id, user.id, { cacheIt: true }));

  // #notename recall + @admin report work for everyone.
  const noteMatch = text.trim().match(/^#(\S+)$/);
  if (noteMatch) {
    const note = await getNote(chat.id, noteMatch[1]);
    if (note) {
      const target = s.privNote ? user.id : chat.id;
      await sendNote(target, note, user, chat);
      return true;
    }
  }
  if (/(^|\s)@admin(s)?\b/i.test(text)) {
    const ctx = makeCtx(message);
    await doReport(ctx, message.reply_to_message ?? message);
  }

  if (exempt) {
    await runFiltersReactions(message, s);
    return false;
  }

  // Night mode: everything from non-admins is deleted.
  if (inNight(s)) {
    await deleteMsg(message);
    return true;
  }

  // Locks.
  for (const type of Object.keys(s.locks ?? {})) {
    if (lockMatches(message, type)) {
      await deleteMsg(message);
      await logEvent(chat.id, 'lock',
        `🔒 נמחקה הודעת ${type} מ${displayName(user)} (${user.id})`);
      return true;
    }
  }
  // Bots lock is enforced at join time (see onJoin).

  // Blacklist words.
  const lower = text.toLowerCase();
  if (lower) {
    const words = await db.select().from(alitaBlacklist)
      .where(eq(alitaBlacklist.chatId, chat.id)).all();
    const hit = words.find((w) => lower.includes(w.word));
    if (hit) {
      await deleteMsg(message);
      const action = s.blacklistAction;
      if (action && action !== 'none') {
        const res = await applyAction(chat.id, user, action, {
          durationSec: action.startsWith('t') || action === 'mute'
            ? s.blacklistDuration : null,
          reason: 'מילה חסומה: ' + hit.word,
        });
        if (action === 'warn' && res?.punished) { /* already applied */ }
      }
      await sendTo(chat.id,
        `⛔ ${displayName(user)}, המילה הזו אסורה כאן.` +
        (action !== 'none' ? ` ${ACTION_HE[action] ?? ''}` : '')).catch(() => {});
      await logEvent(chat.id, 'blacklist',
        `⛔ ${displayName(user)} (${user.id}) כתב "${hit.word}" → ${action}`);
      return true;
    }
  }

  // Probation: new members may not send links/media.
  if (s.probation.enabled) {
    const joined = await db.select().from(alitaJoined)
      .where(eq(alitaJoined.id, `${chat.id}:${user.id}`)).get();
    if (joined && now() - joined.joinedAt < s.probation.hours * 3600) {
      if (lockMatches(message, 'link') || lockMatches(message, 'media')) {
        await deleteMsg(message);
        await sendTo(chat.id,
          `🛡️ ${displayName(user)}, בתקופת הניסיון (${s.probation.hours} שעות) אי אפשר לשלוח קישורים/מדיה.`)
          .catch(() => {});
        return true;
      }
    }
  }

  // Spam similarity + local smart filter.
  if (text && s.spamfilter.enabled) {
    const samples = await db.select().from(alitaSpamSamples)
      .where(eq(alitaSpamSamples.chatId, chat.id)).all();
    const hit = samples.some(
      (sample) => similarity(text, sample.content) >= s.spamfilter.threshold);
    if (hit) {
      await deleteMsg(message);
      await applyAction(chat.id, user, s.spamfilter.action, {
        durationSec: 3600, reason: 'דומה לספאם ידוע',
      });
      await logEvent(chat.id, 'spam',
        `🛡️ ספאם דומה נמחק מ${displayName(user)} (${user.id})`);
      return true;
    }
  }
  if (text && s.aispam && spamScore(text) >= 0.7) {
    await deleteMsg(message);
    await applyAction(chat.id, user, 'tmute', {
      durationSec: 3600, reason: 'מסנן ספאם חכם מקומי',
    });
    await sendTo(chat.id,
      `🤖 ${displayName(user)}, ההודעה נראית כמו ספאם ונמחקה.`).catch(() => {});
    await logEvent(chat.id, 'spam',
      `🤖 מסנן חכם: ${displayName(user)} (${user.id}) ציון ${spamScore(text).toFixed(2)}`);
    return true;
  }

  // Antiflood: N messages with <60s gaps.
  if (s.flood.limit > 0) {
    const key = `flood:${chat.id}:${user.id}`;
    const prev = (await kv.get(key).catch(() => null)) ?? { times: [], ids: [] };
    const t = now();
    const times = (prev.times ?? []).filter((x) => t - x < 60);
    const ids = (prev.ids ?? []).slice(-(s.flood.limit + 2));
    if (times.length && t - times.at(-1) >= 60) times.length = 0;
    times.push(t);
    ids.push(message.message_id);
    if (times.length > s.flood.limit) {
      await kv.delete(key).catch(() => {});
      if (s.flood.delete) {
        for (const id of ids) {
          await tryApi(() => api.deleteMessage({ chat_id: chat.id, message_id: id }));
        }
      }
      const mode = s.flood.mode;
      if (mode && mode !== 'none') {
        await applyAction(chat.id, user, mode, {
          durationSec: mode.startsWith('t') || mode === 'mute'
            ? s.flood.duration : null,
          reason: 'הצפת הודעות',
        });
      }
      await sendTo(chat.id,
        `🌊 ${displayName(user)}, די להציף! ${ACTION_HE[mode] ?? ''}`).catch(() => {});
      await logEvent(chat.id, 'flood',
        `🌊 ${displayName(user)} (${user.id}) הציף → ${mode}`);
      return true;
    }
    await kv.set(key, { times, ids }, { ttl: 120 }).catch(() => {});
  }

  await runFiltersReactions(message, s);
  return false;
}

async function runFiltersReactions(message, s) {
  const text = (message.text ?? '').toLowerCase();
  if (!text) return;
  const chatId = message.chat.id;
  try {
    const filters = await db.select().from(alitaFilters)
      .where(eq(alitaFilters.chatId, chatId)).all();
    for (const f of filters) {
      if (text.includes(f.keyword)) {
        await sendRich(chatId, f.content, message.from, message.chat, {
          reply_parameters: { message_id: message.message_id },
        });
        break;
      }
    }
    const reactions = await db.select().from(alitaReactions)
      .where(eq(alitaReactions.chatId, chatId)).all();
    for (const r of reactions) {
      if (text.includes(r.keyword)) {
        await tryApi(() => api.setMessageReaction({
          chat_id: chatId, message_id: message.message_id,
          reaction: [{ type: 'emoji', emoji: r.emoji }],
        }));
        break;
      }
    }
  } catch { /* watchers never kill message handling */ }
}

// ---------------------------------------------------------------- join / leave

async function sendGreeting(chat, user, s, which) {
  const g = s[which];
  if (!g.enabled) return false;
  const fallback = which === 'welcome'
    ? `👋 ברוך הבא {mention} ל{chatname}!`
    : `👋 {fullname} עזב את הקבוצה.`;
  const extra = {};
  if (which === 'welcome' && s.rulesBtn && s.rules) {
    extra.reply_markup = {
      inline_keyboard: [[{
        text: s.rulesBtn, callback_data: `alita:rules:${chat.id}`,
      }]],
    };
  }
  const sent = await sendRich(chat.id, g.text ?? fallback, user, chat, extra);
  if (g.clean && g.lastMsgId) {
    await tryApi(() => api.deleteMessage({
      chat_id: chat.id, message_id: g.lastMsgId,
    }));
  }
  if (sent?.message_id) {
    g.lastMsgId = sent.message_id;
    await saveSettings(chat.id, s);
  }
  return true;
}

// Returns true if Alita handled the join (md.js then skips its default welcome).
export async function alitaOnJoin(chat, newcomers, serviceMessage = null) {
  const s = await loadSettings(chat.id);
  if (!s) return false;
  let handled = false;
  for (const user of newcomers) {
    if (user.is_bot) {
      if (s.locks?.bots) {
        await tryApi(() => api.banChatMember({ chat_id: chat.id, user_id: user.id }));
        await tryApi(() => api.unbanChatMember({
          chat_id: chat.id, user_id: user.id, only_if_banned: true,
        }));
        handled = true;
      }
      continue;
    }
    await db.insert(alitaJoined)
      .values({
        id: `${chat.id}:${user.id}`, chatId: chat.id,
        userId: user.id, joinedAt: now(),
      })
      .onConflictDoUpdate({
        target: alitaJoined.id, set: { joinedAt: now() },
      }).run();
    await logEvent(chat.id, 'join', `👋 ${displayName(user)} (${user.id}) הצטרף`);

    // Federation ban.
    const fb = await fedBanFor(chat.id, user.id);
    if (fb) {
      await tryApi(() => api.banChatMember({ chat_id: chat.id, user_id: user.id }));
      await sendTo(chat.id,
        `🌐 ${displayName(user)} חסום בפדרציה "${fb.fed.name}" והורחק.`).catch(() => {});
      handled = true;
      continue;
    }
    // SpamDB.
    if (s.spamdb) {
      const source = await spamDbCheck(user.id);
      if (source) {
        await tryApi(() => api.banChatMember({ chat_id: chat.id, user_id: user.id }));
        await tryApi(() => api.unbanChatMember({
          chat_id: chat.id, user_id: user.id, only_if_banned: true,
        }));
        await sendTo(chat.id,
          `🛡️ ${displayName(user)} מופיע ב־SpamDB (${source}) והורחק.`).catch(() => {});
        await logEvent(chat.id, 'spam', `🛡️ SpamDB ${source}: ${user.id}`);
        handled = true;
        continue;
      }
    }
    // Anti-raid.
    if (s.antiraid.enabled || s.antiraid.auto) {
      const key = `joins:${chat.id}`;
      const prev = (await kv.get(key).catch(() => null)) ?? [];
      const t = now();
      const recent = [...prev.filter((x) => t - x < s.antiraid.window), t];
      await kv.set(key, recent, { ttl: s.antiraid.window + 60 }).catch(() => {});
      if (s.antiraid.auto && recent.length >= s.antiraid.threshold &&
          s.antiraid.until <= t) {
        s.antiraid.until = t + s.antiraid.actionTime;
        s.antiraid.enabled = true;
        await saveSettings(chat.id, s);
        await sendTo(chat.id,
          '🛡️ זוהה רייד! מצב אנטי־רייד הופעל — מצטרפים חדשים יורחקו זמנית.')
          .catch(() => {});
      }
      if (s.antiraid.until > t) {
        await tryApi(() => api.banChatMember({ chat_id: chat.id, user_id: user.id }));
        await tryApi(() => api.unbanChatMember({
          chat_id: chat.id, user_id: user.id, only_if_banned: true,
        }));
        handled = true;
        continue;
      }
    }
    // Captcha (approved users exempt).
    if (s.captcha.enabled && !(await isApproved(chat.id, user.id))) {
      await startCaptcha(chat.id, user, s);
      handled = true;
      continue;
    }
    // Custom / disabled welcome; default welcome stays md.js's job.
    if (!s.welcome.enabled) {
      handled = true;
    } else if (s.welcome.text || s.rulesBtn) {
      await sendGreeting(chat, user, s, 'welcome');
      handled = true;
    }
  }
  if (s.cleanService && serviceMessage) {
    await deleteMsg(serviceMessage);
    handled = true;
  }
  return handled;
}

export async function alitaOnLeave(chat, user, serviceMessage = null) {
  const s = await loadSettings(chat.id);
  if (!s || !user || user.is_bot) return false;
  await logEvent(chat.id, 'leave', `👋 ${displayName(user)} (${user.id}) עזב`);
  let handled = false;
  if (s.goodbye.enabled) {
    await sendGreeting(chat, user, s, 'goodbye');
    handled = true;
  }
  if (s.cleanService && serviceMessage) {
    await deleteMsg(serviceMessage);
    handled = true;
  }
  return handled;
}

// handlers/chat_member.js payload
export async function handleChatMember(update) {
  const chat = update?.chat;
  const user = update?.new_chat_member?.user;
  if (!chat || !user) return;
  const oldStatus = update.old_chat_member?.status;
  const newStatus = update.new_chat_member?.status;
  const joined = ['member', 'administrator', 'creator'].includes(newStatus) &&
    ['left', 'kicked', undefined].includes(oldStatus);
  const left = ['left', 'kicked'].includes(newStatus) &&
    ['member', 'administrator', 'creator', 'restricted'].includes(oldStatus);
  // Dedupe against the new_chat_members service message (both can fire).
  const dedupeKey = `joinSeen:${chat.id}:${user.id}:${joined ? 'in' : 'out'}`;
  if (await kv.get(dedupeKey).catch(() => null)) return;
  await kv.set(dedupeKey, 1, { ttl: 90 }).catch(() => {});
  if (joined) await alitaOnJoin(chat, [user]);
  else if (left) await alitaOnLeave(chat, user);
}

export async function markJoinSeen(chatId, userId, dir = 'in') {
  await kv.set(`joinSeen:${chatId}:${userId}:${dir}`, 1, { ttl: 90 }).catch(() => {});
}

// handlers/chat_join_request.js payload
export async function handleChatJoinRequest(req) {
  const chat = req?.chat;
  const user = req?.from;
  if (!chat || !user) return;
  const s = await loadSettings(chat.id);
  if (!s) return;
  const fb = await fedBanFor(chat.id, user.id);
  if (fb) {
    await tryApi(() => api.declineChatJoinRequest({
      chat_id: chat.id, user_id: user.id,
    }));
    return;
  }
  if (s.captcha.join && !(await isApproved(chat.id, user.id))) {
    await startCaptcha(chat.id, user, s, { joinRequest: true });
    return;
  }
  if (s.autoApprove) {
    await tryApi(() => api.approveChatJoinRequest({
      chat_id: chat.id, user_id: user.id,
    }));
  }
}

// handlers/edited_message.js payload — re-run locks/blacklist on edits.
export async function handleEditedMessage(message) {
  if (!message?.chat || !message.from || message.from.is_bot) return;
  await alitaWatcher(message);
}

// handlers/channel_post.js payload — /setlog inside the log channel itself.
export async function handleChannelPost(message) {
  const text = (message?.text ?? '').trim();
  if (!text.startsWith('/setlog')) return;
  await sendTo(message.chat.id,
    `📋 מזהה הערוץ הזה: ${message.chat.id}\n` +
    'עכשיו שלח בקבוצה: /setlog ' + message.chat.id).catch(() => {});
}

// ---------------------------------------------------------------- callbacks

export async function alitaCallback(query) {
  const data = query.data ?? '';
  if (!data.startsWith('alita:')) return false;
  const parts = data.split(':');
  const kind = parts[1];
  try {
    if (kind === 'help') {
      const mod = parts[2];
      await api.answerCallbackQuery({ callback_query_id: query.id });
      if (ALITA_MODULES[mod]) {
        await tryApi(() => api.editMessageText({
          chat_id: query.message.chat.id,
          message_id: query.message.message_id,
          text: moduleText(mod),
          reply_markup: {
            inline_keyboard: [[
              { text: '⬅️ כל המודולים', callback_data: 'alita:helpmenu' },
            ]],
          },
        }));
      }
      return true;
    }
    if (kind === 'helpmenu') {
      await api.answerCallbackQuery({ callback_query_id: query.id });
      const ctx = makeCtx({ chat: query.message.chat, from: query.from });
      await cmdHelp(ctx, '');
      return true;
    }
    if (kind === 'cap') {
      await onCaptchaCallback(query, parts);
      return true;
    }
    if (kind === 'rules') {
      const chatId = parseInt(parts[2], 10);
      const s = await getSettings(chatId);
      await api.answerCallbackQuery({ callback_query_id: query.id });
      if (s.rules) {
        await sendRich(query.from.id, '📜 חוקי הקבוצה:\n\n' + s.rules,
          query.from, query.message.chat).catch(() => {});
      }
      return true;
    }
    if (kind === 'cancel') {
      await api.answerCallbackQuery({
        callback_query_id: query.id, text: 'בוטל',
      });
      return true;
    }
    if (kind === 'import' || kind === 'reset') {
      const key = parts[2];
      const pending = await kv.get(
        kind === 'import' ? `alitaImport:${key}` : `alitaReset:${key}`);
      if (!pending) {
        await api.answerCallbackQuery({
          callback_query_id: query.id, text: 'פג תוקף, נסה שוב', show_alert: true,
        });
        return true;
      }
      if (pending.by !== query.from.id) {
        await api.answerCallbackQuery({
          callback_query_id: query.id, text: 'רק מי שביקש יכול לאשר', show_alert: true,
        });
        return true;
      }
      await kv.delete(kind === 'import' ? `alitaImport:${key}` : `alitaReset:${key}`);
      if (kind === 'import') await importGroup(pending.chatId, pending.data, pending.modules);
      else await resetGroup(pending.chatId, pending.modules);
      await api.answerCallbackQuery({ callback_query_id: query.id, text: '✅ בוצע' });
      await sendTo(query.message.chat.id,
        kind === 'import' ? '💾 הגיבוי יובא בהצלחה.' : '⚠️ ההגדרות אופסו.')
        .catch(() => {});
      return true;
    }
  } catch {
    await tryApi(() => api.answerCallbackQuery({ callback_query_id: query.id }));
    return true;
  }
  await tryApi(() => api.answerCallbackQuery({ callback_query_id: query.id }));
  return true;
}

// ---------------------------------------------------------------- hourly task

export async function handleAlitaHourly() {
  // Recurring messages due.
  const recurring = (await db.select().from(alitaRecurring).all())
    .filter((r) => r.active && r.nextRun <= now());
  for (const r of recurring.slice(0, 50)) {
    await db.update(alitaRecurring)
      .set({ nextRun: now() + r.intervalSec })
      .where(eq(alitaRecurring.id, r.id)).run();
    await sendTo(r.chatId, r.content).catch(() => {});
  }
  // Expired captchas.
  const captchas = (await db.select().from(alitaCaptcha).all())
    .filter((c) => c.expires <= now());
  for (const c of captchas.slice(0, 50)) {
    await handleCaptchaTimeout({ chatId: c.chatId, userId: c.userId });
  }
  // Per-group: digest, nightmode transitions, warn expiry, permapin.
  const settingsRows = await db.select().from(alitaSettings).all();
  for (const row of settingsRows.slice(0, 100)) {
    const s = await loadSettings(row.id);
    if (!s) continue;
    let dirty = false;
    if (s.digest.enabled) {
      const local = new Date(Date.now() + s.tzOffset * 3600000);
      const isMondayMorning = local.getUTCDay() === 1 && local.getUTCHours() === 9;
      if (isMondayMorning && now() - (s.digest.lastSent ?? 0) > 6 * 86400) {
        await sendTo(row.id, await digestText(row.id)).catch(() => {});
        s.digest.lastSent = now();
        dirty = true;
      }
    }
    if (s.nightmode.enabled) {
      const active = inNight(s);
      if (active !== s.nightmode.active) {
        s.nightmode.active = active;
        dirty = true;
        await sendTo(row.id, active
          ? '🌙 מצב לילה הופעל — הודעות של לא־מנהלים יימחקו עד הבוקר.'
          : '☀️ מצב לילה הסתיים, בוקר טוב!').catch(() => {});
      }
    }
    if (s.warn.time > 0) {
      const cutoff = now() - s.warn.time;
      const warnRows = (await db.select().from(alitaBanLog)
        .where(eq(alitaBanLog.chatId, row.id)).all())
        .filter((r) => r.action === 'warn');
      const byUser = new Map();
      for (const r of warnRows) {
        if (!byUser.has(r.userId)) byUser.set(r.userId, []);
        byUser.get(r.userId).push(r.created);
      }
      for (const [userId, times] of byUser) {
        const activeCount = times.filter((t) => t >= cutoff).length;
        const id = `${row.id}:${userId}`;
        const current = await db.select().from(warnings)
          .where(eq(warnings.id, id)).get();
        if (current && current.count > activeCount) {
          if (activeCount === 0) {
            await db.delete(warnings).where(eq(warnings.id, id)).run();
          } else {
            await db.update(warnings).set({ count: activeCount })
              .where(eq(warnings.id, id)).run();
          }
        }
      }
    }
    if (s.permapin) {
      await tryApi(() => api.pinChatMessage({
        chat_id: row.id, message_id: s.permapin, disable_notification: true,
      }));
    }
    if (dirty) await saveSettings(row.id, s);
  }
}

export async function handleAlitaDelete(input) {
  if (!input?.chatId || !input?.messageId) return;
  await tryApi(() => api.deleteMessage({
    chat_id: input.chatId, message_id: input.messageId,
  }));
}

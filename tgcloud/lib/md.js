// MD-style Telegram bot — all logic in one library module.
// Runs on Telegram Serverless: no npm, no timers, no filesystem.
import { api, db, fetch, kv, tasks, InputFile } from 'sdk';
import { eq, and, desc, sql } from 'sdk/db';
import { users, groups, members, warnings, anonUsers, anonQueue } from '../schema.js';
import {
  alitaCommand, alitaWatcher, alitaCallback, alitaCommandGate,
  alitaOnJoin, alitaOnLeave, markJoinSeen,
} from './alita.js';

// ---------------------------------------------------------------- helpers

const esc = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

// Small deterministic hash (for daily luck / ship / rate).
function hashNum(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function randomBytes(n) {
  const buf = new Uint8Array(n);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < n; i++) buf[i] = Math.floor(Math.random() * 256);
  }
  return buf;
}

async function send(chatId, text, extra = {}) {
  return api.sendMessage({ chat_id: chatId, text, ...extra });
}

async function reply(message, text, extra = {}) {
  return send(message.chat.id, text, {
    reply_parameters: { message_id: message.message_id },
    ...extra,
  });
}

// Fetch raw bytes via the response stream (SDK documents json/text/stream).
async function fetchBytes(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  if (typeof res.arrayBuffer === 'function') {
    return new Uint8Array(await res.arrayBuffer());
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    chunks.push(chunk);
    total += chunk.length;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

async function fetchText(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.text();
}

const UA = {
  headers: {
    'User-Agent':
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  },
};

function displayName(user) {
  if (!user) return 'משתמש';
  return (
    [user.first_name, user.last_name].filter(Boolean).join(' ') ||
    (user.username ? '@' + user.username : 'משתמש')
  );
}

let botIdCache = null;
async function botId() {
  if (!botIdCache) botIdCache = (await api.getMe()).id;
  return botIdCache;
}

// ---------------------------------------------------------------- tracking

async function track(message) {
  const from = message.from;
  if (from && !from.is_bot) {
    await db
      .insert(users)
      .values({
        id: from.id,
        name: displayName(from),
        username: from.username ?? null,
        msgs: 1,
      })
      .onConflictDoUpdate({
        target: users.id,
        set: {
          name: displayName(from),
          username: from.username ?? null,
          msgs: sql`${users.msgs} + 1`,
        },
      })
      .run();
  }

  let groupRow = null;
  if (message.chat.type === 'group' || message.chat.type === 'supergroup') {
    const [row] = await db
      .insert(groups)
      .values({ id: message.chat.id, title: message.chat.title ?? null, msgs: 1 })
      .onConflictDoUpdate({
        target: groups.id,
        set: {
          title: message.chat.title ?? null,
          msgs: sql`${groups.msgs} + 1`,
        },
      })
      .returning()
      .run();
    groupRow = row;

    if (from && !from.is_bot) {
      await db
        .insert(members)
        .values({
          id: `${message.chat.id}:${from.id}`,
          groupId: message.chat.id,
          userId: from.id,
          name: displayName(from),
          username: from.username ?? null,
        })
        .onConflictDoUpdate({
          target: members.id,
          set: { name: displayName(from), username: from.username ?? null },
        })
        .run();
    }
  }
  return groupRow;
}

// ---------------------------------------------------------------- content

const JOKES = [
  'למה המחשב הלך לרופא? כי היה לו וירוס 😷',
  'מה אמר הקיר לקיר השני? נפגש בפינה 😄',
  'למה הספר עצוב? כי יש לו יותר מדי בעיות 📚',
  'איך קוראים לדג בלי עיניים? דג 😂',
  'מה ההבדל בין פסנתר לדג? פסנתר אפשר לכוון, דג אי אפשר 😆',
  'למה העגבנייה הסמיקה? כי היא ראתה את הרוטב מתלבש 🍅',
  'איזה חודש יש בו 28 ימים? כל החודשים 📅',
  'מה אמר האפס לשמונה? חגורה יפה! 8️⃣',
  'למה הציפור לא משתמשת במחשב? כי היא מפחדת מהעכבר 🐦',
  'איך יודעים שהירח רעב? כי הוא נראה חצי 🌙',
  'מה עושה שבלול על גב של צב? נהנה מהמהירות 🐌',
  'למה המתמטיקאי לא אוהב את החוף? כי יש שם יותר מדי סינוסים 🌊',
  'איזה מפתח לא פותח שום דלת? מפתח סול 🎼',
  'מה אמרה הכף למזלג? אתה חד היום 🍴',
  'למה הביצה לא מספרת בדיחות? כי היא עלולה להיסדק 🥚',
];

const QUOTES = [
  '״הדרך הטובה ביותר לחזות את העתיד היא ליצור אותו.״ — פיטר דרוקר',
  '״אל תחכה לרגע המושלם, קח את הרגע ועשה אותו מושלם.״',
  '״מי שלא מעז, לא מצליח.״',
  '״החיים הם מה שקורה בזמן שאתה עסוק בתכנון תוכניות אחרות.״ — ג׳ון לנון',
  '״קשה באימונים, קל בקרב.״',
  '״אל תספור את הימים, גרום לימים להיספר.״ — מוחמד עלי',
  '״הצלחה היא סכום של מאמצים קטנים שחוזרים על עצמם יום אחרי יום.״',
  '״אם אתה יכול לחלום את זה, אתה יכול לעשות את זה.״ — וולט דיסני',
  '״הזמן הטוב ביותר לשתול עץ היה לפני עשרים שנה. הזמן השני הטוב ביותר הוא עכשיו.״',
  '״לא משנה כמה לאט אתה הולך, העיקר שלא תעצור.״ — קונפוציוס',
  '״תהיה השינוי שאתה רוצה לראות בעולם.״ — גנדי',
  '״כל מומחה היה פעם מתחיל שלא ויתר.״',
];

const FACTS = [
  'הלב של לוויתן כחול שוקל כמו מכונית קטנה 🐋',
  'דבורים יכולות לזהות פרצופים אנושיים 🐝',
  'האוקיינוס השקט גדול יותר מכל היבשות ביחד 🌊',
  'לבננה יש יותר גנים משותפים איתך ממה שנדמה 🍌',
  'השמש מהווה 99.86% מהמסה של מערכת השמש ☀️',
  'תמנון יש שלושה לבבות 🐙',
  'החומה הסינית ארוכה יותר מ־21,000 קילומטר 🧱',
  'מים חמים יכולים לקפוא מהר יותר ממים קרים 🧊',
  'יש יותר עצים על כדור הארץ מאשר כוכבים בשביל החלב 🌳',
  'הדבש כמעט אף פעם לא מתקלקל — מצאו דבש בן 3,000 שנה אכיל 🍯',
  'טביעות האצבע של קואלה דומות מאוד לאלה של בני אדם 🐨',
  'הירח מתרחק מכדור הארץ בערך 3.8 ס״מ בשנה 🌙',
];

const BALL8 = [
  'כן, בטח ✅', 'לא, ממש לא ❌', 'אולי... 🤔', 'סיכוי טוב 👍',
  'אל תבנה על זה 🙅', 'שאל שוב מאוחר יותר 🔮', 'בהחלט כן 💯',
  'הכוכבים אומרים לא ⭐', 'זה נראה מבטיח 🌟', 'בספק גדול 😬',
  'כן, אבל לא היום 📅', 'התשובה בתוכך 🧘',
];

const TRUTHS = [
  'מה הדבר הכי מביך שקרה לך?',
  'מה השקר האחרון שסיפרת?',
  'על מי היה לך קראש ראשון?',
  'מה הפחד הכי גדול שלך?',
  'מה הדבר הכי מוזר שאכלת?',
  'אם היית יכול למחוק זיכרון אחד, איזה?',
  'מה ההרגל הכי מגעיל שלך?',
  'מתי בכית בפעם האחרונה ולמה?',
  'מה הדבר הכי יקר ששברת?',
  'איזה שיר אתה שומע בסתר ומתבייש?',
  'מה הדבר הראשון שהיית קונה אם זכית בלוטו?',
  'מי האדם האחרון שחיפשת בטלפון?',
];

const DARES = [
  'שלח הודעה קולית שבה אתה שר שיר ילדים 🎤',
  'שנה את תמונת הפרופיל שלך לפרצוף מצחיק לשעה 📸',
  'כתוב הודעה בלי האות א׳ שלוש פעמים ברצף ✍️',
  'שלח את התמונה האחרונה מהגלריה שלך 🖼️',
  'דבר במבטא זר בהודעה קולית של 10 שניות 🎭',
  'שלח אימוג׳י אחד שמתאר את היום שלך, בלי הסבר 😶',
  'כתוב שיר קצר על האדם שכתב לפניך 🎵',
  'שלח צילום מסך של מסך הבית שלך 📱',
  'תגיד ״אני הכי טוב״ חמש פעמים ברצף בקול רם 📣',
  'שלח הודעה לאיש קשר אקראי: ״הכלב שלי אכל את השיעורים״ 🐶',
  'צייר משהו בעיניים עצומות ושלח תמונה 🎨',
  'החלף את השם שלך בקבוצה למשהו מצחיק לשעה 😂',
];

export const QUIZ = [
  { q: 'מהי בירת צרפת?', a: ['לונדון', 'פריז', 'רומא', 'מדריד'], c: 1 },
  { q: 'כמה ימים יש בשנה מעוברת?', a: ['364', '365', '366', '367'], c: 2 },
  { q: 'איזה כוכב לכת הכי קרוב לשמש?', a: ['נוגה', 'מאדים', 'כוכב חמה', 'צדק'], c: 2 },
  { q: 'מי צייר את המונה ליזה?', a: ['ואן גוך', 'פיקאסו', 'דאלי', 'לאונרדו דה וינצ׳י'], c: 3 },
  { q: 'כמה צלעות יש למשושה?', a: ['5', '6', '7', '8'], c: 1 },
  { q: 'מהו האוקיינוס הגדול ביותר?', a: ['אטלנטי', 'הודי', 'שקט', 'ארקטי'], c: 2 },
  { q: 'באיזו שנה הוקמה מדינת ישראל?', a: ['1945', '1948', '1950', '1967'], c: 1 },
  { q: 'מהו הסמל הכימי של זהב?', a: ['Ag', 'Fe', 'Au', 'Pb'], c: 2 },
  { q: 'כמה שחקנים יש בקבוצת כדורגל על המגרש?', a: ['9', '10', '11', '12'], c: 2 },
  { q: 'איזו חיה היא הגדולה ביותר בעולם?', a: ['פיל', 'לוויתן כחול', 'ג׳ירף', 'היפופוטם'], c: 1 },
  { q: 'מהי העיר הגדולה ביותר בישראל?', a: ['חיפה', 'תל אביב', 'ירושלים', 'באר שבע'], c: 2 },
  { q: 'כמה דקות יש בשעתיים וחצי?', a: ['120', '140', '150', '180'], c: 2 },
  { q: 'איזה גז אנחנו נושמים כדי לחיות?', a: ['חנקן', 'חמצן', 'מימן', 'הליום'], c: 1 },
  { q: 'מי כתב את ״הארי פוטר״?', a: ['טולקין', 'ג׳יי קיי רולינג', 'סטיבן קינג', 'רואלד דאל'], c: 1 },
  { q: 'מהו ההר הגבוה ביותר בעולם?', a: ['קילימנג׳רו', 'אוורסט', 'מון בלאן', 'חרמון'], c: 1 },
  { q: 'כמה צבעים יש בקשת?', a: ['5', '6', '7', '8'], c: 2 },
  { q: 'איזו מדינה היא הגדולה ביותר בשטח?', a: ['קנדה', 'סין', 'ארה״ב', 'רוסיה'], c: 3 },
  { q: 'מה תוצאת 15 × 4?', a: ['45', '55', '60', '75'], c: 2 },
  { q: 'באיזה איבר בגוף מיוצר האינסולין?', a: ['כבד', 'לבלב', 'כליה', 'טחול'], c: 1 },
  { q: 'איזה ים נמצא בין ישראל לאירופה?', a: ['ים סוף', 'ים המלח', 'הים התיכון', 'ים כנרת'], c: 2 },
];

// ---------------------------------------------------------------- menu

const CATEGORIES = {
  tools: {
    title: '🧰 כלים',
    lines: [
      '/ping — בדיקת מהירות',
      '/calc 5*(3+2) — מחשבון',
      '/qr <טקסט/קישור> — קוד QR',
      '/short <קישור> — קיצור קישור',
      '/tr <טקסט> — תרגום לעברית',
      '/weather <עיר> — מזג אוויר',
      '/currency 100 USD ILS — המרת מטבע',
      '/pass [אורך] — סיסמה חזקה',
      '/uuid — מזהה ייחודי',
      '/b64 <טקסט> / /unb64 <קוד> — Base64',
      '/reverse <טקסט> — טקסט הפוך',
      '/upper / /lower <טקסט> — אותיות גדולות/קטנות',
      '/check <קישור> — בדיקת אתר',
    ],
  },
  media: {
    title: '🖼️ מדיה',
    lines: [
      '/cat — חתול אקראי 🐱',
      '/dog — כלב אקראי 🐶',
      '/tts <טקסט> — הקראה בקול 🔊',
      '/dice 🎲 /dart 🎯 /basket 🏀',
      '/football ⚽ /slot 🎰 /bowling 🎳',
    ],
  },
  groups: {
    title: '👥 קבוצות (למנהלים)',
    lines: [
      '/antilink on/off — חסימת קישורים',
      '/mute [דקות] / /unmute — השתקה (בתגובה להודעה)',
      '/kick / /ban / /unban — הרחקה וחסימה (בתגובה)',
      '/warn / /warnings / /resetwarn — אזהרות (3 = הרחקה)',
      '/pin / /unpin — נעיצה (בתגובה)',
      '/del — מחיקת הודעה (בתגובה)',
      '/admins — רשימת מנהלים',
      '/tagall — תיוג כל החברים שהבוט ראה',
      '/groupinfo — מידע על הקבוצה',
      '',
      'הבוט חייב להיות מנהל בקבוצה כדי שזה יעבוד.',
    ],
  },
  games: {
    title: '🎮 משחקים',
    lines: [
      '/quiz — חידון עם כפתורים',
      '/top — טבלת אלופי החידון',
      '/rps — אבן נייר ומספריים',
      '/guess — נחש את המספר (1–100)',
      '/coin — הטלת מטבע',
      '/random [מינימום מקסימום] — מספר אקראי',
      '/choose א, ב, ג — בחירה אקראית',
    ],
  },
  fun: {
    title: '😂 כיף',
    lines: [
      '/joke — בדיחה',
      '/quote — ציטוט',
      '/fact — עובדה מעניינת',
      '/truth / /dare — אמת או חובה',
      '/ball8 <שאלה> — כדור הבדולח',
      '/rate <משהו> — כמה אחוז זה שווה',
      '/ship שם1 שם2 — אחוזי התאמה 💘',
      '/luck — המזל שלך היום 🍀',
    ],
  },
  alita: {
    title: '🛡️ אליטה — ניהול קבוצות',
    lines: [
      '/help — כל מודולי אליטה (כפתורים)',
      '/lock / /unlock — נעילת תוכן (קישורים, מדיה...)',
      '/filter / /filters — תשובות אוטומטיות למילים',
      '/save / /get / #שם — הערות שמורות',
      '/setrules / /rules — חוקי הקבוצה',
      '/captcha on — קאפצ׳ה למצטרפים',
      '/addblacklist — מילים חסומות',
      '/approve — פטור ממסננים',
      '/newfed / /fban — פדרציות',
      '/connect — ניהול קבוצה מהפרטי',
      '/export / /import — גיבוי הגדרות',
      '',
      'הבוט חייב להיות מנהל, ופרטיות כבויה (BotFather ← /setprivacy ← Disable) כדי שהמסננים יראו את כל ההודעות.',
    ],
  },
  info: {
    title: 'ℹ️ מידע',
    lines: [
      '/menu — התפריט הזה',
      '/ping — בדיקת מהירות',
      '/id — המזהה שלך ושל הצ׳אט',
      '/userinfo — מידע עליך (או בתגובה למישהו)',
      '/groupinfo — מידע על הקבוצה',
      '/stats — סטטיסטיקות הבוט',
      '/anon — רשת אנונימית 🕸️',
      '/help — אליטה: ניהול קבוצות 🛡️',
      '/about — על הבוט',
      '',
      'אפשר עם . או / או ! לפני כל פקודה.',
      'למשל: /menu /menu !menu',
    ],
  },
};

function menuKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '🧰 כלים', callback_data: 'cat:tools' },
        { text: '🖼️ מדיה', callback_data: 'cat:media' },
      ],
      [
        { text: '👥 קבוצות', callback_data: 'cat:groups' },
        { text: '🎮 משחקים', callback_data: 'cat:games' },
      ],
      [
        { text: '😂 כיף', callback_data: 'cat:fun' },
        { text: 'ℹ️ מידע', callback_data: 'cat:info' },
      ],
      [
        { text: '🛡️ אליטה — ניהול קבוצות', callback_data: 'cat:alita' },
      ],
    ],
  };
}

function menuText(name) {
  return (
    `שלום ${name} 👋\n` +
    'אני בוט MD בטלגרם, רץ על Serverless בלי שרת.\n' +
    'בחר קטגוריה, או שלח פקודה כמו /ping\n' +
    'אפשר עם . / ! לפני כל פקודה.'
  );
}

// Commands shown in Telegram's own / menu (setMyCommands).
const BOT_COMMANDS = [
  ['start', 'התפריט הראשי'], ['menu', 'התפריט הראשי'],
  ['ping', 'בדיקת מהירות'], ['calc', 'מחשבון, למשל /calc 5*3'],
  ['qr', 'קוד QR מטקסט או קישור'], ['short', 'קיצור קישור'],
  ['tr', 'תרגום לעברית'], ['weather', 'מזג אוויר בעיר'],
  ['currency', 'המרת מטבע, למשל /currency 100 USD ILS'],
  ['pass', 'סיסמה חזקה'], ['uuid', 'מזהה ייחודי'],
  ['b64', 'קידוד Base64'], ['unb64', 'פענוח Base64'],
  ['reverse', 'טקסט הפוך'], ['upper', 'אותיות גדולות'],
  ['lower', 'אותיות קטנות'], ['check', 'בדיקת אתר'],
  ['cat', 'חתול אקראי'], ['dog', 'כלב אקראי'],
  ['tts', 'הקראת טקסט בקול'],
  ['dice', 'קובייה'], ['dart', 'חץ למטרה'], ['basket', 'כדורסל'],
  ['football', 'כדורגל'], ['slot', 'מכונת מזל'], ['bowling', 'באולינג'],
  ['quiz', 'חידון עם כפתורים'], ['top', 'טבלת אלופי החידון'],
  ['rps', 'אבן נייר ומספריים'], ['guess', 'נחש את המספר'],
  ['coin', 'הטלת מטבע'], ['random', 'מספר אקראי'],
  ['choose', 'בחירה אקראית מבין אפשרויות'],
  ['joke', 'בדיחה'], ['quote', 'ציטוט'], ['fact', 'עובדה מעניינת'],
  ['truth', 'אמת'], ['dare', 'חובה'], ['ball8', 'כדור הבדולח'],
  ['rate', 'כמה אחוז זה שווה'], ['ship', 'אחוזי התאמה'],
  ['luck', 'המזל שלך היום'],
  ['antilink', 'חסימת קישורים בקבוצה'], ['mute', 'השתקת משתמש'],
  ['unmute', 'ביטול השתקה'], ['kick', 'הרחקת משתמש'],
  ['ban', 'חסימת משתמש'], ['unban', 'ביטול חסימה'],
  ['warn', 'אזהרה למשתמש'], ['warnings', 'כמה אזהרות יש'],
  ['resetwarn', 'איפוס אזהרות'], ['pin', 'נעיצת הודעה'],
  ['unpin', 'ביטול נעיצה'], ['del', 'מחיקת הודעה'],
  ['admins', 'רשימת מנהלי הקבוצה'], ['tagall', 'תיוג כל החברים'],
  ['id', 'המזהה שלך ושל הצ׳אט'], ['userinfo', 'מידע על משתמש'],
  ['groupinfo', 'מידע על הקבוצה'], ['stats', 'סטטיסטיקות הבוט'],
  ['anon', 'רשת אנונימית: שליחה בשם קוד'], ['about', 'על הבוט'],
  ['help', 'אליטה: כל מודולי ניהול הקבוצות'],
  ['adminlist', 'רשימת מנהלים'], ['promote', 'קידום למנהל'],
  ['demote', 'הורדה ממנהל'], ['invitelink', 'קישור הזמנה לקבוצה'],
  ['lock', 'נעילת סוג תוכן'], ['unlock', 'פתיחת נעילה'],
  ['locks', 'נעילות פעילות'], ['filter', 'מסנן מילה → תשובה'],
  ['filters', 'רשימת מסננים'], ['save', 'שמירת הערה'],
  ['get', 'שליפת הערה'], ['notes', 'רשימת הערות'],
  ['rules', 'חוקי הקבוצה'], ['setrules', 'קביעת חוקים'],
  ['welcome', 'ברכת הצטרפות'], ['setwelcome', 'טקסט ברכה'],
  ['blacklists', 'מילים חסומות'], ['addblacklist', 'הוספת מילה חסומה'],
  ['captcha', 'קאפצ׳ה למצטרפים'], ['approve', 'אישור משתמש'],
  ['report', 'דיווח למנהלים'], ['connect', 'חיבור קבוצה מהפרטי'],
  ['disconnect', 'ניתוק מקבוצה'], ['settings', 'הגדרות קבוצה'],
  ['export', 'ייצוא הגדרות'], ['import', 'ייבוא הגדרות'],
  ['newfed', 'פדרציה חדשה'], ['joinfed', 'צירוף קבוצה לפדרציה'],
  ['fban', 'חסימת פדרציה'], ['purge', 'מחיקת כמה הודעות'],
  ['disable', 'השבתת פקודה'], ['enable', 'הפעלת פקודה'],
  ['info', 'מידע על משתמש'], ['github', 'מידע על ריפו'],
  ['wiki', 'ויקיפדיה'], ['ud', 'מילון סלנג'],
  ['markdownhelp', 'עזרת עיצוב'],
].map(([command, description]) => ({ command, description }));

async function registerCommands() {
  try {
    await api.setMyCommands({ commands: BOT_COMMANDS });
    await api.setChatMenuButton({ menu_button: { type: 'commands' } });
  } catch (e) {
    // Menu registration is best-effort; the bot works without it.
  }
}

async function sendMenu(message) {
  await registerCommands();
  await send(message.chat.id, menuText(displayName(message.from)), {
    reply_markup: menuKeyboard(),
  });
}

// ---------------------------------------------------------------- calculator
// Safe recursive-descent evaluator: + - * / % ^ ( ) unary -, sqrt/abs/round/
// floor/ceil, pi, e. No eval.

function calcExpr(input) {
  const s = String(input).replace(/,/g, '.').replace(/×/g, '*').replace(/÷/g, '/');
  let pos = 0;

  function peek() {
    while (s[pos] === ' ') pos++;
    return s[pos];
  }
  function parseExpr() {
    let v = parseTerm();
    for (;;) {
      const c = peek();
      if (c === '+') { pos++; v += parseTerm(); }
      else if (c === '-') { pos++; v -= parseTerm(); }
      else return v;
    }
  }
  function parseTerm() {
    let v = parseFactor();
    for (;;) {
      const c = peek();
      if (c === '*') { pos++; v *= parseFactor(); }
      else if (c === '/') {
        pos++;
        const d = parseFactor();
        if (d === 0) throw new Error('חלוקה באפס');
        v /= d;
      } else if (c === '%') { pos++; v %= parseFactor(); }
      else return v;
    }
  }
  function parseFactor() {
    let v = parseUnary();
    if (peek() === '^') {
      pos++;
      v = Math.pow(v, parseFactor());
    }
    return v;
  }
  function parseUnary() {
    const c = peek();
    if (c === '-') { pos++; return -parseUnary(); }
    if (c === '+') { pos++; return parseUnary(); }
    return parsePrimary();
  }
  function parsePrimary() {
    const c = peek();
    if (c === '(') {
      pos++;
      const v = parseExpr();
      if (peek() !== ')') throw new Error('חסר סוגר סוגר');
      pos++;
      return v;
    }
    const rest = s.slice(pos);
    const num = rest.match(/^\d*\.?\d+/);
    if (num) {
      pos += num[0].length;
      return parseFloat(num[0]);
    }
    const word = rest.match(/^[a-zA-Z]+/);
    if (word) {
      const name = word[0].toLowerCase();
      pos += word[0].length;
      if (name === 'pi') return Math.PI;
      if (name === 'e') return Math.E;
      const fns = {
        sqrt: Math.sqrt, abs: Math.abs, round: Math.round,
        floor: Math.floor, ceil: Math.ceil,
      };
      if (fns[name]) {
        if (peek() !== '(') throw new Error('חסר סוגר אחרי ' + name);
        pos++;
        const v = parseExpr();
        if (peek() !== ')') throw new Error('חסר סוגר סוגר');
        pos++;
        return fns[name](v);
      }
      throw new Error('לא מכיר: ' + name);
    }
    throw new Error('ביטוי לא תקין');
  }

  const result = parseExpr();
  if (peek() !== undefined) throw new Error('ביטוי לא תקין');
  if (!Number.isFinite(result)) throw new Error('התוצאה לא מספר תקין');
  return Math.round(result * 1e10) / 1e10;
}

// ---------------------------------------------------------------- base64 (UTF-8 safe, own implementation)

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? '=' : B64[c & 63];
  }
  return out;
}

function b64decode(str) {
  const clean = String(str).replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) {
    throw new Error('קוד Base64 לא תקין');
  }
  const bytes = [];
  for (let i = 0; i < clean.length; i += 4) {
    const v = [...clean.slice(i, i + 4)].map((ch) =>
      ch === '=' ? 0 : B64.indexOf(ch),
    );
    bytes.push((v[0] << 2) | (v[1] >> 4));
    if (clean[i + 2] !== '=' && clean[i + 2] !== undefined) {
      bytes.push(((v[1] & 15) << 4) | (v[2] >> 2));
    }
    if (clean[i + 3] !== '=' && clean[i + 3] !== undefined) {
      bytes.push(((v[2] & 3) << 6) | v[3]);
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

// ---------------------------------------------------------------- tools

async function cmdPing(message) {
  const started = Date.now();
  const me = await api.getMe();
  botIdCache = me.id;
  await reply(
    message,
    `פונג 🏓\nאני @${me.username}\nזמן תגובה: ${Date.now() - started} מילישניות`,
  );
}

async function cmdCalc(message, args) {
  if (!args) return reply(message, 'שימוש: /calc 5*(3+2)');
  try {
    await reply(message, `🧮 ${args} = ${calcExpr(args)}`);
  } catch (e) {
    await reply(message, '❌ ' + e.message + '\nדוגמה: /calc sqrt(16)+2^3');
  }
}

async function cmdQr(message, args) {
  if (!args) return reply(message, 'שימוש: /qr <טקסט או קישור>');
  try {
    const bytes = await fetchBytes(
      'https://api.qrserver.com/v1/create-qr-code/?size=512x512&margin=10&data=' +
        encodeURIComponent(args),
      UA,
    );
    await api.sendPhoto({
      chat_id: message.chat.id,
      photo: new InputFile(bytes, 'qr.png', { type: 'image/png' }),
      caption: 'קוד QR עבור: ' + args.slice(0, 100),
    });
  } catch {
    await reply(message, '❌ לא הצלחתי ליצור QR, נסה שוב.');
  }
}

function normalizeUrl(raw) {
  let u = String(raw).trim();
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  return new URL(u);
}

async function cmdShort(message, args) {
  if (!args) return reply(message, 'שימוש: /short <קישור>');
  let url;
  try {
    url = normalizeUrl(args).href;
  } catch {
    return reply(message, '❌ זה לא קישור תקין.');
  }
  const services = [
    'https://is.gd/create.php?format=simple&url=' + encodeURIComponent(url),
    'https://tinyurl.com/api-create.php?url=' + encodeURIComponent(url),
  ];
  for (const svc of services) {
    try {
      const short = (await fetchText(svc, UA)).trim();
      if (/^https?:\/\//.test(short)) {
        return reply(message, '🔗 הקישור הקצר:\n' + short);
      }
    } catch { /* try next */ }
  }
  await reply(message, '❌ שירות הקיצור לא זמין כרגע, נסה מאוחר יותר.');
}

async function cmdTranslate(message, args) {
  if (!args) return reply(message, 'שימוש: /tr <טקסט לתרגום לעברית>');
  // Primary: MyMemory (no key). Fallback: Google translate_a (no key).
  try {
    const data = await fetchJson(
      'https://api.mymemory.translated.net/get?q=' +
        encodeURIComponent(args) +
        '&langpair=autodetect%7Che',
      UA,
    );
    const t = data?.responseData?.translatedText;
    if (t && !/MYMEMORY WARNING/i.test(t)) {
      return reply(message, '🌐 ' + t);
    }
    throw new Error('quota');
  } catch { /* fall through */ }
  try {
    const data = await fetchJson(
      'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=he&dt=t&q=' +
        encodeURIComponent(args),
      UA,
    );
    const t = (data?.[0] ?? []).map((seg) => seg?.[0] ?? '').join('');
    if (t) return reply(message, '🌐 ' + t);
    throw new Error('empty');
  } catch {
    await reply(message, '❌ שירות התרגום לא זמין כרגע, נסה מאוחר יותר.');
  }
}

async function cmdWeather(message, args) {
  if (!args) return reply(message, 'שימוש: /weather <עיר>\nלמשל: /weather תל אביב');
  try {
    const data = await fetchJson(
      'https://wttr.in/' + encodeURIComponent(args) + '?format=j1&lang=he',
      UA,
    );
    const cur = data?.current_condition?.[0];
    if (!cur) throw new Error('no data');
    const desc = cur.lang_he?.[0]?.value ?? cur.weatherDesc?.[0]?.value ?? '';
    const area = data?.nearest_area?.[0]?.areaName?.[0]?.value ?? args;
    await reply(
      message,
      `🌤️ מזג אוויר ב${area}:\n` +
        `${desc}\n` +
        `🌡️ ${cur.temp_C}° (מרגיש כמו ${cur.FeelsLikeC}°)\n` +
        `💧 לחות: ${cur.humidity}%\n` +
        `💨 רוח: ${cur.windspeedKmph} קמ״ש`,
    );
  } catch {
    await reply(message, '❌ לא מצאתי מזג אוויר לעיר הזו. נסה שם באנגלית, למשל: /weather Tel Aviv');
  }
}

async function cmdCurrency(message, args) {
  const parts = args.toUpperCase().split(/\s+/).filter(Boolean);
  let amount = 1;
  let from;
  let to;
  if (parts.length === 3 && !Number.isNaN(parseFloat(parts[0]))) {
    amount = parseFloat(parts[0]);
    from = parts[1];
    to = parts[2];
  } else if (parts.length === 2) {
    from = parts[0];
    to = parts[1];
  }
  if (!from || !to || !/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) {
    return reply(message, 'שימוש: /currency 100 USD ILS\nקודי מטבע: USD, ILS, EUR, GBP...');
  }
  try {
    const data = await fetchJson(
      `https://api.frankfurter.dev/v1/latest?amount=${amount}&base=${from}&symbols=${to}`,
      UA,
    );
    const rate = data?.rates?.[to];
    if (rate === undefined) throw new Error('no rate');
    await reply(message, `💱 ${amount} ${from} = ${rate} ${to}\n(שער נכון ל־${data.date})`);
  } catch {
    await reply(message, '❌ לא הצלחתי להמיר. בדוק את קודי המטבע, למשל USD ILS.');
  }
}

async function cmdPass(message, args) {
  let len = parseInt(args, 10);
  if (Number.isNaN(len)) len = 16;
  len = Math.min(64, Math.max(6, len));
  const chars =
    'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%^&*';
  const bytes = randomBytes(len);
  const pass = [...bytes].map((b) => chars[b % chars.length]).join('');
  await reply(message, `🔐 סיסמה באורך ${len}:\n<code>${esc(pass)}</code>`, {
    parse_mode: 'HTML',
  });
}

async function cmdUuid(message) {
  let uuid;
  if (globalThis.crypto?.randomUUID) {
    uuid = globalThis.crypto.randomUUID();
  } else {
    const b = randomBytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  await reply(message, '🆔 ' + uuid);
}

async function cmdCheck(message, args) {
  if (!args) return reply(message, 'שימוש: /check <קישור>');
  let url;
  try {
    url = normalizeUrl(args);
  } catch {
    return reply(message, '❌ זה לא קישור תקין.');
  }
  if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname)) {
    return reply(message, '❌ אי אפשר לבדוק כתובות פנימיות.');
  }
  const started = Date.now();
  try {
    const res = await fetch(url.href, UA);
    const ms = Date.now() - started;
    const ok = res.ok ? '✅ עובד' : '⚠️ החזיר שגיאה';
    await reply(
      message,
      `${ok}\n${url.href}\nסטטוס: ${res.status}\nזמן תגובה: ${ms} מילישניות` +
        (res.url && res.url !== url.href ? `\nהפנה אל: ${res.url}` : ''),
    );
  } catch {
    await reply(message, `❌ האתר לא מגיב:\n${url.href}`);
  }
}

// ---------------------------------------------------------------- media & fun

async function cmdCat(message) {
  try {
    const data = await fetchJson('https://api.thecatapi.com/v1/images/search', UA);
    const url = data?.[0]?.url;
    if (!url) throw new Error('empty');
    await api.sendPhoto({ chat_id: message.chat.id, photo: url, caption: '🐱' });
  } catch {
    await reply(message, '❌ החתול ברח, נסה שוב.');
  }
}

async function cmdDog(message) {
  try {
    const data = await fetchJson('https://dog.ceo/api/breeds/image/random', UA);
    if (!data?.message) throw new Error('empty');
    await api.sendPhoto({ chat_id: message.chat.id, photo: data.message, caption: '🐶' });
  } catch {
    await reply(message, '❌ הכלב ברח, נסה שוב.');
  }
}

async function cmdTts(message, args) {
  if (!args) return reply(message, 'שימוש: /tts <טקסט להקראה>');
  if (args.length > 200) {
    return reply(message, '❌ הטקסט ארוך מדי, עד 200 תווים.');
  }
  try {
    const bytes = await fetchBytes(
      'https://translate.google.com/translate_tts?ie=UTF-8&tl=he&client=tw-ob&q=' +
        encodeURIComponent(args),
      UA,
    );
    await api.sendAudio({
      chat_id: message.chat.id,
      audio: new InputFile(bytes, 'tts.mp3', { type: 'audio/mpeg' }),
      caption: '🔊 ' + args.slice(0, 100),
    });
  } catch {
    await reply(message, '❌ ההקראה נכשלה, נסה שוב.');
  }
}

const DICE_EMOJI = {
  dice: '🎲', dart: '🎯', basket: '🏀',
  football: '⚽', slot: '🎰', bowling: '🎳',
};

async function cmdDice(message, kind) {
  await api.sendDice({ chat_id: message.chat.id, emoji: DICE_EMOJI[kind] });
}

// ---------------------------------------------------------------- games

async function cmdQuiz(message) {
  const chatId = message.chat.id;
  const active = await kv.get(`quiz:${chatId}`);
  if (active) {
    return reply(message, '⏳ כבר יש חידון פעיל בצ׳אט הזה, ענה עליו קודם!');
  }
  const idx = Math.floor(Math.random() * QUIZ.length);
  const q = QUIZ[idx];
  await kv.set(`quiz:${chatId}`, { idx, tried: [] }, { ttl: 300 });
  const buttons = q.a.map((text, i) => [
    { text, callback_data: `quiz:${i}` },
  ]);
  await send(chatId, `🧠 חידון:\n${q.q}`, {
    reply_markup: { inline_keyboard: buttons },
  });
}

async function onQuizAnswer(query, answerIdx) {
  const chatId = query.message.chat.id;
  const state = await kv.get(`quiz:${chatId}`);
  if (!state) {
    return api.answerCallbackQuery({
      callback_query_id: query.id,
      text: 'החידון הזה כבר נגמר',
      show_alert: true,
    });
  }
  const q = QUIZ[state.idx];
  const user = query.from;

  if (answerIdx !== q.c) {
    if (!state.tried.includes(user.id)) {
      state.tried.push(user.id);
      await kv.set(`quiz:${chatId}`, state, { ttl: 300 });
    }
    return api.answerCallbackQuery({
      callback_query_id: query.id,
      text: '❌ טעות! נסה שוב או תן לאחרים',
      show_alert: true,
    });
  }

  await kv.delete(`quiz:${chatId}`);
  await api.answerCallbackQuery({ callback_query_id: query.id, text: '✅ נכון!' });

  // Score: +10 points, count the win.
  await db
    .insert(users)
    .values({
      id: user.id, name: displayName(user),
      username: user.username ?? null, msgs: 0, quizScore: 10, quizPlayed: 1,
    })
    .onConflictDoUpdate({
      target: users.id,
      set: {
        quizScore: sql`${users.quizScore} + 10`,
        quizPlayed: sql`${users.quizPlayed} + 1`,
      },
    })
    .run();

  try {
    await api.editMessageText({
      chat_id: chatId,
      message_id: query.message.message_id,
      text:
        `🧠 ${q.q}\n✅ התשובה: ${q.a[q.c]}\n` +
        `🏆 ${displayName(user)} ענה נכון וקיבל 10 נקודות!\n` +
        'שלח /quiz לשאלה הבאה, /top לטבלה',
    });
  } catch { /* message may be too old to edit */ }
}

async function cmdTop(message) {
  const rows = await db
    .select()
    .from(users)
    .orderBy(desc(users.quizScore))
    .limit(10)
    .all();
  const ranked = rows.filter((r) => r.quizScore > 0);
  if (!ranked.length) {
    return reply(message, '🏆 עוד אין אלופים. שלח /quiz והיה הראשון!');
  }
  const medals = ['🥇', '🥈', '🥉'];
  const lines = ranked.map(
    (r, i) => `${medals[i] ?? `${i + 1}.`} ${r.name ?? 'משתמש'} — ${r.quizScore} נקודות`,
  );
  await reply(message, '🏆 אלופי החידון:\n' + lines.join('\n'));
}

const RPS = {
  rock: { label: 'אבן 🪨', beats: 'scissors' },
  paper: { label: 'נייר 📄', beats: 'rock' },
  scissors: { label: 'מספריים ✂️', beats: 'paper' },
};

async function cmdRps(message) {
  await send(message.chat.id, '✊ אבן נייר ומספריים — בחר:', {
    reply_markup: {
      inline_keyboard: [[
        { text: '🪨 אבן', callback_data: 'rps:rock' },
        { text: '📄 נייר', callback_data: 'rps:paper' },
        { text: '✂️ מספריים', callback_data: 'rps:scissors' },
      ]],
    },
  });
}

async function onRps(query, choice) {
  const botChoice = pick(Object.keys(RPS));
  const mine = RPS[choice];
  const bots = RPS[botChoice];
  let result;
  if (choice === botChoice) result = '🤝 תיקו!';
  else if (mine.beats === botChoice) result = '🎉 ניצחת!';
  else result = '😎 אני ניצחתי!';
  await api.answerCallbackQuery({ callback_query_id: query.id });
  await send(
    query.message.chat.id,
    `${displayName(query.from)}: ${mine.label}\nאני: ${bots.label}\n${result}`,
  );
}

async function cmdGuess(message) {
  const key = `guess:${message.chat.id}:${message.from.id}`;
  await kv.set(key, { n: randInt(1, 100), tries: 0 }, { ttl: 600 });
  await reply(
    message,
    '🔢 חשבתי על מספר בין 1 ל־100.\nשלח מספר ואגיד אם גבוה או נמוך. בהצלחה!',
  );
}

// Returns true if the message was consumed as a guess.
async function maybeGuess(message, text) {
  if (!/^\d{1,3}$/.test(text)) return false;
  const key = `guess:${message.chat.id}:${message.from.id}`;
  const state = await kv.get(key);
  if (!state) return false;
  const guess = parseInt(text, 10);
  state.tries += 1;
  if (guess === state.n) {
    await kv.delete(key);
    await reply(
      message,
      `🎉 בול! המספר היה ${state.n}.\nניחשת ב־${state.tries} ניסיונות.`,
    );
  } else {
    await kv.set(key, state, { ttl: 600 });
    await reply(
      message,
      guess < state.n
        ? `⬆️ גבוה יותר (ניסיון ${state.tries})`
        : `⬇️ נמוך יותר (ניסיון ${state.tries})`,
    );
  }
  return true;
}

// ---------------------------------------------------------------- fun & info

async function cmdStats(message) {
  const [userCount, groupCount, allUsers] = await Promise.all([
    db.$count(users),
    db.$count(groups),
    db.select().from(users).all(),
  ]);
  const totalMsgs = allUsers.reduce((sum, u) => sum + (u.msgs ?? 0), 0);
  await reply(
    message,
    '📊 סטטיסטיקות הבוט:\n' +
      `👤 משתמשים: ${userCount}\n` +
      `👥 קבוצות: ${groupCount}\n` +
      `💬 הודעות שנראו: ${totalMsgs}`,
  );
}

async function cmdUserInfo(message) {
  const target = message.reply_to_message?.from ?? message.from;
  const row = await db.select().from(users).where(eq(users.id, target.id)).get();
  await reply(
    message,
    `👤 ${displayName(target)}\n` +
      `🆔 ${target.id}\n` +
      (target.username ? `🔗 @${target.username}\n` : '') +
      `💬 הודעות שהבוט ראה: ${row?.msgs ?? 0}\n` +
      `🧠 נקודות חידון: ${row?.quizScore ?? 0}`,
  );
}

async function cmdGroupInfo(message) {
  const chat = message.chat;
  if (chat.type === 'private') {
    return reply(message, 'ℹ️ זה צ׳אט פרטי. שלח /id למזהים.');
  }
  const row = await db.select().from(groups).where(eq(groups.id, chat.id)).get();
  let memberCount = '?';
  try {
    memberCount = await api.getChatMemberCount({ chat_id: chat.id });
  } catch { /* keep ? */ }
  await reply(
    message,
    `👥 ${chat.title ?? 'קבוצה'}\n` +
      `🆔 ${chat.id}\n` +
      `👤 חברים: ${memberCount}\n` +
      `💬 הודעות שהבוט ראה: ${row?.msgs ?? 0}\n` +
      `🔗 חסימת קישורים: ${row?.antilink ? 'פעילה ✅' : 'כבויה ❌'}`,
  );
}

// ---------------------------------------------------------------- groups

const isGroup = (message) =>
  message.chat.type === 'group' || message.chat.type === 'supergroup';

async function memberStatus(chatId, userId) {
  try {
    const m = await api.getChatMember({ chat_id: chatId, user_id: userId });
    return m.status;
  } catch {
    return 'left';
  }
}

const isAdminStatus = (s) => s === 'administrator' || s === 'creator';

// Gate for admin commands. Sends a Hebrew error and returns false if blocked.
async function requireAdmin(message, { needBotAdmin = true } = {}) {
  if (!isGroup(message)) {
    await reply(message, '👥 הפקודה הזו עובדת רק בקבוצות.');
    return false;
  }
  const senderStatus = await memberStatus(message.chat.id, message.from.id);
  if (!isAdminStatus(senderStatus)) {
    await reply(message, '⛔ רק מנהלי הקבוצה יכולים להשתמש בפקודה הזו.');
    return false;
  }
  if (needBotAdmin) {
    const myStatus = await memberStatus(message.chat.id, await botId());
    if (!isAdminStatus(myStatus)) {
      await reply(
        message,
        '⚠️ אני לא מנהל בקבוצה הזו. תן לי הרשאת מנהל ואז אוכל לעזור.',
      );
      return false;
    }
  }
  return true;
}

function replyTarget(message) {
  return message.reply_to_message?.from ?? null;
}

async function needTarget(message) {
  const target = replyTarget(message);
  if (!target) {
    await reply(message, '↩️ הגב להודעה של המשתמש ואז שלח את הפקודה.');
    return null;
  }
  if (target.is_bot) {
    await reply(message, '🤖 אי אפשר לעשות את זה לבוט.');
    return null;
  }
  return target;
}

const FULL_PERMS = {
  can_send_messages: true,
  can_send_audios: true,
  can_send_documents: true,
  can_send_photos: true,
  can_send_videos: true,
  can_send_video_notes: true,
  can_send_voice_notes: true,
  can_send_polls: true,
  can_send_other_messages: true,
  can_add_web_page_previews: true,
  can_change_info: false,
  can_invite_users: true,
  can_pin_messages: false,
  can_manage_topics: false,
};

const NO_PERMS = Object.fromEntries(
  Object.keys(FULL_PERMS).map((k) => [k, false]),
);

async function cmdAntilink(message, args, groupRow) {
  if (!(await requireAdmin(message))) return;
  const arg = args.trim().toLowerCase();
  if (arg !== 'on' && arg !== 'off') {
    const state = groupRow?.antilink ? 'פעילה ✅' : 'כבויה ❌';
    return reply(
      message,
      `🔗 חסימת קישורים כרגע: ${state}\nשימוש: /antilink on / /antilink off`,
    );
  }
  await db
    .update(groups)
    .set({ antilink: arg === 'on' ? 1 : 0 })
    .where(eq(groups.id, message.chat.id))
    .run();
  await reply(
    message,
    arg === 'on'
      ? '🔗 חסימת קישורים הופעלה. קישורים של מי שאינו מנהל יימחקו.'
      : '🔗 חסימת קישורים כובתה.',
  );
}

const LINK_RE =
  /(https?:\/\/|www\.|t\.me\/|telegram\.me\/|bit\.ly\/|tinyurl\.com\/|is\.gd\/)/i;

function hasLink(message) {
  if (message.text && LINK_RE.test(message.text)) return true;
  if (message.caption && LINK_RE.test(message.caption)) return true;
  const entities = [...(message.entities ?? []), ...(message.caption_entities ?? [])];
  return entities.some((e) => e.type === 'url' || e.type === 'text_link');
}

// Returns true if the message was deleted by antilink.
async function enforceAntilink(message, groupRow) {
  if (!groupRow?.antilink || !isGroup(message)) return false;
  if (!hasLink(message)) return false;
  const status = await memberStatus(message.chat.id, message.from.id);
  if (isAdminStatus(status)) return false;
  try {
    await api.deleteMessage({
      chat_id: message.chat.id,
      message_id: message.message_id,
    });
    await send(
      message.chat.id,
      `🔗 ${displayName(message.from)}, קישורים אסורים בקבוצה הזו. ההודעה נמחקה.`,
    );
    return true;
  } catch {
    return false;
  }
}

async function cmdMute(message, args) {
  if (!(await requireAdmin(message))) return;
  const target = await needTarget(message);
  if (!target) return;
  const minutes = parseInt(args, 10);
  const params = {
    chat_id: message.chat.id,
    user_id: target.id,
    permissions: NO_PERMS,
  };
  if (!Number.isNaN(minutes) && minutes > 0) {
    params.until_date = Math.floor(Date.now() / 1000) + minutes * 60;
  }
  try {
    await api.restrictChatMember(params);
    await reply(
      message,
      `🔇 ${displayName(target)} הושתק` +
        (params.until_date ? ` ל־${minutes} דקות.` : ' עד הודעה חדשה.'),
    );
  } catch (e) {
    await reply(message, '❌ ההשתקה נכשלה: ' + (e.description ?? e.message));
  }
}

async function cmdUnmute(message) {
  if (!(await requireAdmin(message))) return;
  const target = await needTarget(message);
  if (!target) return;
  try {
    await api.restrictChatMember({
      chat_id: message.chat.id,
      user_id: target.id,
      permissions: FULL_PERMS,
    });
    await reply(message, `🔊 ${displayName(target)} יכול לכתוב שוב.`);
  } catch (e) {
    await reply(message, '❌ ביטול ההשתקה נכשל: ' + (e.description ?? e.message));
  }
}

async function cmdKick(message) {
  if (!(await requireAdmin(message))) return;
  const target = await needTarget(message);
  if (!target) return;
  try {
    await api.banChatMember({ chat_id: message.chat.id, user_id: target.id });
    await api.unbanChatMember({
      chat_id: message.chat.id,
      user_id: target.id,
      only_if_banned: true,
    });
    await reply(message, `👢 ${displayName(target)} הורחק מהקבוצה.`);
  } catch (e) {
    await reply(message, '❌ ההרחקה נכשלה: ' + (e.description ?? e.message));
  }
}

async function cmdBan(message) {
  if (!(await requireAdmin(message))) return;
  const target = await needTarget(message);
  if (!target) return;
  try {
    await api.banChatMember({ chat_id: message.chat.id, user_id: target.id });
    await reply(message, `🚫 ${displayName(target)} נחסם מהקבוצה.`);
  } catch (e) {
    await reply(message, '❌ החסימה נכשלה: ' + (e.description ?? e.message));
  }
}

async function cmdUnban(message) {
  if (!(await requireAdmin(message))) return;
  const target = await needTarget(message);
  if (!target) return;
  try {
    await api.unbanChatMember({
      chat_id: message.chat.id,
      user_id: target.id,
      only_if_banned: true,
    });
    await reply(message, `✅ החסימה של ${displayName(target)} הוסרה.`);
  } catch (e) {
    await reply(message, '❌ הסרת החסימה נכשלה: ' + (e.description ?? e.message));
  }
}

async function cmdWarn(message) {
  if (!(await requireAdmin(message))) return;
  const target = await needTarget(message);
  if (!target) return;
  const id = `${message.chat.id}:${target.id}`;
  const [row] = await db
    .insert(warnings)
    .values({ id, groupId: message.chat.id, userId: target.id, count: 1 })
    .onConflictDoUpdate({
      target: warnings.id,
      set: { count: sql`${warnings.count} + 1` },
    })
    .returning()
    .run();

  if (row.count >= 3) {
    await db.delete(warnings).where(eq(warnings.id, id)).run();
    try {
      await api.banChatMember({ chat_id: message.chat.id, user_id: target.id });
      await api.unbanChatMember({
        chat_id: message.chat.id,
        user_id: target.id,
        only_if_banned: true,
      });
      await reply(
        message,
        `⚠️ ${displayName(target)} הגיע ל־3 אזהרות והורחק מהקבוצה.`,
      );
    } catch (e) {
      await reply(
        message,
        `⚠️ ${displayName(target)} הגיע ל־3 אזהרות, אבל ההרחקה נכשלה: ` +
          (e.description ?? e.message),
      );
    }
    return;
  }
  await reply(message, `⚠️ ${displayName(target)} קיבל אזהרה (${row.count}/3).`);
}

async function cmdWarnings(message) {
  if (!isGroup(message)) return reply(message, '👥 הפקודה הזו עובדת רק בקבוצות.');
  const target = replyTarget(message) ?? message.from;
  const row = await db
    .select()
    .from(warnings)
    .where(
      and(
        eq(warnings.groupId, message.chat.id),
        eq(warnings.userId, target.id),
      ),
    )
    .get();
  await reply(message, `⚠️ ל${displayName(target)} יש ${row?.count ?? 0}/3 אזהרות.`);
}

async function cmdResetWarn(message) {
  if (!(await requireAdmin(message))) return;
  const target = await needTarget(message);
  if (!target) return;
  await db
    .delete(warnings)
    .where(eq(warnings.id, `${message.chat.id}:${target.id}`))
    .run();
  await reply(message, `✅ האזהרות של ${displayName(target)} אופסו.`);
}

async function cmdPin(message) {
  if (!(await requireAdmin(message))) return;
  if (!message.reply_to_message) {
    return reply(message, '↩️ הגב להודעה שרוצים לנעוץ.');
  }
  try {
    await api.pinChatMessage({
      chat_id: message.chat.id,
      message_id: message.reply_to_message.message_id,
      disable_notification: true,
    });
    await reply(message, '📌 ההודעה ננעצה.');
  } catch (e) {
    await reply(message, '❌ הנעיצה נכשלה: ' + (e.description ?? e.message));
  }
}

async function cmdUnpin(message) {
  if (!(await requireAdmin(message))) return;
  try {
    const params = { chat_id: message.chat.id };
    if (message.reply_to_message) {
      params.message_id = message.reply_to_message.message_id;
    }
    await api.unpinChatMessage(params);
    await reply(message, '📌 הנעיצה הוסרה.');
  } catch (e) {
    await reply(message, '❌ הסרת הנעיצה נכשלה: ' + (e.description ?? e.message));
  }
}

async function cmdDelete(message) {
  if (!(await requireAdmin(message))) return;
  if (!message.reply_to_message) {
    return reply(message, '↩️ הגב להודעה שרוצים למחוק.');
  }
  try {
    await api.deleteMessage({
      chat_id: message.chat.id,
      message_id: message.reply_to_message.message_id,
    });
    await api.deleteMessage({
      chat_id: message.chat.id,
      message_id: message.message_id,
    });
  } catch (e) {
    await reply(message, '❌ המחיקה נכשלה: ' + (e.description ?? e.message));
  }
}

async function cmdAdmins(message) {
  if (!isGroup(message)) return reply(message, '👥 הפקודה הזו עובדת רק בקבוצות.');
  try {
    const admins = await api.getChatAdministrators({ chat_id: message.chat.id });
    const lines = admins.map(
      (a) =>
        `${a.status === 'creator' ? '👑' : '🛡️'} ${displayName(a.user)}` +
        (a.user.username ? ` (@${a.user.username})` : ''),
    );
    await reply(message, '🛡️ מנהלי הקבוצה:\n' + lines.join('\n'));
  } catch {
    await reply(message, '❌ לא הצלחתי להביא את רשימת המנהלים.');
  }
}

async function cmdTagAll(message, args) {
  if (!(await requireAdmin(message, { needBotAdmin: false }))) return;
  const rows = await db
    .select()
    .from(members)
    .where(eq(members.groupId, message.chat.id))
    .limit(50)
    .all();
  if (!rows.length) {
    return reply(message, '👥 עוד לא ראיתי חברים מדברים בקבוצה הזו.');
  }
  const mentions = rows
    .map((r) => `<a href="tg://user?id=${r.userId}">${esc(r.name ?? 'חבר')}</a>`)
    .join(' ');
  await send(
    message.chat.id,
    `📣 ${esc(args || 'כולם לכאן!')}\n${mentions}`,
    { parse_mode: 'HTML' },
  );
}

async function handleWelcome(message) {
  const newcomers = (message.new_chat_members ?? []).filter((u) => !u.is_bot);
  for (const user of newcomers) {
    await send(
      message.chat.id,
      `👋 ברוך הבא ${displayName(user)} ל${message.chat.title ?? 'קבוצה'}!\n` +
        'שלח /menu כדי לראות מה אני יודע לעשות.',
    );
  }
}

// ---------------------------------------------------------------- anonymous relay
// Messages hop through background tasks with random delays before delivery,
// so sender and recipient only ever see each other's codename.

const ANON_WORDS = [
  'צל', 'רוח', 'ערפל', 'כוכב', 'ירח', 'גל', 'ענן', 'ברק',
  'נוצה', 'אבן', 'חול', 'לילה', 'שחר', 'הד', 'ניצוץ', 'שביל',
];

const ANON_HELP =
  '🕸️ רשת אנונימית\n\n' +
  '/anon — שם הקוד שלך\n' +
  '/anon send <שם־קוד> <טקסט> — שליחה אנונימית\n' +
  '/anon name <שם־קוד־חדש> — החלפת שם קוד\n' +
  '/anon block <שם־קוד> — חסימה\n' +
  '/anon unblock <שם־קוד> — ביטול חסימה\n' +
  '/anon off / /anon on — עצירת / חידוש קבלה\n' +
  '/anon wipe — מחיקת החשבון האנונימי וההודעות בתור\n\n' +
  'ההודעה קופצת כמה תחנות עם עיכובים אקראיים לפני שהיא מגיעה, ' +
  'והצד השני רואה רק את שם הקוד שלך.\n' +
  'בכנות: הבוט עצמו מחזיק את המיפוי בין שם קוד למשתמש, אז זה לא Tor. ' +
  'מי ששולט בבוט יכול לדעת מי שלח.';

async function anonById(userId) {
  return db.select().from(anonUsers).where(eq(anonUsers.id, userId)).get();
}

async function anonByCode(codename) {
  return db.select().from(anonUsers).where(eq(anonUsers.codename, codename)).get();
}

async function ensureAnonUser(userId) {
  const existing = await anonById(userId);
  if (existing) return existing;
  for (let i = 0; i < 50; i++) {
    const codename = `${pick(ANON_WORDS)}־${randInt(10, 99)}`;
    if (await anonByCode(codename)) continue;
    const row = {
      id: userId, codename, enabled: 1, blocked: '',
      created: Math.floor(Date.now() / 1000),
    };
    await db.insert(anonUsers).values(row).run();
    return row;
  }
  return null;
}

const anonBlockedList = (row) =>
  String(row?.blocked ?? '').split(',').map((s) => s.trim()).filter(Boolean);

// Queue a message into the relay. Returns an error string, or null on success.
async function queueAnon(sender, toCode, body) {
  const text = String(body ?? '').trim();
  if (!text || text.length > 1000) return 'הטקסט חייב להיות בין 1 ל־1000 תווים.';
  if (toCode === sender.codename) return 'אי אפשר לשלוח לעצמך 🕸️';
  const recipient = await anonByCode(toCode);
  if (!recipient) return `אין שם קוד כזה ברשת: ${toCode}`;
  if (!recipient.enabled) return 'הנמען כיבה קבלה כרגע.';
  if (anonBlockedList(recipient).includes(sender.codename)) {
    return 'ההודעה לא נשלחה.';
  }
  const sent = await kv.incr(`anonRate:${sender.id}`, 1, { ttl: 3600 });
  if (sent > 10) return 'הגעת למגבלה: 10 הודעות אנונימיות בשעה. נסה מאוחר יותר.';
  const token = [...randomBytes(16)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  await db.insert(anonQueue).values({
    id: token, fromCode: sender.codename, toCode, body: text, hops: 3,
    created: Math.floor(Date.now() / 1000),
  }).run();
  await tasks.enqueue('anonHop', { token }, { delay: randInt(15, 45) });
  return null;
}

export async function handleAnonHop(input) {
  const token = input?.token;
  if (!token) return;
  // Opportunistic cleanup of week-old rows (delivered rows kept for replies).
  try {
    const cutoff = Math.floor(Date.now() / 1000) - 7 * 24 * 3600;
    const rows = await db.select().from(anonQueue).all();
    let removed = 0;
    for (const r of rows) {
      if (r.id !== token && r.created < cutoff && removed < 20) {
        await db.delete(anonQueue).where(eq(anonQueue.id, r.id)).run();
        removed++;
      }
    }
  } catch { /* cleanup is best-effort */ }

  const row = await db.select().from(anonQueue).where(eq(anonQueue.id, token)).get();
  if (!row || row.hops < 1) return;

  if (row.hops > 1) {
    await db.update(anonQueue).set({ hops: row.hops - 1 })
      .where(eq(anonQueue.id, token)).run();
    await tasks.enqueue('anonHop', { token }, { delay: randInt(15, 45) });
    return;
  }

  // Final hop: deliver, then wipe the stored body. The row stays (without
  // content) so the reply button can route back to the sender's codename.
  const recipient = await anonByCode(row.toCode);
  const deliverable = recipient && recipient.enabled &&
    !anonBlockedList(recipient).includes(row.fromCode);
  if (deliverable) {
    await send(recipient.id, `🕸️ הודעה אנונימית מאת ${row.fromCode}:\n\n${row.body}`, {
      reply_markup: {
        inline_keyboard: [[
          { text: '↩️ השב אנונימית', callback_data: `anonreply:${token}` },
        ]],
      },
    });
  }
  await db.update(anonQueue).set({ body: '', hops: 0 })
    .where(eq(anonQueue.id, token)).run();
}

async function cmdAnon(message, args) {
  if (message.chat.type !== 'private') {
    return reply(message, '🕸️ הרשת האנונימית עובדת רק בצ׳אט פרטי עם הבוט.');
  }
  const parts = String(args ?? '').trim().split(/\s+/).filter(Boolean);
  const sub = (parts[0] ?? '').toLowerCase();
  const rest = String(args ?? '').trim().slice(parts[0]?.length ?? 0).trim();

  if (sub === 'help') return reply(message, ANON_HELP);

  if (sub === 'wipe') {
    const me = await anonById(message.from.id);
    if (!me) return reply(message, 'אין לך חשבון אנונימי למחוק.');
    await db.delete(anonQueue).where(eq(anonQueue.fromCode, me.codename)).run();
    await db.delete(anonQueue).where(eq(anonQueue.toCode, me.codename)).run();
    await db.delete(anonUsers).where(eq(anonUsers.id, message.from.id)).run();
    await kv.delete(`anonReply:${message.from.id}`);
    return reply(message, 'נמחק 🕸️ החשבון האנונימי וההודעות בתור נעלמו.');
  }

  const me = await ensureAnonUser(message.from.id);
  if (!me) return reply(message, 'לא הצלחתי ליצור שם קוד, נסה שוב.');

  if (!sub) {
    return reply(
      message,
      `🕸️ שם הקוד שלך: ${me.codename}\n` +
        (me.enabled ? '' : 'הקבלה כבויה כרגע (/anon on להדליק).\n') +
        'שליחה: /anon send <שם־קוד> <טקסט>\nלכל האפשרויות: /anon help',
    );
  }

  if (sub === 'send') {
    const m = rest.match(/^(\S+)\s+([\s\S]+)$/);
    if (!m) return reply(message, 'שימוש: /anon send <שם־קוד> <טקסט>');
    const err = await queueAnon(me, m[1], m[2]);
    return reply(message, err ?? 'נשלח לרשת 🕸️');
  }

  if (sub === 'name') {
    const name = parts[1] ?? '';
    if (!/^[\p{L}\p{N}־\-_]{2,20}$/u.test(name)) {
      return reply(message, 'שם קוד: 2–20 תווים, אותיות, ספרות, ־, - או _.');
    }
    const taken = await anonByCode(name);
    if (taken && taken.id !== me.id) return reply(message, 'שם הקוד הזה תפוס.');
    await db.update(anonUsers).set({ codename: name })
      .where(eq(anonUsers.id, me.id)).run();
    return reply(message, `🕸️ שם הקוד החדש שלך: ${name}`);
  }

  if (sub === 'block' || sub === 'unblock') {
    const code = parts[1] ?? '';
    if (!code) return reply(message, `שימוש: /anon ${sub} <שם־קוד>`);
    const list = anonBlockedList(me);
    const next = sub === 'block'
      ? [...new Set([...list, code])]
      : list.filter((c) => c !== code);
    await db.update(anonUsers).set({ blocked: next.join(',') })
      .where(eq(anonUsers.id, me.id)).run();
    return reply(message, sub === 'block' ? `נחסם: ${code} 🚫` : `החסימה בוטלה: ${code}`);
  }

  if (sub === 'off' || sub === 'on') {
    await db.update(anonUsers).set({ enabled: sub === 'on' ? 1 : 0 })
      .where(eq(anonUsers.id, me.id)).run();
    return reply(message, sub === 'on'
      ? 'הקבלה דולקת 🕸️ אפשר לשלוח לך בשם הקוד.'
      : 'הקבלה כבויה. הודעות אנונימיות לא יגיעו אליך.');
  }

  return reply(message, ANON_HELP);
}

// Plain-text private message while an anonymous reply is pending.
async function maybeAnonReply(message, text) {
  if (message.chat.type !== 'private' || text.startsWith('/')) return false;
  const token = await kv.get(`anonReply:${message.from.id}`);
  if (!token) return false;
  await kv.delete(`anonReply:${message.from.id}`);
  const row = await db.select().from(anonQueue).where(eq(anonQueue.id, token)).get();
  const me = await anonById(message.from.id);
  if (!row || !me) {
    await reply(message, 'התשובה לא נשלחה, ההודעה המקורית כבר לא ברשת.');
    return true;
  }
  const err = await queueAnon(me, row.fromCode, text);
  await reply(message, err ?? 'התשובה יצאה לרשת 🕸️');
  return true;
}

// ---------------------------------------------------------------- dispatch

const ALIASES = {
  start: 'menu', menu: 'menu', help: 'menu',
  'תפריט': 'menu', 'עזרה': 'menu', 'התחל': 'menu',
  ping: 'ping', 'פינג': 'ping',
  calc: 'calc', 'מחשבון': 'calc',
  qr: 'qr',
  short: 'short', 'קצר': 'short',
  tr: 'tr', translate: 'tr', 'תרגם': 'tr',
  weather: 'weather', 'מזג': 'weather',
  currency: 'currency', fx: 'currency', 'מטבע': 'currency',
  pass: 'pass', password: 'pass', 'סיסמה': 'pass',
  uuid: 'uuid',
  b64: 'b64', unb64: 'unb64',
  reverse: 'reverse', 'הפוך': 'reverse',
  upper: 'upper', lower: 'lower',
  check: 'check', 'בדוק': 'check',
  cat: 'cat', 'חתול': 'cat',
  dog: 'dog', 'כלב': 'dog',
  tts: 'tts', 'קול': 'tts',
  dice: 'dice', dart: 'dart', basket: 'basket',
  football: 'football', slot: 'slot', bowling: 'bowling',
  quiz: 'quiz', 'חידון': 'quiz',
  top: 'top', 'טבלה': 'top',
  rps: 'rps',
  guess: 'guess', 'נחש': 'guess',
  coin: 'coin', 'מטבעון': 'coin',
  random: 'random', 'אקראי': 'random',
  choose: 'choose', 'בחר': 'choose',
  joke: 'joke', 'בדיחה': 'joke',
  quote: 'quote', 'ציטוט': 'quote',
  fact: 'fact', 'עובדה': 'fact',
  truth: 'truth', 'אמת': 'truth',
  dare: 'dare', 'חובה': 'dare',
  '8ball': '8ball', ball8: '8ball',
  rate: 'rate', ship: 'ship', luck: 'luck', 'מזל': 'luck',
  antilink: 'antilink',
  mute: 'mute', 'השתק': 'mute',
  unmute: 'unmute',
  kick: 'kick', 'הרחק': 'kick',
  ban: 'ban', 'חסום': 'ban',
  unban: 'unban',
  warn: 'warn', 'אזהרה': 'warn',
  warnings: 'warnings',
  resetwarn: 'resetwarn',
  pin: 'pin', 'נעץ': 'pin',
  unpin: 'unpin',
  del: 'del', delete: 'del', 'מחק': 'del',
  admins: 'admins', 'מנהלים': 'admins',
  tagall: 'tagall', 'תייג': 'tagall',
  id: 'id',
  userinfo: 'userinfo', 'מי': 'userinfo',
  groupinfo: 'groupinfo', 'קבוצה': 'groupinfo',
  stats: 'stats', 'סטטיסטיקה': 'stats',
  anon: 'anon', 'אנונימי': 'anon',
  about: 'about',
};

async function runCommand(cmd, message, args, groupRow) {
  switch (cmd) {
    case 'menu': return sendMenu(message);
    case 'ping': return cmdPing(message);
    case 'calc': return cmdCalc(message, args);
    case 'qr': return cmdQr(message, args);
    case 'short': return cmdShort(message, args);
    case 'tr': return cmdTranslate(message, args);
    case 'weather': return cmdWeather(message, args);
    case 'currency': return cmdCurrency(message, args);
    case 'pass': return cmdPass(message, args);
    case 'uuid': return cmdUuid(message);
    case 'b64':
      if (!args) return reply(message, 'שימוש: /b64 <טקסט>');
      return reply(message, '🔤 ' + b64encode(args));
    case 'unb64': {
      if (!args) return reply(message, 'שימוש: /unb64 <קוד>');
      try {
        return reply(message, '🔤 ' + b64decode(args));
      } catch (e) {
        return reply(message, '❌ ' + e.message);
      }
    }
    case 'reverse':
      if (!args) return reply(message, 'שימוש: /reverse <טקסט>');
      return reply(message, [...args].reverse().join(''));
    case 'upper':
      if (!args) return reply(message, 'שימוש: /upper <טקסט>');
      return reply(message, args.toUpperCase());
    case 'lower':
      if (!args) return reply(message, 'שימוש: /lower <טקסט>');
      return reply(message, args.toLowerCase());
    case 'check': return cmdCheck(message, args);
    case 'cat': return cmdCat(message);
    case 'dog': return cmdDog(message);
    case 'tts': return cmdTts(message, args);
    case 'dice': case 'dart': case 'basket':
    case 'football': case 'slot': case 'bowling':
      return cmdDice(message, cmd);
    case 'quiz': return cmdQuiz(message);
    case 'top': return cmdTop(message);
    case 'rps': return cmdRps(message);
    case 'guess': return cmdGuess(message);
    case 'coin':
      return reply(message, '🪙 ' + pick(['עץ 🌳', 'פלי 🎭']));
    case 'random': {
      const nums = args.split(/\s+/).map(Number).filter((n) => !Number.isNaN(n));
      const [min, max] = nums.length >= 2 ? [nums[0], nums[1]] : [1, nums[0] ?? 100];
      if (max < min) return reply(message, 'שימוש: /random [מינימום מקסימום]');
      return reply(message, `🎲 ${randInt(min, max)}`);
    }
    case 'choose': {
      const options = args.split(/[,|]/).map((s) => s.trim()).filter(Boolean);
      if (options.length < 2) {
        return reply(message, 'שימוש: /choose פיצה, המבורגר, סושי');
      }
      return reply(message, '🤔 אני בוחר: ' + pick(options));
    }
    case 'joke': return reply(message, '😂 ' + pick(JOKES));
    case 'quote': return reply(message, '💬 ' + pick(QUOTES));
    case 'fact': return reply(message, '🤓 ' + pick(FACTS));
    case 'truth': return reply(message, '🤫 אמת: ' + pick(TRUTHS));
    case 'dare': return reply(message, '🔥 חובה: ' + pick(DARES));
    case '8ball':
      if (!args) return reply(message, 'שימוש: /ball8 <שאלה>');
      return reply(message, '🔮 ' + pick(BALL8));
    case 'rate': {
      if (!args) return reply(message, 'שימוש: /rate <משהו>');
      const pct = hashNum(args + ':' + message.from.id) % 101;
      return reply(message, `📊 ${args} שווה ${pct}%`);
    }
    case 'ship': {
      let a;
      let b;
      const parts = args.split(/\s+/).filter(Boolean);
      if (message.reply_to_message?.from) {
        a = displayName(message.from);
        b = displayName(message.reply_to_message.from);
      } else if (parts.length >= 2) {
        a = parts[0];
        b = parts.slice(1).join(' ');
      } else {
        return reply(message, 'שימוש: /ship שם1 שם2 (או בתגובה למישהו)');
      }
      const pct = hashNum([a, b].sort().join(':')) % 101;
      const heart = pct >= 80 ? '💖' : pct >= 50 ? '💛' : pct >= 25 ? '🤍' : '💔';
      return reply(message, `${heart} ${a} + ${b} = ${pct}% התאמה`);
    }
    case 'luck': {
      const today = new Date().toISOString().slice(0, 10);
      const pct = hashNum(message.from.id + ':' + today) % 101;
      const face = pct >= 80 ? '🍀 יום מזל מטורף!' : pct >= 50 ? '😊 יום טוב'
        : pct >= 25 ? '😐 יום רגיל' : '🌧️ עדיף להישאר בבית';
      return reply(message, `המזל שלך היום: ${pct}%\n${face}`);
    }
    case 'antilink': return cmdAntilink(message, args, groupRow);
    case 'mute': return cmdMute(message, args);
    case 'unmute': return cmdUnmute(message);
    case 'kick': return cmdKick(message);
    case 'ban': return cmdBan(message);
    case 'unban': return cmdUnban(message);
    case 'warn': return cmdWarn(message);
    case 'warnings': return cmdWarnings(message);
    case 'resetwarn': return cmdResetWarn(message);
    case 'pin': return cmdPin(message);
    case 'unpin': return cmdUnpin(message);
    case 'del': return cmdDelete(message);
    case 'admins': return cmdAdmins(message);
    case 'tagall': return cmdTagAll(message, args);
    case 'id':
      return reply(
        message,
        `🆔 המזהה שלך: ${message.from.id}\n💬 מזהה הצ׳אט: ${message.chat.id}`,
      );
    case 'userinfo': return cmdUserInfo(message);
    case 'groupinfo': return cmdGroupInfo(message);
    case 'stats': return cmdStats(message);
    case 'anon': return cmdAnon(message, args);
    case 'about':
      return reply(
        message,
        '🤖 בוט MD + אליטה 🛡️ בטלגרם\nרץ על Telegram Serverless, בלי שרת.\n/menu לתפריט, /help לניהול קבוצות.',
      );
    default:
      return null;
  }
}

export async function handleMessage(message) {
  if (!message.chat || !message.from) return;

  const groupRow = await track(message);

  if (message.new_chat_members?.length) {
    for (const u of message.new_chat_members) {
      await markJoinSeen(message.chat.id, u.id, 'in');
    }
    const handled = await alitaOnJoin(
      message.chat, message.new_chat_members, message);
    if (!handled) await handleWelcome(message);
    return;
  }
  if (message.left_chat_member) {
    await markJoinSeen(message.chat.id, message.left_chat_member.id, 'out');
    await alitaOnLeave(message.chat, message.left_chat_member, message);
    return;
  }

  const text = (message.text ?? '').trim();
  if (!text) {
    if (await alitaWatcher(message)) return;
    await enforceAntilink(message, groupRow);
    return;
  }

  // Pending anonymous reply consumes the next plain-text private message.
  if (await maybeAnonReply(message, text)) return;

  // Parse command: /cmd, optional @botname suffix.
  const m = text.match(/^\/([^\s@]+)(?:@\S+)?\s*([\s\S]*)$/);
  if (m) {
    const rawCmd = m[1];
    const cmdArgs = m[2].trim();
    // Alita owns these names (extended semantics: durations, @targets,
    // silent/delete variants, connected-PM targeting).
    const ALITA_OWNED = new Set([
      'help', 'mute', 'unmute', 'kick', 'ban', 'unban', 'warn', 'warnings',
      'resetwarn', 'pin', 'unpin', 'del', 'admins',
    ]);
    if (await alitaCommandGate(message, rawCmd)) return;
    if (ALITA_OWNED.has(rawCmd.toLowerCase())) {
      await alitaCommand(message, rawCmd, cmdArgs);
      return;
    }
    const cmd = ALIASES[rawCmd.toLowerCase()] ?? ALIASES[rawCmd];
    if (cmd) {
      await runCommand(cmd, message, cmdArgs, groupRow);
      return;
    }
    if (await alitaCommand(message, rawCmd, cmdArgs)) return;
    if (message.chat.type === 'private') {
      await reply(message, '🤔 לא מכיר את הפקודה הזו. שלח /menu לרשימה.');
    }
    return;
  }

  // Bare Hebrew alias (whole message, or with args in private chat).
  const firstWord = text.split(/\s+/)[0];
  const bareCmd = ALIASES[firstWord];
  const isHebrew = /[\u0590-\u05FF]/.test(firstWord);
  if (bareCmd && isHebrew && (text === firstWord || message.chat.type === 'private')) {
    await runCommand(bareCmd, message, text.slice(firstWord.length).trim(), groupRow);
    return;
  }

  if (await alitaWatcher(message)) return;

  if (await maybeGuess(message, text)) return;

  await enforceAntilink(message, groupRow);
}

export async function handleCallback(query) {
  const data = query.data ?? '';
  if (data.startsWith('alita:')) {
    await alitaCallback(query);
    return;
  }
  const chatId = query.message?.chat?.id;
  if (!chatId) {
    await api.answerCallbackQuery({ callback_query_id: query.id });
    return;
  }

  if (data.startsWith('cat:')) {
    const cat = CATEGORIES[data.slice(4)];
    await api.answerCallbackQuery({ callback_query_id: query.id });
    if (!cat) return;
    try {
      await api.editMessageText({
        chat_id: chatId,
        message_id: query.message.message_id,
        text: cat.title + '\n\n' + cat.lines.join('\n'),
        reply_markup: {
          inline_keyboard: [[{ text: '⬅️ חזרה לתפריט', callback_data: 'menu' }]],
        },
      });
    } catch { /* unchanged content */ }
    return;
  }

  if (data === 'menu') {
    await api.answerCallbackQuery({ callback_query_id: query.id });
    try {
      await api.editMessageText({
        chat_id: chatId,
        message_id: query.message.message_id,
        text: menuText(displayName(query.from)),
        reply_markup: menuKeyboard(),
      });
    } catch { /* unchanged content */ }
    return;
  }

  if (data.startsWith('anonreply:')) {
    await kv.set(`anonReply:${query.from.id}`, data.slice(10), { ttl: 3600 });
    await api.answerCallbackQuery({
      callback_query_id: query.id,
      text: 'כתוב את התשובה ושלח 🕸️',
      show_alert: true,
    });
    return;
  }

  if (data.startsWith('quiz:')) {
    await onQuizAnswer(query, parseInt(data.slice(5), 10));
    return;
  }

  if (data.startsWith('rps:')) {
    await onRps(query, data.slice(4));
    return;
  }

  await api.answerCallbackQuery({ callback_query_id: query.id });
}

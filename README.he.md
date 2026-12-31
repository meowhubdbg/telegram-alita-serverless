# אליטה סרברלס 🛡️ — ניהול קבוצות טלגרם על Telegram Serverless

עברית · **[English](README.md)**

בוט ניהול קבוצות מלא ברוח [Alita Robot](https://github.com/Divkix/Alita_Robot)
(ורוז), שנבנה מחדש מאפס עבור **Telegram Serverless** (`tgcloud`) — בלי שרת,
בלי Docker, בלי PostgreSQL, בלי Redis. הקוד רץ בתוך פלטפורמת הסרברלס של
טלגרם עצמה: מודולי JavaScript, מסד SQLite מובנה, אחסון KV, משימות רקע
ותזמוני cron.

הבוט החי: [@Servlessmeowbot](https://t.me/Servlessmeowbot)

> שמות הפקודות באנגלית (תואם אליטה), כל התשובות **בעברית** — לאליטה המקורית
> אין עברית, לזו יש. 🇮🇱

## מה יש בפנים

**194 פקודות בסגנון אליטה**, ועוד חבילת MD של כלים/משחקים/כיף (~60 פקודות)
ורשת ממסר אנונימית — הכל בבוט אחד.

| תחום | עיקר |
|---|---|
| 👮 מנהלים | `/adminlist` `/promote` `/demote` `/title` `/invitelink` `/setgtitle` `/setgpic` `/setgdesc` `/timezone` `/anonadmin` `/ephemeral` |
| 🔨 באן ומיוט | `/ban` `/sban` `/dban` `/tban 2h סיבה` `/kick` `/mute` `/tmute` `/restrict` (כפתורים) `/unbanall` `/baninfo` `/banlist` — יעד בתגובה, ב־`@שם` או במזהה; משך `10m/2h/1d/1w` |
| ⚠️ אזהרות | `/warn` `/warns` `/rmwarn` `/setwarnlimit` `/setwarnmode` (ban/kick/mute/tban/tmute) `/setwarntime` (פקיעה) |
| 🔒 נעילות | 31 סוגים: `link forward sticker gif photo video audio voice document contact location poll inline bots rtl cyrillic arabic hebrew english emoji emojionly cashtag hashtag mention phone email command text media all` — `/lock`, `/unlock`, `/locks`, `/locktypes`, `/nightmode` (נעילות נוספות בלילה, לפי שעון הקבוצה) |
| 🚫 רשימה שחורה | `/addblacklist מילה`, פעולה: mute/kick/ban/warn/none/tban/tmute (`/blaction`) |
| 🌊 אנטי־הצפה | `/setflood 5`, `/setfloodmode tmute 10m`, מחיקת הודעות ההצפה (אופציונלי) |
| 🤖 קאפצ׳ה | מתמטיקה + טקסט, כפתורי בחירה או תשובה בהקלדה, הגבלה עד פתרון, הודעות מוחזקות, מקסימום ניסיונות, פעולת timeout, `/captchajoin` לבקשות הצטרפות |
| 👋 ברכות וחוקים | ברכת/פרידת מצטרפים עם משתנים `{first} {fullname} {username} {mention} {id} {chatname}` וכפתורי `[טקסט](buttonurl://...)`, `/setrules`, `/rules`, כפתור חוקים, ניקוי ברכות/הודעות מערכת |
| 📝 הערות, מסננים, ריאקשנים | `/save שם טקסט`, שליפה עם `#שם` או `/get`, תשובות אוטומטיות למילות מפתח (`/filter`), ריאקשן אימוג׳י למילה (`/addreaction`) |
| ✅ אישורים | `/approve` — פטור למשתמשים אמינים מנעילות, רשימה שחורה, הצפה, קאפצ׳ה, תקופת ניסיון ובדיקות ספאם |
| 🌐 פדרציות | `/newfed`, `/joinfed`, `/fban` שנאכף בכל קבוצות הפדרציה + פדרציות מנויות, `/subfed`, ייצוא/ייבוא רשימת fban, לוג פדרציה |
| 🔌 חיבורים | `/connect <מזהה קבוצה>` מהפרטי, ואז פקודות ניהול מהצ׳אט הפרטי פועלות על הקבוצה; `/settings` לסיכום |
| 💾 גיבוי | `/export` הגדרות לקובץ JSON, `/import` (יוצר הקבוצה, אישור בכפתור), `/reset` — אפשר לפי מודול |
| 🔕 השבתת פקודות | `/disable joke` מכבה פקודות לחברים (43 ניתנות להשבתה), מחיקה אוטומטית אופציונלית |
| 📜 ערוץ לוגים | 14 קטגוריות (ban/mute/warn/kick/flood/blacklist/captcha/report/fed…), `/setlog`, `/log`, `/nolog` |
| 📌 נעיצות ומחיקות | `/pin` `/permapin` `/antichannelpin` `/cleanlinked` `/purge` `/purgefrom` + `/purgeto` |
| 🚨 דיווחים | `/report` או `@admin` מתייג מנהלים; חסימת מדווחים, מיוט אוטומטי למפרי חוקים חוזרים |
| 🛡️ אנטי־ספאם | אנטי־רייד (ידני + זיהוי פרץ הצטרפויות), תקופת ניסיון למצטרפים, מסנן דמיון לדוגמאות ספאם (`/spam`), בדיקת CAS + lols.bot למצטרפים (`/spamdb`), ניקוד ספאם מקומי (`/aispam` — **חוקים מקומיים, לא AI חיצוני**) |
| ⏰ מתוזמן | `/recurring add 1d בוקר טוב!`, סיכום שבועי לקבוצה (`/digest`) |
| 🧰 שונות | `/info` `/stat` `/github owner/repo` `/wiki נושא` (עברית קודם) `/ud word` `/stickerid` `/zombies` `/markdownhelp` |
| 🎉 חבילת MD | כלים (מחשבון, QR, תרגום, מזג אוויר, מטבעות…), מדיה (חתול/כלב/TTS/קוביות…), משחקים (חידון עם טבלת מובילים, אבן־נייר, ניחוש), כיף — תפריט כפתורים ב־`/menu` |
| 🕸️ ממסר אנונימי | `/anon` שמות קוד, הודעות קופצות בין משימות רקע עם עיכובים אקראיים, כפתור תשובה אנונימית (הבוט מחזיק את מיפוי שמות הקוד — זה **לא** Tor) |

`/help` מציג את כל המודולים בכפתורים, `/help locks` פותח מודול אחד,
`/extend` מדפיס את כל הפקודות. בתפריט ה־`/` של טלגרם יש 100 פקודות
(המקסימום שטלגרם מרשה); השאר ב־`/help`.

## מבנה

```
tgcloud/
  schema.js            סכמת SQLite (23 טבלאות)
  lib/md.js            חבילת MD + ממסר אנונימי + ניתוב פקודות
  lib/alita.js         כל חבילת אליטה (4,100+ שורות)
  handlers/            message, callback_query, chat_member,
                       chat_join_request, edited_message, channel_post
  tasks/               anonHop, captchaTimeout, recurringTick,
                       alitaHourly, alitaDelete
test/                  בדיקות עם SDK מדומה (338 בדיקות, בלי תלויות)
tgcloud.jsonc          תזמון שעתי (מתוזמן/סיכום/מצב־לילה)
```

מגבלות פלטפורמה שהעיצוב עוקף: אין חבילות npm, אין מערכת קבצים, אין
טיימרים (`setTimeout` לא קיים — עיכובים הם משימות רקע, עד 24 שעות,
עם שרשור עצמי ליותר), אין WebSocket. השומרים (נעילות/רשימה שחורה/הצפה/
מסננים) רצים על כל הודעת קבוצה עם בדיקת הגדרות אחת ויציאות מוקדמות.

## פריסה משלך

צריך גישה ל־Telegram Serverless (BotFather ← הבוט שלך ← **Serverless**).

### אפשרות א׳ — tgcloud CLI (מומלץ)

```bash
npx tgcloud login     # קישור התיקייה לבוט שלך
npx tgcloud push      # פריסת מודולים + תזמונים
npx tgcloud migrate   # יצירת טבלאות מסד הנתונים
```

### אפשרות ב׳ — מהטלפון בלבד, בתוך BotFather

מדביקים כל קובץ למסך המתאים ב־Serverless: `tgcloud/schema.js` ←
**Database** (Save ← **Start Migration**), `tgcloud/lib/*.js` ← **Library**
(`lib/md`, `lib/alita`), `tgcloud/handlers/*.js` ← **Handlers** (אחד לכל סוג
עדכון), `tgcloud/tasks/*.js` ← **Tasks**. ואז שולחים `/start` לבוט.

### הגדרות חובה לבוט (בשתי האפשרויות)

1. **לכבות Group Privacy** — BotFather ← `/setprivacy` ← הבוט ← **Disable**.
   עם פרטיות דלוקה הבוט רואה רק פקודות ותגובות אליו, אז נעילות, מסננים,
   רשימה שחורה ואנטי־הצפה לא יראו הודעות רגילות.
2. **הבוט חייב להיות מנהל קבוצה** עם: חסימת משתמשים, מחיקת הודעות, נעיצה,
   הוספת מנהלים (ל־`/promote`).
3. **לשנות את `BOT_OWNER_ID`** בראש `tgcloud/lib/alita.js` למזהה הטלגרם
   שלך — הוא שומר על מודול המפתחים (`/adddev`, `/chatlist`...). הערך
   בריפו שייך לבעל הבוט החי.

## בדיקות

```bash
node test/run.mjs     # 338 בדיקות, SDK מדומה, בלי רשת, בלי תלויות
```

מכסה כל מודול (מסלול תקין + סירובי הרשאות), שומרים, קאפצ׳ה
(פתרון/כישלון/timeout), אכיפת fban, גיבוי ייצוא←ייבוא, חיבורים מהפרטי,
השבתת פקודות, משימות מתוזמנות והממסר האנונימי.

## מגבלות בכנות

- `/aispam` הוא **ניתוח מקומי** (קישורים/תיוגים/אותיות גדולות/חזרות/ביטויי
  ספאם), לא מודל AI חיצוני — אין מפתח AI בפרויקט.
- שפת הממשק עברית בלבד (`/lang` אומר את זה). שמות הפקודות באנגלית.
- `/ephemeral` מוחק את תשובות הבוט עצמו אחרי 120 שניות; לטלגרם אין
  הודעות בוט אפמרליות אמיתיות לזה.
- נתוני הסיכום השבועי מגיעים ממה שהבוט עצמו ראה; `/zombies` בודק רק
  חברים שנראו.
- ההתנהגות החיה תלויה בהרשאות המנהל ובכיבוי הפרטיות (למעלה).

## קרדיט ורישיון

בהשראת [Alita Robot](https://github.com/Divkix/Alita_Robot) של Divkix
(סט הפקודות ועיצוב המודולים) ובהשראת רוז. זו מימוש מחדש עצמאי עבור
Telegram Serverless — לא כלול כאן קוד של אליטה.

MIT © Nahmn ([@meowhubdbg](https://github.com/meowhubdbg))

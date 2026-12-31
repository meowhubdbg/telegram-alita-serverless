import { register } from 'node:module';
import assert from 'node:assert';

register('./loader.mjs', import.meta.url);

const { handleMessage, handleCallback, handleAnonHop, QUIZ } = await import('../tgcloud/lib/md.js');
const state = globalThis.__mock;

let passed = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  passed++;
  console.log('ok -', label);
}

const OWNER = { id: 1, first_name: 'נחמן', username: 'nahmn' };
const MEMBER = { id: 5, first_name: 'חבר' };
const TARGET = { id: 7, first_name: 'מטרה' };
let seq = 0;

function msg(text, { from = OWNER, chat = { id: 100, type: 'private' }, replyTo } = {}) {
  const m = { message_id: ++seq, chat, from, text };
  if (replyTo) m.reply_to_message = { message_id: 500, from: replyTo, chat };
  return m;
}
const GROUP = { id: -1000, type: 'supergroup', title: 'קבוצת בדיקה' };
const gmsg = (text, opts = {}) => msg(text, { chat: GROUP, ...opts });

const calls = (method) => state.calls.filter((c) => c.method === method);
const lastText = () => calls('sendMessage').at(-1)?.params.text ?? '';
const clearCalls = () => { state.calls.length = 0; };

// ---------- menu & categories ----------
await handleMessage(msg('/start'));
ok(lastText().includes('בוט MD'), '/start shows menu');
ok(calls('sendMessage').at(-1).params.reply_markup.inline_keyboard.length === 4, 'menu has 4 button rows (incl. Alita)');

for (const cat of ['tools', 'media', 'groups', 'games', 'fun', 'info', 'alita']) {
  clearCalls();
  await handleCallback({
    id: 'q', data: `cat:${cat}`, from: OWNER,
    message: { message_id: 10, chat: { id: 100, type: 'private' } },
  });
  const edit = calls('editMessageText').at(-1);
  ok(edit && edit.params.text.includes('/'), `category ${cat} lists commands`);
  ok(edit.params.reply_markup.inline_keyboard[0][0].callback_data === 'menu', `category ${cat} has back button`);
}
clearCalls();
await handleCallback({ id: 'q', data: 'menu', from: OWNER, message: { message_id: 10, chat: { id: 100 } } });
ok(calls('editMessageText').at(-1).params.text.includes('בוט MD'), 'back to menu edits text');

// slash prefix + Hebrew aliases; menu registers Telegram command list
clearCalls();
await handleMessage(msg('/start'));
ok(calls('setMyCommands').at(-1)?.params.commands.length >= 50, 'commands registered to Telegram menu');
ok(calls('setMyCommands').at(-1).params.commands.length <= 100, 'Telegram menu within 100-command cap');
ok(calls('setMyCommands').at(-1).params.commands.every((c) => /^[a-z][a-z0-9_]*$/.test(c.command)), 'command names valid for Telegram');
await handleMessage(msg('/ping'));
ok(lastText().includes('מילישניות'), '/ prefix works');
await handleMessage(msg('פינג'));
ok(lastText().includes('פונג'), 'bare Hebrew alias works');
await handleMessage(msg('תפריט'));
ok(lastText().includes('בוט MD'), 'bare תפריט shows menu');
await handleMessage(msg('/ping@md_test_bot'));
ok(lastText().includes('פונג'), '@botname suffix stripped');

// unknown command: hint in private, silence in group
await handleMessage(msg('/nosuchcmd'));
ok(lastText().includes('/menu'), 'unknown command hints in private');
clearCalls();
await handleMessage(gmsg('/nosuchcmd'));
ok(calls('sendMessage').length === 0, 'unknown command ignored in group');

// ---------- tools ----------
await handleMessage(msg('/calc 5*(3+2)^2'));
ok(lastText().includes('= 125'), 'calc parentheses+power');
await handleMessage(msg('/calc sqrt(16)+10/4'));
ok(lastText().includes('= 6.5'), 'calc sqrt+division');
await handleMessage(msg('/calc 1/0'));
ok(lastText().includes('חלוקה באפס'), 'calc div by zero error');
await handleMessage(msg('/calc'));
ok(lastText().includes('שימוש'), 'calc usage message');
await handleMessage(msg('/calc process.exit()'));
ok(lastText().includes('❌'), 'calc rejects code injection');

clearCalls();
await handleMessage(msg('/qr https://example.com'));
ok(calls('sendPhoto').length === 1, 'qr sends photo');
ok(calls('sendPhoto')[0].params.photo.filename === 'qr.png', 'qr photo is InputFile png');

await handleMessage(msg('/short https://example.com/very/long'));
ok(lastText().includes('https://is.gd/abc123'), 'short url via is.gd');

await handleMessage(msg('/tr hello world'));
ok(lastText().includes('שלום עולם'), 'translate to Hebrew');

await handleMessage(msg('/weather תל אביב'));
ok(lastText().includes('24°') && lastText().includes('בהיר'), 'weather Hebrew');

await handleMessage(msg('/currency 100 USD ILS'));
ok(lastText().includes('335.08'), 'currency conversion');
await handleMessage(msg('/currency bla'));
ok(lastText().includes('שימוש'), 'currency usage on bad input');

await handleMessage(msg('/pass 20'));
ok(/<code>(?:&amp;|&lt;|&gt;|[^&]){20}<\/code>/.test(lastText()), 'password length 20');

await handleMessage(msg('/uuid'));
ok(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(lastText()), 'uuid format');

await handleMessage(msg('/b64 שלום'));
const encoded = lastText().replace('🔤 ', '');
await handleMessage(msg('/unb64 ' + encoded));
ok(lastText().includes('שלום'), 'base64 roundtrip Hebrew');
await handleMessage(msg('/unb64 !!!'));
ok(lastText().includes('❌'), 'base64 invalid rejected');

await handleMessage(msg('/reverse abc'));
ok(lastText() === 'cba', 'reverse text');
await handleMessage(msg('/upper hello'));
ok(lastText() === 'HELLO', 'upper');
await handleMessage(msg('/lower HELLO'));
ok(lastText() === 'hello', 'lower');

await handleMessage(msg('/check example.com'));
ok(lastText().includes('סטטוס: 200'), 'check url status');
await handleMessage(msg('/check localhost'));
ok(lastText().includes('פנימיות'), 'check blocks localhost');

// ---------- media & fun ----------
clearCalls();
await handleMessage(msg('/cat'));
ok(calls('sendPhoto')[0].params.photo.includes('thecatapi'), 'cat photo');
await handleMessage(msg('/dog'));
ok(calls('sendPhoto').at(-1).params.photo.includes('dog.ceo'), 'dog photo');

clearCalls();
await handleMessage(msg('/tts שלום אחי'));
ok(calls('sendAudio').length === 1, 'tts sends audio');
ok(calls('sendAudio')[0].params.audio.filename === 'tts.mp3', 'tts InputFile mp3');

for (const [cmd, emoji] of [['dice', '🎲'], ['dart', '🎯'], ['basket', '🏀'], ['football', '⚽'], ['slot', '🎰'], ['bowling', '🎳']]) {
  clearCalls();
  await handleMessage(msg('/' + cmd));
  ok(calls('sendDice')[0]?.params.emoji === emoji, `sendDice ${cmd}`);
}

for (const cmd of ['joke', 'quote', 'fact', 'truth', 'dare', 'coin', 'luck']) {
  await handleMessage(msg('/' + cmd));
  ok(lastText().length > 3, `${cmd} replies`);
}
await handleMessage(msg('/ball8 יהיה טוב?'));
ok(lastText().startsWith('🔮'), '8ball answers');
await handleMessage(msg('/rate פיצה'));
ok(/שווה \d+%/.test(lastText()), 'rate percent');
await handleMessage(msg('/ship דנה יוסי'));
ok(/התאמה/.test(lastText()), 'ship percent');
await handleMessage(msg('/random 5 5'));
ok(lastText().includes('5'), 'random fixed range');
await handleMessage(msg('/choose פיצה, סושי'));
ok(/פיצה|סושי/.test(lastText()), 'choose picks an option');

// ---------- info ----------
await handleMessage(msg('/id'));
ok(lastText().includes('1') && lastText().includes('100'), 'id shows user+chat');
await handleMessage(msg('/userinfo'));
ok(lastText().includes('נחמן'), 'userinfo self');
await handleMessage(msg('/stats'));
ok(lastText().includes('משתמשים'), 'stats replies');
await handleMessage(msg('/about'));
ok(lastText().includes('Serverless'), 'about replies');

// ---------- quiz flow ----------
clearCalls();
await handleMessage(msg('/quiz'));
ok(lastText().includes('חידון'), 'quiz starts');
const quizState = state.kv.get('quiz:100');
ok(quizState && typeof quizState.idx === 'number', 'quiz state in kv');
// Wrong answer first: alert, quiz stays open. Then the correct one wins.
const correctIdx = QUIZ[quizState.idx].c;
const wrongIdx = (correctIdx + 1) % 4;
clearCalls();
await handleCallback({
  id: 'qw', data: `quiz:${wrongIdx}`, from: OWNER,
  message: { message_id: 20, chat: { id: 100, type: 'private' } },
});
ok(
  calls('answerCallbackQuery').at(-1).params.text.includes('טעות') &&
    state.kv.has('quiz:100'),
  'quiz wrong answer keeps quiz open',
);
clearCalls();
await handleCallback({
  id: 'qc', data: `quiz:${correctIdx}`, from: OWNER,
  message: { message_id: 20, chat: { id: 100, type: 'private' } },
});
ok(calls('answerCallbackQuery').at(-1).params.text.includes('נכון'), 'quiz correct answer wins');
ok(calls('editMessageText').at(-1).params.text.includes('10 נקודות'), 'quiz win edits message');
ok(!state.kv.has('quiz:100'), 'quiz state cleared after win');
await handleMessage(msg('/top'));
ok(lastText().includes('נחמן') && lastText().includes('10'), 'top shows scorer');

// second quiz while one active is refused
await handleMessage(msg('/quiz'));
await handleMessage(msg('/quiz'));
ok(lastText().includes('כבר יש חידון'), 'duplicate quiz refused');
state.kv.delete('quiz:100');

// ---------- rps ----------
clearCalls();
await handleMessage(msg('/rps'));
ok(calls('sendMessage').at(-1).params.reply_markup.inline_keyboard[0].length === 3, 'rps buttons');
await handleCallback({
  id: 'q', data: 'rps:rock', from: OWNER,
  message: { message_id: 21, chat: { id: 100, type: 'private' } },
});
ok(/ניצחת|תיקו|ניצחתי/.test(lastText()), 'rps result');

// ---------- guess ----------
await handleMessage(msg('/guess'));
ok(lastText().includes('בין 1 ל־100'), 'guess starts');
const gState = state.kv.get('guess:100:1');
ok(gState && gState.n >= 1 && gState.n <= 100, 'guess state stored');
const wrongGuess = gState.n === 50 ? 51 : 50;
await handleMessage(msg(String(wrongGuess)));
ok(/גבוה יותר|נמוך יותר/.test(lastText()), 'guess hint');
await handleMessage(msg(String(gState.n)));
ok(lastText().includes('בול'), 'guess correct wins');
ok(!state.kv.has('guess:100:1'), 'guess state cleared');

// ---------- groups: gating ----------
clearCalls();
await handleMessage(gmsg('/kick', { from: MEMBER, replyTo: TARGET }));
ok(lastText().includes('רק מנהלי'), 'non-admin kick rejected');
ok(calls('banChatMember').length === 0, 'non-admin kick does not ban');

state.admins.add('-1000:1'); // OWNER is admin, bot is NOT admin yet
await handleMessage(gmsg('/kick', { replyTo: TARGET }));
ok(lastText().includes('אני לא מנהל'), 'bot-not-admin error is clear');

state.botAdminIn.add(-1000);
clearCalls();
await handleMessage(gmsg('/kick', { replyTo: TARGET }));
ok(calls('banChatMember').length === 1 && calls('unbanChatMember').length === 1, 'admin kick = ban+unban');
ok(lastText().includes('הורחק'), 'kick confirmation');

await handleMessage(gmsg('/kick'));
ok(lastText().includes('הגב להודעה'), 'kick without reply asks for target');

clearCalls();
await handleMessage(gmsg('/mute 30', { replyTo: TARGET }));
const muteParams = calls('restrictChatMember')[0].params;
ok(muteParams.permissions.can_send_messages === false, 'mute restricts');
ok(muteParams.until_date > Math.floor(Date.now() / 1000), 'mute minutes sets until_date');
await handleMessage(gmsg('/unmute', { replyTo: TARGET }));
ok(calls('restrictChatMember').at(-1).params.permissions.can_send_messages === true, 'unmute restores');

clearCalls();
await handleMessage(gmsg('/ban', { replyTo: TARGET }));
ok(calls('banChatMember').length === 1, 'ban works');
await handleMessage(gmsg('/unban', { replyTo: TARGET }));
ok(calls('unbanChatMember').length === 1, 'unban works');

clearCalls();
await handleMessage(gmsg('/pin', { replyTo: TARGET }));
ok(calls('pinChatMessage').length === 1, 'pin works');
await handleMessage(gmsg('/unpin', { replyTo: TARGET }));
ok(calls('unpinChatMessage').length === 1, 'unpin works');
await handleMessage(gmsg('/del', { replyTo: TARGET }));
ok(calls('deleteMessage').length === 2, 'del deletes target + command');

// ---------- warn x3 = kick ----------
clearCalls();
await handleMessage(gmsg('/warn', { replyTo: TARGET }));
ok(lastText().includes('(1/3)'), 'warn 1/3');
await handleMessage(gmsg('/warnings', { replyTo: TARGET }));
ok(lastText().includes('1/3'), 'warnings count');
await handleMessage(gmsg('/warn', { replyTo: TARGET }));
ok(lastText().includes('(2/3)'), 'warn 2/3');
clearCalls();
await handleMessage(gmsg('/warn', { replyTo: TARGET }));
ok(lastText().includes('3 אזהרות') && lastText().includes('הורחק'), 'warn 3 kicks');
ok(calls('banChatMember').length === 1, 'warn 3 actually bans');
await handleMessage(gmsg('/warnings', { replyTo: TARGET }));
ok(lastText().includes('0/3'), 'warnings reset after kick');
await handleMessage(gmsg('/warn', { replyTo: TARGET }));
await handleMessage(gmsg('/resetwarn', { replyTo: TARGET }));
ok(lastText().includes('אופסו'), 'resetwarn works');

// ---------- antilink ----------
await handleMessage(gmsg('/antilink on'));
ok(lastText().includes('הופעלה'), 'antilink on');
clearCalls();
await handleMessage(gmsg('בואו לכאן https://spam.example.com', { from: MEMBER }));
ok(calls('deleteMessage').length === 1, 'antilink deletes member link');
ok(lastText().includes('קישורים אסורים'), 'antilink warns sender');
clearCalls();
await handleMessage(gmsg('קישור ממנהל https://example.com'));
ok(calls('deleteMessage').length === 0, 'antilink allows admin link');
await handleMessage(gmsg('/antilink off'));
ok(lastText().includes('כובתה'), 'antilink off');
clearCalls();
await handleMessage(gmsg('עכשיו מותר https://example.com', { from: MEMBER }));
ok(calls('deleteMessage').length === 0, 'antilink off allows links');
await handleMessage(gmsg('/antilink', { from: MEMBER }));
ok(lastText().includes('רק מנהלי'), 'antilink toggle is admin-only');

// ---------- admins / tagall / groupinfo / welcome ----------
await handleMessage(gmsg('/admins'));
ok(lastText().includes('בוס') && lastText().includes('👑'), 'admins list');
await handleMessage(gmsg('/groupinfo'));
ok(lastText().includes('קבוצת בדיקה') && lastText().includes('42'), 'groupinfo');
clearCalls();
await handleMessage(gmsg('/tagall ישיבה עכשיו'));
const tagMsg = calls('sendMessage').at(-1).params;
ok(tagMsg.parse_mode === 'HTML' && tagMsg.text.includes('tg://user?id='), 'tagall mentions members');
ok(tagMsg.text.includes('ישיבה עכשיו'), 'tagall custom text');

clearCalls();
await handleMessage({
  message_id: ++seq, chat: GROUP, from: OWNER,
  new_chat_members: [{ id: 9, first_name: 'חדש' }, { id: 10, first_name: 'בוט', is_bot: true }],
});
ok(calls('sendMessage').length === 1 && lastText().includes('ברוך הבא חדש'), 'welcome new member, skips bots');

// group-only command in private
await handleMessage(msg('/mute', { replyTo: TARGET }));
ok(lastText().includes('רק בקבוצות'), 'mute in private rejected clearly');

// ---------- anonymous relay ----------
{
  const A = { id: 101, first_name: 'א' };
  const B = { id: 102, first_name: 'ב' };
  const C = { id: 103, first_name: 'ג' };
  const pm = (text, from) => msg(text, { from, chat: { id: from.id, type: 'private' } });
  const queueRows = () => [...(state.tables.get('anon_queue')?.values() ?? [])];
  const anonRows = () => [...(state.tables.get('anon_users')?.values() ?? [])];
  state.tasks = [];

  await handleMessage(pm('/anon', A));
  const codeA = lastText().match(/שם הקוד שלך: (\S+)/)?.[1];
  ok(codeA && /^[\u0590-\u05FF]+־\d{2}$/.test(codeA), 'anon register gives Hebrew codename');
  await handleMessage(pm('/anon', B));
  const codeB = lastText().match(/שם הקוד שלך: (\S+)/)?.[1];
  ok(codeB && codeB !== codeA, 'anon codenames are unique');
  await handleMessage(pm('/anon', A));
  ok(lastText().includes(codeA), 'anon shows existing codename');

  await handleMessage(gmsg('/anon', { from: A }));
  ok(lastText().includes('רק בצ׳אט פרטי'), 'anon is private-only');
  await handleMessage(pm('/anon help', A));
  ok(lastText().includes('לא Tor'), 'anon help has honest privacy note');

  // send -> queue + task
  clearCalls();
  await handleMessage(pm(`/anon send ${codeB} שלום סודי`, A));
  ok(lastText().includes('נשלח לרשת'), 'anon send confirms without timing info');
  const row1 = queueRows().find((r) => r.body === 'שלום סודי');
  ok(row1 && row1.fromCode === codeA && row1.toCode === codeB && row1.hops === 3,
    'anon send stores queue row with 3 hops');
  const task1 = state.tasks.at(-1);
  ok(task1.name === 'anonHop' && task1.input.token === row1.id &&
    task1.options.delay >= 15 && task1.options.delay <= 45,
    'anon send enqueues hop task with random delay');

  // hops decrement + re-enqueue, final hop delivers
  const tasksBefore = state.tasks.length;
  await handleAnonHop({ token: row1.id });
  ok(queueRows().find((r) => r.id === row1.id).hops === 2 &&
    state.tasks.length === tasksBefore + 1, 'anon hop decrements and re-enqueues');
  await handleAnonHop({ token: row1.id });
  clearCalls();
  await handleAnonHop({ token: row1.id });
  const delivered = calls('sendMessage').at(-1)?.params;
  ok(delivered.chat_id === B.id && delivered.text.includes(codeA) &&
    delivered.text.includes('שלום סודי'), 'anon final hop delivers to recipient');
  ok(delivered.reply_markup.inline_keyboard[0][0].callback_data === `anonreply:${row1.id}`,
    'anon delivery has reply button');
  const afterRow = queueRows().find((r) => r.id === row1.id);
  ok(afterRow.body === '' && afterRow.hops === 0, 'anon body cleared after delivery');

  // reply flow routes back through the relay
  clearCalls();
  await handleCallback({
    id: 'q', data: `anonreply:${row1.id}`, from: B,
    message: { message_id: 10, chat: { id: B.id, type: 'private' } },
  });
  ok(calls('answerCallbackQuery').at(-1).params.text.includes('כתוב את התשובה'),
    'anon reply button prompts for text');
  await handleMessage(pm('תשובה סודית', B));
  ok(lastText().includes('התשובה יצאה לרשת'), 'anon reply confirms');
  const row2 = queueRows().find((r) => r.body === 'תשובה סודית');
  ok(row2 && row2.fromCode === codeB && row2.toCode === codeA && row2.hops === 3,
    'anon reply queued back to original sender');
  await handleAnonHop({ token: row2.id });
  await handleAnonHop({ token: row2.id });
  clearCalls();
  await handleAnonHop({ token: row2.id });
  ok(calls('sendMessage').at(-1).params.chat_id === A.id &&
    lastText().includes('תשובה סודית'), 'anon reply delivered to original sender');

  // block prevents send; block before final hop drops delivery
  await handleMessage(pm(`/anon block ${codeA}`, B));
  const queueBefore = queueRows().length;
  await handleMessage(pm(`/anon send ${codeB} לא יגיע`, A));
  ok(lastText().includes('לא נשלחה') && queueRows().length === queueBefore,
    'anon block prevents send');
  await handleMessage(pm(`/anon unblock ${codeA}`, B));
  await handleMessage(pm(`/anon send ${codeB} ייחסם בדרך`, A));
  const row3 = queueRows().find((r) => r.body === 'ייחסם בדרך');
  await handleMessage(pm(`/anon block ${codeA}`, B));
  await handleAnonHop({ token: row3.id });
  await handleAnonHop({ token: row3.id });
  clearCalls();
  await handleAnonHop({ token: row3.id });
  ok(!calls('sendMessage').some((c) => c.params.text.includes('ייחסם בדרך')),
    'anon block before delivery drops message');
  await handleMessage(pm(`/anon unblock ${codeA}`, B));

  // validation: unknown recipient, self-send, name change rules
  await handleMessage(pm('/anon send לא־קיים־99 היי', A));
  ok(lastText().includes('אין שם קוד כזה'), 'anon unknown recipient rejected');
  await handleMessage(pm(`/anon send ${codeA} לעצמי`, A));
  ok(lastText().includes('לעצמך'), 'anon self-send rejected');
  await handleMessage(pm(`/anon name ${codeB}`, A));
  ok(lastText().includes('תפוס'), 'anon taken codename rejected');
  await handleMessage(pm('/anon name x', A));
  ok(lastText().includes('2–20'), 'anon invalid codename rejected');

  // off stops receiving; wipe removes account + queued rows
  await handleMessage(pm('/anon', C));
  const codeC = lastText().match(/שם הקוד שלך: (\S+)/)?.[1];
  await handleMessage(pm(`/anon send ${codeC} בתור`, A));
  ok(queueRows().some((r) => r.toCode === codeC), 'anon message queued for C');
  await handleMessage(pm('/anon off', C));
  await handleMessage(pm(`/anon send ${codeC} כבוי`, A));
  ok(lastText().includes('כיבה קבלה'), 'anon off rejects new sends');
  await handleMessage(pm('/anon wipe', C));
  ok(!anonRows().some((r) => r.id === C.id) &&
    !queueRows().some((r) => r.toCode === codeC || r.fromCode === codeC),
    'anon wipe removes account and queued rows');
}

const { runAlitaTests } = await import('./alita.mjs');
await runAlitaTests({ ok, msg, gmsg, calls, lastText, clearCalls, state, OWNER, MEMBER, TARGET, handleMessage, handleCallback });

console.log(`\nALL ${passed} TESTS PASSED`);

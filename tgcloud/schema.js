import { table, integer, text } from 'sdk/db';

// Every user the bot has seen.
export const users = table('users', {
  id: integer('id').primaryKey(),
  name: text('name'),
  username: text('username'),
  msgs: integer('msgs').notNull().default(0),
  quizScore: integer('quiz_score').notNull().default(0),
  quizPlayed: integer('quiz_played').notNull().default(0),
});

// Every group the bot is in.
export const groups = table('groups', {
  id: integer('id').primaryKey(),
  title: text('title'),
  msgs: integer('msgs').notNull().default(0),
  antilink: integer('antilink').notNull().default(0),
});

// Members seen talking in each group (for .tagall). id = "groupId:userId".
export const members = table('members', {
  id: text('id').primaryKey(),
  groupId: integer('group_id').notNull(),
  userId: integer('user_id').notNull(),
  name: text('name'),
  username: text('username'),
});

// Warnings per group+user. id = "groupId:userId".
export const warnings = table('warnings', {
  id: text('id').primaryKey(),
  groupId: integer('group_id').notNull(),
  userId: integer('user_id').notNull(),
  count: integer('count').notNull().default(0),
});

// Anonymous relay network users. id = telegram user id.
export const anonUsers = table('anon_users', {
  id: integer('id').primaryKey(),
  codename: text('codename').notNull(),
  enabled: integer('enabled').notNull().default(1),
  blocked: text('blocked').notNull().default(''),
  created: integer('created').notNull().default(0),
});

// Anonymous messages in flight (and delivered rows kept for reply routing).
export const anonQueue = table('anon_queue', {
  id: text('id').primaryKey(),
  fromCode: text('from_code').notNull(),
  toCode: text('to_code').notNull(),
  body: text('body').notNull().default(''),
  hops: integer('hops').notNull().default(3),
  created: integer('created').notNull().default(0),
});

// ---------------------------------------------------------------- Alita module
// Per-group settings as one JSON blob (locks, flood, captcha, greetings...).
export const alitaSettings = table('alita_settings', {
  id: integer('id').primaryKey(),
  json: text('json').notNull().default('{}'),
  updated: integer('updated').notNull().default(0),
});

// Saved notes. id = "chatId:name".
export const alitaNotes = table('alita_notes', {
  id: text('id').primaryKey(),
  chatId: integer('chat_id').notNull(),
  name: text('name').notNull(),
  content: text('content').notNull().default(''),
  fileId: text('file_id'),
  fileType: text('file_type'),
});

// Keyword auto-replies. id = "chatId:keyword".
export const alitaFilters = table('alita_filters', {
  id: text('id').primaryKey(),
  chatId: integer('chat_id').notNull(),
  keyword: text('keyword').notNull(),
  content: text('content').notNull().default(''),
});

// Blacklisted words. id = "chatId:word".
export const alitaBlacklist = table('alita_blacklist', {
  id: text('id').primaryKey(),
  chatId: integer('chat_id').notNull(),
  word: text('word').notNull(),
});

// Keyword -> emoji reaction. id = "chatId:keyword".
export const alitaReactions = table('alita_reactions', {
  id: text('id').primaryKey(),
  chatId: integer('chat_id').notNull(),
  keyword: text('keyword').notNull(),
  emoji: text('emoji').notNull(),
});

// Approved (watcher-exempt) users. id = "chatId:userId".
export const alitaApprovals = table('alita_approvals', {
  id: text('id').primaryKey(),
  chatId: integer('chat_id').notNull(),
  userId: integer('user_id').notNull(),
  name: text('name'),
});

// Pending captchas. id = "chatId:userId".
export const alitaCaptcha = table('alita_captcha', {
  id: text('id').primaryKey(),
  chatId: integer('chat_id').notNull(),
  userId: integer('user_id').notNull(),
  answer: text('answer').notNull(),
  attempts: integer('attempts').notNull().default(0),
  expires: integer('expires').notNull().default(0),
  joinRequest: integer('join_request').notNull().default(0),
  held: text('held').notNull().default(''),
  name: text('name'),
});

// When each member joined (probation). id = "chatId:userId".
export const alitaJoined = table('alita_joined', {
  id: text('id').primaryKey(),
  chatId: integer('chat_id').notNull(),
  userId: integer('user_id').notNull(),
  joinedAt: integer('joined_at').notNull().default(0),
});

// Moderation log (bans/mutes/kicks/warns). id = random token.
export const alitaBanLog = table('alita_ban_log', {
  id: text('id').primaryKey(),
  chatId: integer('chat_id').notNull(),
  userId: integer('user_id').notNull(),
  action: text('action').notNull(),
  reason: text('reason').notNull().default(''),
  byId: integer('by_id').notNull().default(0),
  until: integer('until').notNull().default(0),
  created: integer('created').notNull().default(0),
});

// Federations.
export const alitaFederations = table('alita_federations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  ownerId: integer('owner_id').notNull(),
  json: text('json').notNull().default('{}'),
  created: integer('created').notNull().default(0),
});

// Chat -> federation. id = chatId.
export const alitaFedChats = table('alita_fed_chats', {
  id: integer('id').primaryKey(),
  fedId: text('fed_id').notNull(),
  title: text('title'),
});

// Federation admins. id = "fedId:userId".
export const alitaFedAdmins = table('alita_fed_admins', {
  id: text('id').primaryKey(),
  fedId: text('fed_id').notNull(),
  userId: integer('user_id').notNull(),
  name: text('name'),
});

// Federation bans. id = "fedId:userId".
export const alitaFbans = table('alita_fbans', {
  id: text('id').primaryKey(),
  fedId: text('fed_id').notNull(),
  userId: integer('user_id').notNull(),
  reason: text('reason').notNull().default(''),
  byId: integer('by_id').notNull().default(0),
  created: integer('created').notNull().default(0),
});

// Recurring scheduled messages. id = random token.
export const alitaRecurring = table('alita_recurring', {
  id: text('id').primaryKey(),
  chatId: integer('chat_id').notNull(),
  content: text('content').notNull(),
  intervalSec: integer('interval_sec').notNull(),
  nextRun: integer('next_run').notNull().default(0),
  active: integer('active').notNull().default(1),
});

// Spam-filter samples. id = random token.
export const alitaSpamSamples = table('alita_spam_samples', {
  id: text('id').primaryKey(),
  chatId: integer('chat_id').notNull(),
  content: text('content').notNull(),
  created: integer('created').notNull().default(0),
});

// PM -> group connection. id = userId.
export const alitaConnections = table('alita_connections', {
  id: integer('id').primaryKey(),
  chatId: integer('chat_id').notNull(),
  title: text('title'),
});

// Bot team (dev/sudo), owner-gated. id = userId.
export const alitaTeam = table('alita_team', {
  id: integer('id').primaryKey(),
  role: text('role').notNull(),
  name: text('name'),
});

import { handleChatMember } from '../lib/alita.js';

export default async function (update) {
  await handleChatMember(update);
}

import { handleChatJoinRequest } from '../lib/alita.js';

export default async function (request) {
  await handleChatJoinRequest(request);
}

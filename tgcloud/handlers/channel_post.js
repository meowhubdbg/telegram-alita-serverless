import { handleChannelPost } from '../lib/alita.js';

export default async function (message) {
  await handleChannelPost(message);
}

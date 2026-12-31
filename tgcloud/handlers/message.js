import { handleMessage } from '../lib/md.js';

export default async function (message) {
  await handleMessage(message);
}

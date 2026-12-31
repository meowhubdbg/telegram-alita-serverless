import { handleEditedMessage } from '../lib/alita.js';

export default async function (message) {
  await handleEditedMessage(message);
}

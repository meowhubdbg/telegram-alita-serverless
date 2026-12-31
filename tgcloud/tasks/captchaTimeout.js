import { handleCaptchaTimeout } from '../lib/alita.js';

export default async function (input) {
  await handleCaptchaTimeout(input);
}

/* Cloudflare Pages Edge Worker
 * Injects API keys from Cloudflare Environment Variables into env.js
 * So env.js never needs to be committed to GitHub.
 *
 * Setup in Cloudflare Pages Dashboard:
 *   Settings → Environment Variables → Add:
 *   - OPENROUTER_API_KEY = sk-or-v1-xxxx...
 *   - TELEGRAM_BOT_TOKEN = (optional)
 *   - TELEGRAM_CHAT_ID   = (optional)
 */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Intercept /env.js and inject real keys from Cloudflare env vars
    if (url.pathname === '/env.js') {
      const apiKey = env.OPENROUTER_API_KEY || '';
      const telegramToken = env.TELEGRAM_BOT_TOKEN || '';
      const telegramChatId = env.TELEGRAM_CHAT_ID || '';

      const envScript = `// INFI-BOARD Environment — injected by Cloudflare Edge Worker
window.ENV = window.ENV || {
  OPENROUTER_API_KEY: ${JSON.stringify(apiKey)},
  INFI_AI_KEY: ${JSON.stringify(apiKey)}
};
window.ENV.TELEGRAM_BOT_TOKEN = ${JSON.stringify(telegramToken)};
window.ENV.TELEGRAM_CHAT_ID = ${JSON.stringify(telegramChatId)};
`;

      return new Response(envScript, {
        headers: {
          'Content-Type': 'application/javascript',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
        },
      });
    }

    // All other requests — serve normally from Cloudflare Pages static assets
    return env.ASSETS.fetch(request);
  },
};

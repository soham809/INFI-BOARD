const ALLOWED_METHODS = new Set([
  "sendMessage",
  "editMessageText",
  "pinChatMessage",
  "getChat",
  "sendDocument",
  "getFile",
]);

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const botToken = env.TELEGRAM_BOT_TOKEN || "";
  const chatId = env.TELEGRAM_CHAT_ID || "";
  const pathParts = Array.isArray(params.path)
    ? params.path
    : params.path
      ? [params.path]
      : [];

  if (pathParts.length === 1 && pathParts[0] === "status") {
    return jsonResponse({
      ok: true,
      configured: Boolean(botToken && chatId),
    });
  }

  if (!botToken || !chatId) {
    return jsonResponse(
      {
        ok: false,
        error_code: 500,
        description:
          "Telegram environment variables are not configured on Cloudflare Pages",
      },
      500,
    );
  }

  // Proxy file downloads: GET /api/telegram/file/<file_path>
  if (pathParts.length >= 2 && pathParts[0] === "file") {
    if (request.method !== "GET") {
      return jsonResponse({ ok: false, description: "Method not allowed" }, 405);
    }
    const rawFilePath = pathParts.slice(1).join("/");
    if (!rawFilePath || rawFilePath.includes("..")) {
      return jsonResponse({ ok: false, description: "Invalid file path" }, 400);
    }
    const tgFileUrl = `https://api.telegram.org/file/bot${botToken}/${rawFilePath}`;
    const tgResp = await fetch(tgFileUrl);
    const headers = new Headers(tgResp.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(tgResp.body, {
      status: tgResp.status,
      headers,
    });
  }

  // Proxy allowed Bot API methods: /api/telegram/<method>
  if (pathParts.length !== 1 || !ALLOWED_METHODS.has(pathParts[0])) {
    return jsonResponse(
      { ok: false, description: "Unsupported Telegram method" },
      404,
    );
  }

  const method = pathParts[0];
  const reqUrl = new URL(request.url);
  const tgUrl = new URL(`https://api.telegram.org/bot${botToken}/${method}`);
  for (const [k, v] of reqUrl.searchParams.entries()) {
    tgUrl.searchParams.set(k, v);
  }

  if (method === "getChat" && !tgUrl.searchParams.get("chat_id")) {
    tgUrl.searchParams.set("chat_id", chatId);
  }

  const init = { method: request.method };

  if (request.method !== "GET" && request.method !== "HEAD") {
    const contentType = request.headers.get("content-type") || "";
    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      if (!formData.get("chat_id")) {
        formData.set("chat_id", chatId);
      }
      init.body = formData;
    } else if (contentType.includes("application/json")) {
      const rawText = await request.text();
      let payload = {};
      try {
        payload = rawText ? JSON.parse(rawText) : {};
      } catch {
        return jsonResponse(
          { ok: false, description: "Invalid JSON payload" },
          400,
        );
      }
      if (
        (method === "sendMessage" ||
          method === "editMessageText" ||
          method === "pinChatMessage") &&
        !payload.chat_id
      ) {
        payload.chat_id = chatId;
      }
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(payload);
    } else {
      init.headers = contentType ? { "Content-Type": contentType } : undefined;
      init.body = request.body;
    }
  }

  const tgResp = await fetch(tgUrl.toString(), init);
  const respHeaders = new Headers(tgResp.headers);
  respHeaders.set("Cache-Control", "no-store");
  return new Response(tgResp.body, {
    status: tgResp.status,
    headers: respHeaders,
  });
}

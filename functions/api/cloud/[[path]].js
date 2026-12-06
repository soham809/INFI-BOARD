const ALLOWED_GET_METHODS = new Set(["getChat", "getFile"]);
const ALLOWED_POST_METHODS = new Set([
  "sendMessage",
  "editMessageText",
  "pinChatMessage",
  "sendDocument",
]);

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

function getProvidedApiKey(request) {
  const headerKey = request.headers.get("X-INFI-Cloud-Key");
  if (headerKey) return headerKey.trim();

  const authHeader = request.headers.get("Authorization") || "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }
  return "";
}

async function timingSafeEqual(a, b) {
  if (!a || !b) return false;
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

function isValidCloudFilePath(rawPath) {
  if (!rawPath) return false;
  let decoded;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return false;
  }
  if (
    decoded.startsWith("/") ||
    decoded.includes("..") ||
    decoded.includes("\\") ||
    decoded.includes("?") ||
    decoded.includes("#") ||
    decoded.includes("@")
  ) {
    return false;
  }
  return true;
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const reqUrl = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (origin && origin !== reqUrl.origin) {
    return jsonResponse(
      { ok: false, error_code: 403, description: "Cross-origin requests are not allowed" },
      403,
    );
  }

  const apiBase = (env.INFI_CLOUD_API_BASE || "").replace(/\/+$/, "");
  const botToken = env.INFI_CLOUD_BOT_TOKEN || "";
  const channelId = env.INFI_CLOUD_CHANNEL_ID || "";
  const proxyApiKey = env.INFI_CLOUD_API_KEY || "";
  const providedKey = getProvidedApiKey(request);

  const pathParts = Array.isArray(params.path)
    ? params.path
    : params.path
      ? [params.path]
      : [];

  if (pathParts.length === 1 && pathParts[0] === "status") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse({ ok: false, description: "Method not allowed" }, 405);
    }
    const authConfigured = Boolean(proxyApiKey);
    const authenticated = authConfigured
      ? await timingSafeEqual(providedKey, proxyApiKey)
      : false;
    return jsonResponse({
      ok: true,
      configured: Boolean(apiBase && botToken && channelId && authConfigured),
      authRequired: true,
      authConfigured,
      authenticated,
    });
  }

  if (!apiBase || !botToken || !channelId) {
    return jsonResponse(
      {
        ok: false,
        error_code: 500,
        description:
          "INFI-CLOUD environment variables are not configured on Cloudflare Pages",
      },
      500,
    );
  }

  if (!proxyApiKey) {
    return jsonResponse(
      {
        ok: false,
        error_code: 500,
        description:
          "INFI_CLOUD_API_KEY environment variable is not configured on Cloudflare Pages",
      },
      500,
    );
  }

  if (!(await timingSafeEqual(providedKey, proxyApiKey))) {
    return jsonResponse(
      {
        ok: false,
        error_code: 401,
        description: "Unauthorized: missing or invalid INFI-CLOUD access key",
      },
      401,
      { "WWW-Authenticate": 'Bearer realm="INFI-CLOUD"' },
    );
  }

  // Proxy file downloads: GET /api/cloud/file/<file_path>
  if (pathParts.length >= 2 && pathParts[0] === "file") {
    if (request.method !== "GET") {
      return jsonResponse({ ok: false, description: "Method not allowed" }, 405);
    }
    const rawFilePath = pathParts.slice(1).join("/");
    if (!isValidCloudFilePath(rawFilePath)) {
      return jsonResponse({ ok: false, description: "Invalid file path" }, 400);
    }
    const upstreamFileUrl = `${apiBase}/file/bot${botToken}/${rawFilePath}`;
    const upstreamResp = await fetch(upstreamFileUrl);
    const headers = new Headers(upstreamResp.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(upstreamResp.body, {
      status: upstreamResp.status,
      headers,
    });
  }

  if (pathParts.length !== 1) {
    return jsonResponse(
      { ok: false, description: "Unsupported INFI-CLOUD method" },
      404,
    );
  }

  const method = pathParts[0];
  const isGetMethod = ALLOWED_GET_METHODS.has(method);
  const isPostMethod = ALLOWED_POST_METHODS.has(method);
  if (!isGetMethod && !isPostMethod) {
    return jsonResponse(
      { ok: false, description: "Unsupported INFI-CLOUD method" },
      404,
    );
  }

  if (isGetMethod && request.method !== "GET") {
    return jsonResponse({ ok: false, description: "Method not allowed" }, 405);
  }
  if (isPostMethod && request.method !== "POST") {
    return jsonResponse({ ok: false, description: "Method not allowed" }, 405);
  }

  const upstreamUrl = new URL(`${apiBase}/bot${botToken}/${method}`);
  for (const [k, v] of reqUrl.searchParams.entries()) {
    if (k !== "chat_id") {
      upstreamUrl.searchParams.set(k, v);
    }
  }

  if (method === "getChat") {
    upstreamUrl.searchParams.set("chat_id", channelId);
  }

  const init = { method: request.method };

  if (isPostMethod) {
    const contentType = request.headers.get("content-type") || "";
    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      formData.set("chat_id", channelId);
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
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        return jsonResponse(
          { ok: false, description: "JSON payload must be an object" },
          400,
        );
      }
      if (
        method === "sendMessage" ||
        method === "editMessageText" ||
        method === "pinChatMessage"
      ) {
        payload.chat_id = channelId;
      }
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(payload);
    } else {
      return jsonResponse(
        { ok: false, description: "Unsupported Content-Type" },
        415,
      );
    }
  }

  const upstreamResp = await fetch(upstreamUrl.toString(), init);
  const respHeaders = new Headers(upstreamResp.headers);
  respHeaders.set("Cache-Control", "no-store");
  respHeaders.set("X-Content-Type-Options", "nosniff");
  return new Response(upstreamResp.body, {
    status: upstreamResp.status,
    headers: respHeaders,
  });
}

// Info: (20261219 - Luphia) 把請求原樣轉發到 gateway，並以串流方式回傳回應（不緩衝，SSE 可逐筆送達）。
// Info: (20261219 - Luphia) Caloud 每個專案只有一個對外服務，所以 API 路徑暫時經由 web 轉發；
// Info: (20261219 - Luphia) 之後若 API 有獨立網域直達 gateway，可移除這層。
import { request as http } from "node:http";
import { request as https } from "node:https";
import { Readable, pipeline } from "node:stream";
import type { ReadableStream as NodeStream } from "node:stream/web";

const HOP_BY_HOP = ["connection", "keep-alive", "transfer-encoding", "upgrade", "host", "content-length"];

// Info: (20270102 - Luphia) 批次的排隊與非串流推理可能一起超過 fetch 的標頭等待上限。以閘道的 20 分鐘上限加 1 分鐘分詞及轉送時間為限。
function proxyChat(req: Request, target: URL, headers: Headers): Promise<Response> {
  return new Promise((resolve, reject) => {
    headers.set("accept-encoding", "identity");
    const send = target.protocol === "https:" ? https : http;
    const upstream = send(target, {
      method: "POST",
      headers: Object.fromEntries(headers),
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(21 * 60_000)]),
    }, (res) => {
      const out = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value == null || HOP_BY_HOP.includes(key)) continue;
        if (Array.isArray(value)) value.forEach((v) => out.append(key, v));
        else out.set(key, value);
      }
      const status = res.statusCode ?? 502;
      if ([204, 205, 304].includes(status)) {
        res.resume();
        return resolve(new Response(null, { status, headers: out }));
      }
      resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status, headers: out }));
    });
    upstream.on("error", reject);
    if (!req.body) return upstream.end();
    pipeline(Readable.fromWeb(req.body as NodeStream), upstream, (error) => {
      if (error) reject(error);
    });
  });
}

export async function proxyToGateway(req: Request): Promise<Response> {
  const base = process.env.GATEWAY_URL ?? "http://gateway:8080";
  const src = new URL(req.url);
  const target = new URL(src.pathname + src.search, base);

  const headers = new Headers(req.headers);
  for (const h of HOP_BY_HOP) headers.delete(h);

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  try {
    if (req.method === "POST" && src.pathname === "/v1/chat/completions") return await proxyChat(req, target, headers);
    const upstream = await fetch(target, {
      method: req.method,
      headers,
      body: hasBody ? req.body : undefined,
      redirect: "manual",
      signal: req.signal,
      // Info: (20261219 - Luphia) 串流請求主體需要這個選項（Node fetch）
      ...(hasBody ? { duplex: "half" } : {}),
    } as RequestInit);

    const out = new Headers(upstream.headers);
    // Info: (20261219 - Luphia) fetch 已自動解壓縮，這些標頭不再正確
    for (const h of ["content-encoding", "content-length", "transfer-encoding", "connection"]) out.delete(h);
    return new Response(upstream.body, { status: upstream.status, headers: out });
  } catch {
    return Response.json({ error: { message: "gateway unavailable", type: "bad_gateway" } }, { status: 502 });
  }
}

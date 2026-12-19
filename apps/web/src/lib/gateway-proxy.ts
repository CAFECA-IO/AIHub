// Info: (20261219 - Luphia) 把請求原樣轉發到 gateway，並以串流方式回傳回應（不緩衝，SSE 可逐筆送達）。
// Info: (20261219 - Luphia) Caloud 每個專案只有一個對外服務，所以 API 路徑暫時經由 web 轉發；
// Info: (20261219 - Luphia) 之後若 API 有獨立網域直達 gateway，可移除這層。
const HOP_BY_HOP = ["connection", "keep-alive", "transfer-encoding", "upgrade", "host", "content-length"];

export async function proxyToGateway(req: Request): Promise<Response> {
  const base = process.env.GATEWAY_URL ?? "http://gateway:8080";
  const src = new URL(req.url);
  const target = new URL(src.pathname + src.search, base);

  const headers = new Headers(req.headers);
  for (const h of HOP_BY_HOP) headers.delete(h);

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  try {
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

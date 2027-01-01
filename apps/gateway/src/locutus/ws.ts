/** Info: (20261219 - Luphia) 把 Locutus 集線器接到閘道的 HTTP 伺服器：節點以 WebSocket 連到 `/locutus/link`。 */
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { LocutusHub } from "./hub";

export const LINK_PATH = "/locutus/link";

export interface LinkServerOptions {
  path?: string;
  /** Info: (20261219 - Luphia) 多久送一次 ping；節點 60 秒沒收到任何訊框會重連。預設 20 秒 */
  pingMs?: number;
  /** Info: (20261219 - Luphia) 單一訊框的上限；回應內容以 data 訊框分段送來，預設 32 MiB */
  maxPayload?: number;
}

/**
 * Info: (20261219 - Luphia) 在 server 上處理 `/locutus/link` 的 WebSocket upgrade；其他路徑的 upgrade 一律拒絕。
 * 回傳的函式會關閉所有節點連線並停止計時器。
 */
export function attachLocutusLink(server: Server, hub: LocutusHub, o: LinkServerOptions = {}): () => void {
  const path = o.path ?? LINK_PATH;
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: o.maxPayload ?? 32 * 1024 * 1024,
    // Info: (20270101 - Luphia) 節點在連線後才驗證身分，握手時不接受訊息壓縮，避免驗證前的解壓縮負擔。
    perMessageDeflate: false,
  });
  const alive = new WeakMap<WebSocket, boolean>();

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "/", "http://gateway");
    if (url.pathname !== path) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      alive.set(ws, true);
      const session = hub.accept({
        send: (text) => {
          if (ws.readyState !== ws.OPEN) throw new Error("Locutus link closed");
          ws.send(text);
        },
        close: () => ws.close(),
      });
      ws.on("pong", () => alive.set(ws, true));
      ws.on("message", (data, isBinary) => {
        alive.set(ws, true);
        if (!isBinary) session.message(data.toString());
      });
      ws.on("close", () => session.closed());
      ws.on("error", () => ws.terminate());
    });
  };
  server.on("upgrade", onUpgrade);

  // Info: (20261219 - Luphia) 存活檢查：上一輪 ping 之後沒有任何回應的連線直接切斷
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, o.pingMs ?? 20_000);
  timer.unref();

  return () => {
    clearInterval(timer);
    server.off("upgrade", onUpgrade);
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  };
}

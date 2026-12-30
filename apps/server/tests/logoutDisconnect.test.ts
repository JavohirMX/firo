import http from "node:http";

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import WebSocket from "ws";

import { Storage } from "../src/db/storage.js";
import { RateLimiter } from "../src/http/rateLimit.js";
import { createHttpHandler } from "../src/http/routes.js";
import { loadConfig } from "../src/config.js";
import { WebSocketRelay } from "../src/ws/relay.js";

/**
 * Signing out must also end the board sockets opened with that session.
 * Revoking the session row alone left the socket syncing with its old role,
 * so a signed-out browser kept read and write access to the board.
 */
describe("Logout disconnects the signed-out session's clients", () => {
  let db: Database.Database;
  let storage: Storage;
  let server: http.Server;
  let serverUrl: string;
  let wsUrl: string;
  let relay: WebSocketRelay;

  interface TrackedSocket {
    ws: WebSocket;
    closeCode: number | null;
  }

  const waitFor = async (
    predicate: () => boolean,
    timeoutMs = 3_000,
  ): Promise<boolean> => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (predicate()) {
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return predicate();
  };

  const connect = (query: string): Promise<TrackedSocket> =>
    new Promise((resolve, reject) => {
      const tracked: TrackedSocket = {
        ws: new WebSocket(`${wsUrl}?${query}`),
        closeCode: null,
      };
      tracked.ws.on("close", (code) => {
        tracked.closeCode = code;
      });
      tracked.ws.on("open", () => resolve(tracked));
      tracked.ws.on("error", reject);
    });

  const signOut = (sessionToken: string) =>
    fetch(`${serverUrl}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: `firo_session=${sessionToken}` },
    });

  beforeEach(async () => {
    db = new Database(":memory:");
    storage = new Storage(db);
    const handler = createHttpHandler({
      storage,
      config: loadConfig({ sessionTtlMs: 3600_000 }),
      authRateLimiter: new RateLimiter(100, 60_000),
    });
    server = http.createServer((req, res) => {
      void handler(req, res).catch(() => {
        res.writeHead(500);
        res.end();
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const port = (server.address() as { port: number }).port;
    serverUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;
    relay = new WebSocketRelay({ storage, server });

    storage.createUser({
      id: "out-owner",
      username: "out-owner",
      password_hash: "unused",
      salt: "unused",
      is_admin: 0,
    });
    storage.createUser({
      id: "out-other",
      username: "out-other",
      password_hash: "unused",
      salt: "unused",
      is_admin: 0,
    });
    storage.createBoard("out-board", "Board", "out-owner");
    storage.createShare({
      id: "id-out-share",
      boardId: "out-board",
      token: "out-share",
      role: "editor",
      expires_at: null,
    });
    // The second user reaches the same board through their own share, so both
    // sockets sit in one room and the test can tell the two apart.
    storage.createShare({
      id: "id-out-other-share",
      boardId: "out-board",
      token: "out-other-share",
      role: "editor",
      expires_at: null,
    });
  });

  afterEach(async () => {
    relay.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    storage.close();
  });

  it("closes the socket opened with the session that signed out", async () => {
    storage.createSession("out-sess-1", "out-owner", 60_000);
    const client = await connect("boardId=out-board&token=out-sess-1");
    expect(client.closeCode).toBeNull();

    const res = await signOut("out-sess-1");
    expect(res.status).toBe(200);
    expect(storage.getSession("out-sess-1")).toBeNull();

    expect(await waitFor(() => client.closeCode === 4403)).toBe(true);
  });

  it("leaves another user's socket open", async () => {
    storage.createSession("out-sess-2", "out-owner", 60_000);
    storage.createSession("out-sess-other", "out-other", 60_000);

    const signingOut = await connect("boardId=out-board&token=out-sess-2");
    const otherUser = await connect(
      "boardId=out-board&shareToken=out-other-share&token=out-sess-other",
    );

    await signOut("out-sess-2");
    expect(await waitFor(() => signingOut.closeCode === 4403)).toBe(true);
    // Give a wrongful disconnect a chance to happen.
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(otherUser.closeCode).toBeNull();
    expect(otherUser.ws.readyState).toBe(WebSocket.OPEN);
    otherUser.ws.close();
  });

  it("leaves the same user's other session open", async () => {
    storage.createSession("out-sess-3a", "out-owner", 60_000);
    storage.createSession("out-sess-3b", "out-owner", 60_000);

    const signingOut = await connect("boardId=out-board&token=out-sess-3a");
    const secondDevice = await connect("boardId=out-board&token=out-sess-3b");

    await signOut("out-sess-3a");
    expect(await waitFor(() => signingOut.closeCode === 4403)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 500));

    // Signing out on one device is not signing out on the other.
    expect(secondDevice.closeCode).toBeNull();
    expect(secondDevice.ws.readyState).toBe(WebSocket.OPEN);
    expect(storage.getSession("out-sess-3b")).not.toBeNull();
    secondDevice.ws.close();
  });

  it("leaves a share-link client open", async () => {
    storage.createSession("out-sess-4", "out-owner", 60_000);

    const owner = await connect("boardId=out-board&token=out-sess-4");
    const guest = await connect("boardId=out-board&shareToken=out-share");

    await signOut("out-sess-4");
    expect(await waitFor(() => owner.closeCode === 4403)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 500));

    // The guest never presented the session, so it is not signed out by it.
    expect(guest.closeCode).toBeNull();
    expect(guest.ws.readyState).toBe(WebSocket.OPEN);
    guest.ws.close();
  });

  it("signing out without a session closes nothing", async () => {
    storage.createSession("out-sess-5", "out-owner", 60_000);
    const client = await connect("boardId=out-board&token=out-sess-5");

    const res = await fetch(`${serverUrl}/api/auth/logout`, { method: "POST" });
    expect(res.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(client.closeCode).toBeNull();
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    client.ws.close();
  });
});

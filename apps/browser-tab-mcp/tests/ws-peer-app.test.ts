/**
 * ChatGPT's browser claims to be Chrome. Two "chrome" hellos, one of them from
 * ChatGPT.app, must become two sessions instead of the second evicting the first.
 */

import type { BrowserId } from "@george43g/shared-types";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { ExtensionServer } from "../src/daemon/ws-server.js";

const PORT = 19600 + Math.floor(Math.random() * 300);
const hello = JSON.stringify({ type: "hello", browser: "chrome", extVersion: "t", token: "tok" });
const snapshot = JSON.stringify({ type: "snapshot", windows: [], groups: [] });

let server: ExtensionServer | null = null;
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const s of sockets) s.terminate();
  sockets.length = 0;
  await server?.stop();
  server = null;
});

/** Sends the snapshot right behind the hello, without waiting for the ack. */
function connect(): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/`);
    sockets.push(ws);
    ws.on("error", reject);
    ws.on("open", () => {
      ws.send(hello);
      ws.send(snapshot);
    });
    ws.on("message", (raw) => {
      if ((JSON.parse(String(raw)) as { type: string }).type === "helloAck") resolve();
    });
  });
}

describe("a chrome claim from ChatGPT.app", () => {
  it("gets its own session, and a snapshot sent during the lookup is kept", async () => {
    const owners = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/ChatGPT.app/Contents/MacOS/Codex",
    ];
    const snapshots: BrowserId[] = [];
    server = new ExtensionServer({
      port: PORT,
      token: "tok",
      onSnapshot: (b) => snapshots.push(b),
      onDisconnect: () => {},
      peerExecutable: async () => {
        await new Promise((r) => setTimeout(r, 30));
        return owners.shift();
      },
    });
    await server.start();
    await connect();
    await connect();
    expect(server.connectedBrowsers()).toEqual(["chrome", "chatgpt"]);
    await vi.waitFor(() => expect(snapshots).toEqual(["chrome", "chatgpt"]));
  });
});

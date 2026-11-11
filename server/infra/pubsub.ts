import { Server as IOServer } from "socket.io";
import type { Server as HttpServer } from "node:http";

// Minimal socket.io pub/sub, modeled on mulmoclaude's server/events/pub-sub.
// Channel names are socket.io rooms — subscribe/unsubscribe map to
// socket.join / socket.leave, and publish broadcasts to the room.
// socket.io handles reconnect / heartbeat / transport for us.
// What a module that only ANNOUNCES needs. Depending on the whole createPubSub return type
// instead means every such module — and every test fake — has to grow a method it never
// calls each time this file gains one.
export interface Publisher {
  publish(channel: string, data: unknown): void;
}

// Which ONE subscriber an action goes to. Pure, so the rule can be tested without a socket
// server — it decides where an agent's column appears. In order:
//   1. the tab whose grid holds the pane that ASKED (`holder`), visible or not — the column
//      belongs beside its parent;
//   2. a tab that is showing the grid, a visible one first;
//   3. a tab the operator is looking at;
//   4. the first one, which is all there was before tabs reported anything.
// 2 exists because "visible" alone is not "the grid" (operator report 2026-11-11): a Reader
// tab in a second window is visible too, and when the room listed it first it took the
// column, navigated itself to /terminals and became a second MulmoTerminal.
export function pickOneSubscriber(
  room: readonly string[],
  hidden: ReadonlySet<string>,
  grids: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  holder: string | null = null,
): string | null {
  if (room.length === 0) return null;
  if (holder) {
    const home = room.find((id) => grids.get(id)?.has(holder));
    if (home) return home;
  }
  const gridTabs = room.filter((id) => grids.has(id));
  const pool = gridTabs.length > 0 ? gridTabs : room;
  return pool.find((id) => !hidden.has(id)) ?? pool[0];
}

/** The session ids a tab says its grid holds, or null when the report is not a list. */
export function gridReportOf(report: unknown): Set<string> | null {
  if (!Array.isArray(report)) return null;
  return new Set(report.filter((id): id is string => typeof id === "string" && id.length > 0));
}

export function createPubSub(server: HttpServer, isAllowedOrigin: (origin: string | undefined, remoteAddress: string | undefined) => boolean = () => true) {
  const io = new IOServer(server, {
    path: "/ws/pubsub",
    transports: ["websocket"],
    // Reject cross-origin connections so an untrusted website can't subscribe to
    // session activity. allowRequest covers the websocket handshake; cors covers
    // any polling/preflight.
    allowRequest: (req, cb) => cb(null, isAllowedOrigin(req.headers.origin, req.socket?.remoteAddress)),
    cors: {
      // Socket.IO hands this callback no request, so there is genuinely no peer to check —
      // spelled out rather than omitted. allowRequest above gates the actual handshake and
      // does see the socket, so this covers only polling/preflight.
      origin: (origin, cb) => cb(null, isAllowedOrigin(origin, undefined)),
      credentials: true,
    },
  });

  // Which tabs are actually in front of someone (operator report 2026-09-14). A tab reports
  // its own document.visibilityState on connect and whenever it changes; publishToOne uses it
  // to pick a window the operator can SEE. Sockets default to visible: a client that never
  // reports is a client that behaves the way every client behaved before this existed.
  const hidden = new Set<string>();
  // Which tabs are showing the grid, and the sessions each one's grid holds (operator report
  // 2026-11-11). A tab reports the list while its grid is the active view and null when it
  // leaves; a tab that never reports is simply not known to be a grid.
  const grids = new Map<string, Set<string>>();

  io.on("connection", (socket) => {
    socket.on("subscribe", (channel) => {
      if (typeof channel === "string") socket.join(channel);
    });
    socket.on("unsubscribe", (channel) => {
      if (typeof channel === "string") socket.leave(channel);
    });
    socket.on("presence", (state) => {
      if (state === "hidden") hidden.add(socket.id);
      else if (state === "visible") hidden.delete(socket.id);
    });
    socket.on("grid", (report) => {
      const sessions = gridReportOf(report);
      if (sessions) grids.set(socket.id, sessions);
      else grids.delete(socket.id);
    });
    socket.on("disconnect", () => {
      hidden.delete(socket.id);
      grids.delete(socket.id);
    });
  });

  // For the log line: WHY this tab was chosen, which is the first thing to read when a column
  // lands in the wrong window.
  const describeTarget = (target: string, holder: string | null): string => {
    const seen = hidden.has(target) ? "hidden" : "visible";
    if (holder !== null && grids.get(target)?.has(holder)) return `holds the asking pane, ${seen}`;
    return `${grids.has(target) ? "grid" : "not a grid"}, ${seen}`;
  };

  return {
    publish(channel: string, data: unknown) {
      io.to(channel).emit("data", { channel, data });
    },
    // How many sockets are in the room. A publish is fire-and-forget, so a caller that
    // NEEDS someone to act on the message (the phone asking the grid to open a terminal,
    // #831) has to check first — otherwise "no browser is open" is indistinguishable from
    // success, and the phone reports a launch that never happened.
    subscriberCount(channel: string): number {
      return io.sockets.adapter.rooms.get(channel)?.size ?? 0;
    },
    // Deliver to exactly ONE subscriber, and say whether anyone got it.
    //
    // `publish` broadcasts, which is right for the channels that announce a fact — a dir's
    // config changed, a session became active — since every tab reacting is the point and
    // reacting twice costs nothing. A message that asks for an ACTION is the opposite: with
    // two MulmoTerminal tabs open, a broadcast would have each of them open a terminal, so
    // one tap on the phone spawns as many PTYs as there are tabs.
    // Which ONE gets it: see pickOneSubscriber. `holder` is the session that asked, when the
    // caller knows it.
    //
    // It used to be whichever socket the room happened to list first, which is insertion
    // order — so a MulmoTerminal left open in a background window (or a browser some other
    // tool drove) collected every column an agent asked for, and the operator watched nothing
    // appear in the window in front of them. "It opened SOMEWHERE" is the worst outcome here:
    // the session starts, the work happens, and there is no sign of it.
    publishToOne(channel: string, data: unknown, holder: string | null = null): boolean {
      const room = [...(io.sockets.adapter.rooms.get(channel) ?? [])];
      const target = pickOneSubscriber(room, hidden, grids, holder);
      if (target === null) return false;
      if (room.length > 1) console.log(`[pubsub] ${channel} -> 1 of ${room.length} subscribers (${describeTarget(target, holder)})`);
      io.to(target).emit("data", { channel, data });
      return true;
    },
  };
}

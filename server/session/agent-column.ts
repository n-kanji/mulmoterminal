// Whether POST /api/workspace/column can be served, and what to publish (R8). Pure (no I/O)
// so every refusal is unit-tested; the caller supplies the directory check and how many
// browsers are listening — the same split decideLaunchTerminal (#831) uses.
import { isRecord } from "../../common/isRecord.js";
import { isAgentColumnPage } from "../../common/agentApi.js";
import { MAX_PAGES } from "../../common/gridLimits.js";

export interface AgentColumnRequest {
  /** The directory the column runs in, as the host resolved it. */
  cwd: string;
  /** The first turn to auto-run, or null. Held server-side (agent-prompt-queue.ts). */
  prompt: string | null;
  label: string | null;
  /** The session id of the pane that asked (operator request 2026-09-08), or null. Accepted
   *  with or without the tmux `mt-` prefix, because `tmux display-message -p '#{session_name}'`
   *  is how a pane learns its own id and that is what it prints. */
  parent: string | null;
  /** An existing session to show in the column instead of starting one (operator request
   *  2026-11-11), or null. Same `mt-` tolerance as `parent`. */
  session: string | null;
  /** The page the column goes to (operator request 2026-12-07) — the number on the tab, 1 for
   *  the first — or null for the usual placement. */
  page: number | null;
}

export type AgentColumnDecision = { ok: true; request: AgentColumnRequest } | { ok: false; status: number; error: string };

export interface AgentColumnInput {
  body: unknown;
  /** The absolute, existing directory for the requested cwd, or null when it is neither.
   *  A silent fallback to the default workspace is wrong here: the caller named a project,
   *  and opening a column somewhere else is worse than refusing. */
  resolveDir: (cwd: string) => string | null;
  /** Browsers subscribed to the column channel. The grid is browser state, so with none
   *  listening nothing can open the cell and the caller must be told, not left waiting. */
  listenerCount: number;
  /** Whether a string has the shape of a session id. Only the shape: a session that outlived
   *  a restart lives in tmux and in no registry here, so "known to this process" would refuse
   *  exactly the conversations this is for. */
  isSessionId: (id: string) => boolean;
}

/** Same shape as decideLaunchTerminal's refusal, and for the same reason: "no browser is
 *  open" is not an error the caller can fix by retrying the same request. */
export const NO_GRID_ERROR = "no MulmoTerminal browser is open — the grid opens the column, so a tab must be connected";

// A pasted plan can be long — that is why prompts are typed rather than passed as a CLI
// argument at all — but a megabyte of text is a mistake, not a first turn.
const MAX_PROMPT = 100_000;
const MAX_LABEL = 120;
const MAX_PARENT = 120;
const TMUX_PREFIX = "mt-";

function optionalText(value: unknown, max: number, field: string): { ok: true; text: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, text: null };
  if (typeof value !== "string") return { ok: false, error: `${field} must be a string` };
  const text = value.trim();
  if (text.length > max) return { ok: false, error: `${field} is too long (max ${max} characters)` };
  return { ok: true, text: text || null };
}

const withoutTmuxPrefix = (id: string | null): string | null => (id?.startsWith(TMUX_PREFIX) ? id.slice(TMUX_PREFIX.length) || null : id);

export function decideAgentColumn({ body, resolveDir, listenerCount, isSessionId }: AgentColumnInput): AgentColumnDecision {
  const record = isRecord(body) ? body : {};
  const requested = typeof record.cwd === "string" ? record.cwd.trim() : "";
  if (!requested) return { ok: false, status: 400, error: "cwd is required (an absolute path to an existing directory)" };
  const cwd = resolveDir(requested);
  if (!cwd) return { ok: false, status: 400, error: `not an absolute path to an existing directory: ${requested}` };

  const prompt = optionalText(record.prompt, MAX_PROMPT, "prompt");
  if (!prompt.ok) return { ok: false, status: 400, error: prompt.error };
  const label = optionalText(record.label, MAX_LABEL, "label");
  if (!label.ok) return { ok: false, status: 400, error: label.error };
  const parent = optionalText(record.parent, MAX_PARENT, "parent");
  if (!parent.ok) return { ok: false, status: 400, error: parent.error };
  const session = optionalText(record.session, MAX_PARENT, "session");
  if (!session.ok) return { ok: false, status: 400, error: session.error };
  const sessionId = withoutTmuxPrefix(session.text);
  if (sessionId && !isSessionId(sessionId)) return { ok: false, status: 400, error: `session is not a session id: ${sessionId}` };
  // The first turn is typed at SPAWN, and showing an existing session spawns nothing — the
  // text would sit in the queue and ambush the next column opened in this directory.
  if (sessionId && prompt.text) return { ok: false, status: 400, error: "prompt cannot be combined with session: an existing session is shown, not started" };

  // A page is refused rather than clamped: "page 9" landing on page 8 would put a column
  // somewhere the caller did not name, and the caller is told nothing about where it went.
  const page = record.page ?? null;
  if (page !== null && !isAgentColumnPage(page))
    return { ok: false, status: 400, error: `page must be a whole number from 1 to ${MAX_PAGES} (the number on the tab)` };

  // Checked last so a malformed request is told what is wrong with it rather than about the
  // browser, and asked BEFORE publishing: a fire-and-forget publish cannot report delivery,
  // so "nobody was there" would otherwise be indistinguishable from success.
  if (listenerCount < 1) return { ok: false, status: 409, error: NO_GRID_ERROR };
  return { ok: true, request: { cwd, prompt: prompt.text, label: label.text, parent: withoutTmuxPrefix(parent.text), session: sessionId, page } };
}

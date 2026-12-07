import { describe, it, expect } from "vitest";
import { MAX_PAGES } from "../../../common/gridLimits.js";
import { decideAgentColumn, NO_GRID_ERROR, type AgentColumnInput } from "../../../server/session/agent-column.js";

const PROJECT = "/home/u/project";

const input = (over: Partial<AgentColumnInput> = {}): AgentColumnInput => ({
  body: { cwd: PROJECT },
  resolveDir: (cwd) => (cwd === PROJECT ? cwd : null),
  listenerCount: 1,
  isSessionId: (id) => /^[0-9a-f-]{36}$/.test(id),
  ...over,
});

describe("decideAgentColumn", () => {
  it("accepts a directory the host can resolve", () => {
    expect(decideAgentColumn(input())).toEqual({ ok: true, request: { cwd: PROJECT, prompt: null, label: null, parent: null, session: null, page: null } });
  });

  it("trims the prompt and the label", () => {
    const decision = decideAgentColumn(input({ body: { cwd: PROJECT, prompt: " do the thing ", label: " parser " } }));

    expect(decision).toEqual({ ok: true, request: { cwd: PROJECT, prompt: "do the thing", label: "parser", parent: null, session: null, page: null } });
  });

  it("requires a cwd", () => {
    expect(decideAgentColumn(input({ body: {} }))).toMatchObject({ ok: false, status: 400 });
    expect(decideAgentColumn(input({ body: null }))).toMatchObject({ ok: false, status: 400 });
  });

  it("refuses a path that is not an existing directory instead of falling back", () => {
    const decision = decideAgentColumn(input({ body: { cwd: "/home/u/gone" } }));

    expect(decision).toEqual({ ok: false, status: 400, error: expect.stringContaining("/home/u/gone") });
  });

  it("refuses a non-string prompt and an over-long one", () => {
    expect(decideAgentColumn(input({ body: { cwd: PROJECT, prompt: 42 } }))).toMatchObject({ ok: false, status: 400 });
    expect(decideAgentColumn(input({ body: { cwd: PROJECT, prompt: "x".repeat(100_001) } }))).toMatchObject({ ok: false, status: 400 });
  });

  it("refuses with 409 when no browser is listening", () => {
    expect(decideAgentColumn(input({ listenerCount: 0 }))).toEqual({ ok: false, status: 409, error: NO_GRID_ERROR });
  });

  it("reports the malformed request before the missing browser", () => {
    // Told what is wrong with the request it sent, not about a browser it cannot open.
    expect(decideAgentColumn(input({ body: {}, listenerCount: 0 }))).toMatchObject({ ok: false, status: 400 });
  });
});

describe("decideAgentColumn: parent (the pane that asked)", () => {
  const PROJECT = "/home/u/project";
  const input = (body: Record<string, unknown>) => ({ body: { cwd: PROJECT, ...body }, resolveDir: () => PROJECT, listenerCount: 1, isSessionId: () => true });
  const parentOf = (body: Record<string, unknown>) => {
    const d = decideAgentColumn(input(body));
    return d.ok ? d.request.parent : d;
  };
  it("takes the session id as-is, or strips the tmux `mt-` prefix a pane prints for itself", () => {
    expect(parentOf({ parent: "3fcc05dd-bd51-4514-a147-0b506e761af0" })).toBe("3fcc05dd-bd51-4514-a147-0b506e761af0");
    expect(parentOf({ parent: " mt-3fcc05dd-bd51-4514-a147-0b506e761af0 " })).toBe("3fcc05dd-bd51-4514-a147-0b506e761af0");
    expect(parentOf({ parent: "mt-" })).toBeNull();
    expect(parentOf({})).toBeNull();
    expect(parentOf({ parent: "" })).toBeNull();
  });
  it("refuses a non-string parent", () => {
    expect(parentOf({ parent: 7 })).toMatchObject({ ok: false, status: 400 });
  });
});

// Operator request 2026-11-11: bring a conversation that lives in another window into this grid.
describe("decideAgentColumn: session (an existing conversation to show)", () => {
  const SESSION = "7bf43900-71c0-45cb-86ed-049a2bfa0a7a";
  const input = (body: unknown): AgentColumnInput => ({ body, resolveDir: (cwd) => cwd, listenerCount: 1, isSessionId: (id) => /^[0-9a-f-]{36}$/.test(id) });

  it("carries the session, with or without the tmux prefix", () => {
    expect(decideAgentColumn(input({ cwd: PROJECT, session: SESSION }))).toMatchObject({ ok: true, request: { session: SESSION } });
    expect(decideAgentColumn(input({ cwd: PROJECT, session: `mt-${SESSION}` }))).toMatchObject({ ok: true, request: { session: SESSION } });
  });

  it("refuses something that is not a session id", () => {
    expect(decideAgentColumn(input({ cwd: PROJECT, session: "session_01FoYhxq" }))).toMatchObject({ ok: false, status: 400 });
    expect(decideAgentColumn(input({ cwd: PROJECT, session: 7 }))).toMatchObject({ ok: false, status: 400 });
  });

  it("refuses a first turn, which would wait for a spawn that never comes", () => {
    const decision = decideAgentColumn(input({ cwd: PROJECT, session: SESSION, prompt: "go" }));

    expect(decision).toMatchObject({ ok: false, status: 400, error: expect.stringContaining("prompt") });
  });
});

// Operator request 2026-12-07: a caller that lives outside the grid names the page its column
// goes to. The number is the one on the tab (1 = the first page).
describe("decideAgentColumn: page (which tab the column goes to)", () => {
  const PROJECT = "/home/u/project";
  const input = (body: Record<string, unknown>) => ({ body: { cwd: PROJECT, ...body }, resolveDir: () => PROJECT, listenerCount: 1, isSessionId: () => true });
  const pageOf = (body: Record<string, unknown>) => {
    const d = decideAgentColumn(input(body));
    return d.ok ? d.request.page : d;
  };
  it("takes the tab's number, and means no page when it is absent", () => {
    expect(pageOf({ page: 3 })).toBe(3);
    expect(pageOf({ page: 1 })).toBe(1);
    expect(pageOf({ page: MAX_PAGES })).toBe(MAX_PAGES);
    expect(pageOf({})).toBeNull();
    expect(pageOf({ page: null })).toBeNull();
  });
  it("refuses anything that is not a tab the grid can have", () => {
    for (const page of [0, -1, 2.5, MAX_PAGES + 1, "3", true]) expect(pageOf({ page })).toMatchObject({ ok: false, status: 400 });
  });
});

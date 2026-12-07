// How many pages (tabs) one grid can have. Shared because both sides decide from it: the grid
// refuses to grow past it (src/components/gridTabs.ts), and the host refuses a
// POST /api/workspace/column that names a page beyond it (server/session/agent-column.ts)
// rather than accepting a request the grid would then silently drop.
export const MAX_PAGES = 8;

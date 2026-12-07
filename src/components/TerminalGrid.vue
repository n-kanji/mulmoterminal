<script setup lang="ts">
import { ref, computed, onMounted, onActivated, watch, nextTick, useTemplateRef } from "vue";
import TerminalCell from "./TerminalCell.vue";
import CommandCell from "./CommandCell.vue";
import LauncherCell from "./LauncherCell.vue";
import CockpitRowMenu from "./CockpitRowMenu.vue";
import CockpitHeader from "./CockpitHeader.vue";
import * as conn from "../composables/useTerminalConnections";
import { trackStyle, layoutForCount } from "./gridLayout";
import { cockpitLines } from "../composables/cockpitLines";
import { flipKeyframes, flipPairs, onScreen, FLIP_MS, FLIP_EASING } from "./cellFlip";
import { CELL_DRAG_MIME, type Cell, type CellStatus, type Separator } from "./gridTabs";
import GridSeparator from "./GridSeparator.vue";
import type { RunCommand } from "./runCommand";
import type { PrPhase, WorkPhase } from "./rosterPhase";
import type { CwdPreset } from "./presets";
import type { Launcher, LaunchPick } from "./launchers";
import { cellConnectAccount } from "./cellAccount";
import { shouldFlipZoom } from "./cellChromeRules";
import { weightOf, dragWeights, columnKeyDelta } from "./columnWidth";
import type { CellGroup } from "./cellGroups";

// Renders the grid, auto-sized to the cell count, fully controlled by GridView:
// `cells` is the active page's slice (≤ PAGE_SIZE) when nothing is zoomed, and `expandedUid`
// the zoomed cell; every change is emitted up by uid.
// Expanding a cell switches to a filmstrip — the zoomed cell (teleported to the
// overlay) fills the top, the rest line up in a scrollable strip below. While
// zoomed, GridView passes EVERY cell (all tabs), so the strip shows them all live.
// A cell carrying a `command` renders as a CommandCell (a running script.json
// command) instead of the Claude launcher/terminal.
export interface CockpitRow {
  uid: number;
  cwd: string | null;
  agent: string;
  status: CellStatus;
  summary: string | null; // AI title
  prompt: string | null; // current user prompt
  response: string | null; // tail of the agent's latest reply
  fallback: string | null; // label when there's no prompt/summary yet (launcher/command name)
  phase: PrPhase; // the branch's PR workflow phase (`none` until a PR exists)
  workPhase: WorkPhase | null; // planning vs editing while working; null when unknown / not working
  headerColor: string | null; // the directory's configured header background, tinting the row
  headerTextColor: string | null; // and its text colour, so the row stays legible on that tint
  // Whether the roster's up/down items act. Decided by GridView against the FULL cell list —
  // the same one `move` mutates — because `cells` here has the pinned pages' reserved slots
  // filtered out, and a check against it would enable a button that then does nothing.
  canUp: boolean;
  canDown: boolean;
}
const props = defineProps<{
  cells: Cell[];
  expandedUid: number | null;
  // A text row per cell for the cockpit list shown beside the expanded terminal.
  listRows: CockpitRow[];
  // Launch cells that may dismiss themselves (all open launchers except the sole entry cell).
  cancelUids: readonly number[];
  defaultCwd: string | null;
  presets: CwdPreset[];
  launchers: Launcher[];
  home: string | null;
  // Manual sort mode: each cell shows move buttons to reorder.
  reorderable?: boolean;
  openSessionIds: string[];
  openCwds: string[];
  // While a cell is zoomed: cockpit roster (true) vs thumbnail strip (false). Owned by GridView
  // so the toggle can live in the global toolbar rather than float over the stage.
  listMode: boolean;
  // Fork-local (iTerm2 mode): the cell a toolbar preset chip just opened; that cell
  // auto-launches claude in its cwd on mount (TerminalCell's autoLaunch).
  autoLaunchUid?: number | null;
  // Cells to START without showing (operator request 2026-12-07): columns an agent asked onto a
  // page that is not on screen. Never part of `cells`. They are mounted off screen, launch like
  // an auto-launch cell, and GridView takes them out of this list once they report a session.
  backgroundCells?: Cell[];
  // Page-move (operator request 2026-08-25): per-cell "send to another page" targets, decided by GridView against the FULL cell
  // list (same reason as canUp/canDown above — this component only sees the page's slice).
  // Absent / empty = the cell has nowhere to go and shows no page menu.
  pageTargets?: Record<number, { page: number; label: string }[]>;
  // Separators (2026-08-26): the named line standing before a cell, keyed by that cell's uid.
  // Rendered as a 14px track of its own between the columns.
  separators?: Record<number, Separator>;
  // Parent / child sets (2026-09-08): the family colour and parent name per uid, for the
  // cells that are in one. Decided by GridView against the full list.
  groups?: Record<number, CellGroup>;
  // The account each cell's OWN page starts new panes as (2026-09-14), keyed by uid and decided
  // by GridView against the full laid-out order — a page here is a slice, and under the auto
  // sort or a zoom the slice is not where the cell's page number comes from. Two uses, and the
  // difference is the whole behaviour: a cell that has NOT launched yet connects with it (that
  // is how a page default reaches a new pane at all), while a cell that already has a session
  // sends only its own stamp — so a page default set later never moves a conversation already
  // running on other credentials. It also decides whether a pane's own account is worth showing.
  // A uid with no entry follows the default login.
  pageAccounts?: Record<number, string>;
}>();
const emit = defineEmits<{
  // `park` / `separator-*` (2026-08-26): the block line's own controls (id, not uid) and the
  // cell's park request (its note).
  (e: "session" | "cwd" | "rename" | "park" | "separator-rename", uid: number, value: string): void;
  // `fork` (fork-local, iTerm2 mode, R12): that cell asked to branch its conversation into a
  // new column of its own.
  (e: "close" | "toggle-expand" | "focus-cell" | "fork" | "separator-remove", uid: number): void;
  (e: "run" | "runSpare", uid: number, command: RunCommand): void;
  (e: "launch", uid: number, pick: LaunchPick): void;
  (e: "move" | "separator-move", uid: number, dir: -1 | 1): void;
  // Fork-local (iTerm2 mode): header-drag dropped onto another cell — move src to its slot
  // (target = the cell dropped on). Page-move `move-to-page`: the cell's page menu picked a
  // destination page for the whole column (target = the page number).
  (e: "reorder" | "move-to-page", uid: number, target: number): void;
  (e: "status", uid: number, value: CellStatus): void;
  // Column widths (operator request 2026-09-08): the line between two columns was dragged (or
  // double-clicked back to the equal split); the new weights, keyed by uid.
  (e: "resize", widths: Record<number, number | undefined>): void;
  (e: "agent", uid: number, value: "claude" | "codex"): void;
  // Shared preset list events — uid-less since they mutate the one config list.
  (e: "record-cwd" | "remove-preset", value: string): void;
}>();

// Separators are tracks of their own — `14px` between two `1fr`s — so a line never narrows a
// pane. Without any, the track template is exactly gridLayout's.
const SEPARATOR_TRACK = "18px";
// A column's track is its weight in `fr` (columnWidth): an undragged page is exactly
// gridLayout's equal split, a dragged one keeps the operator's proportions.
const gridStyle = computed(() => {
  const base = trackStyle(layoutForCount(props.cells.length));
  const seps = props.separators;
  const plain = props.cells.every((c) => !seps?.[c.uid] && c.width === undefined);
  if (plain) return base;
  const tracks = props.cells.map((c) => (seps?.[c.uid] ? `${SEPARATOR_TRACK} ${weightOf(c)}fr` : `${weightOf(c)}fr`)).join(" ");
  return { ...base, gridTemplateColumns: tracks };
});

// Column resize (operator request 2026-09-08). The line between two neighbouring columns is a
// handle: an absolutely-positioned grid child pinned to the LEFT column's track (`grid-column`
// places it, `position: absolute` keeps it out of the track template), straddling the 1px gap.
// Both lines of the span are named: for an absolutely-positioned child an `auto` end line is
// the container's far padding edge, which would park every handle at the right of the grid.
// Dragging it moves width from one neighbour to the other and nothing else on the page moves;
// double-click puts the pair back on the equal split. The PTY follows live: the cells' own
// ResizeObservers refit xterm as the tracks change, the same way the App splitter works.
//
// Each column's 1-based grid track, counting the separator tracks standing before it.
const trackOf = computed(() => {
  const out = new Map<number, number>();
  let track = 0;
  for (const c of props.cells) {
    if (props.separators?.[c.uid]) track += 1;
    track += 1;
    out.set(c.uid, track);
  }
  return out;
});
// The handles: one after every column but the page's last.
const handles = computed(() =>
  props.cells.flatMap((c, i) => {
    const right = props.cells[i + 1];
    return right ? [{ left: c, right, track: trackOf.value.get(c.uid) ?? 1 }] : [];
  }),
);

// Apply a pixel delta to the pair — measured, clamped, converted, emitted. The weights are
// read from the LIVE cells by uid, not from the pair captured at mousedown: every move event
// changes them, and a stale weight would shrink the pair's total a little per event, handing
// the rest of the page width the operator never dragged.
function resizePair(leftUid: number, rightUid: number, dx: number) {
  const left = props.cells.find((c) => c.uid === leftUid);
  const right = props.cells.find((c) => c.uid === rightUid);
  const l = cellEl(leftUid);
  const r = cellEl(rightUid);
  if (!left || !right || !l || !r) return;
  const w = dragWeights(l.getBoundingClientRect().width, r.getBoundingClientRect().width, weightOf(left), weightOf(right), dx);
  if (w) emit("resize", { [leftUid]: w.left, [rightUid]: w.right });
}
let stopColumnDrag: (() => void) | null = null;
function startColumnDrag(e: MouseEvent, left: Cell, right: Cell) {
  const { uid: leftUid } = left;
  const { uid: rightUid } = right;
  if (e.button !== 0) return;
  e.preventDefault();
  stopColumnDrag?.();
  let lastX = e.clientX;
  const onMove = (ev: MouseEvent) => {
    const dx = ev.clientX - lastX;
    if (dx === 0) return;
    lastX = ev.clientX;
    resizePair(leftUid, rightUid, dx);
  };
  const onUp = () => stopColumnDrag?.();
  stopColumnDrag = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    stopColumnDrag = null;
  };
  // Keep the resize cursor and suppress text selection for the whole drag.
  document.body.style.cursor = "col-resize";
  document.body.style.userSelect = "none";
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}
function onColumnKey(e: KeyboardEvent, left: Cell, right: Cell) {
  const dx = columnKeyDelta(e.key);
  if (dx === null) return;
  e.preventDefault();
  resizePair(left.uid, right.uid, dx);
}
const resetPair = (left: Cell, right: Cell) => emit("resize", { [left.uid]: undefined, [right.uid]: undefined });
const separatorBefore = (uid: number): Separator | undefined => props.separators?.[uid];
// A line can walk onto the neighbouring column unless that column already has one.
const separatorCan = (uid: number, dir: -1 | 1): boolean => {
  const idx = props.cells.findIndex((c) => c.uid === uid);
  const target = props.cells[idx + dir];
  return !!target && !props.separators?.[target.uid];
};

// Fork-local (iTerm2 mode): drop handling for header-drag column reorder. Delegated on
// the stage so every cell is a drop target. Gated on CELL_DRAG_MIME both times, so a
// FILE drag falls through untouched to the terminal's own file-path-insert handling.
function onCellDragOver(e: DragEvent) {
  if (!e.dataTransfer?.types.includes(CELL_DRAG_MIME)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
}
function onCellDrop(e: DragEvent) {
  const raw = e.dataTransfer?.getData(CELL_DRAG_MIME);
  if (!raw) return;
  e.preventDefault();
  const src = Number(raw);
  const el = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>("[data-uid]") : null;
  const target = el?.dataset.uid ? Number(el.dataset.uid) : NaN;
  if (!Number.isFinite(src) || !Number.isFinite(target) || src === target) return;
  emit("reorder", src, target);
}

// The keyboard-focused cell, so it can lift + zoom slightly in place. `focusin` bubbles from the
// xterm textarea up to the grid, so one delegated listener suffices. It's sticky: focus moving to
// the toolbar doesn't reset it — only another cell taking focus moves the emphasis.
const focusedUid = ref<number | null>(null);
function onFocusIn(e: FocusEvent) {
  const target = e.target;
  if (!(target instanceof HTMLElement)) return;
  const el = target.closest<HTMLElement>("[data-uid]");
  if (!el?.dataset.uid) return;
  focusedUid.value = Number(el.dataset.uid);
  // GridView needs it too: un-zoomed it is the only "which terminal am I on" there is, and the
  // keyboard shortcuts rotate from it.
  emit("focus-cell", focusedUid.value);
}

// Returning to the grid via a top-tab switch reactivates it under <KeepAlive>, which does
// NOT re-run the cells' attach()/focus() — so nothing restores the cursor. Put it back in
// whichever cell last held it (sticky `focusedUid`, tracked in both the grid and the
// zoomed slot). Grid cells' durable connections are keyed `cell-<uid>`.
onActivated(() => {
  const uid = focusedUid.value;
  if (uid !== null) nextTick(() => conn.focus(`cell-${uid}`));
});
// Per-cell class: `flipping` drives the zoom FLIP, `focused` the in-place lift of the active cell —
// suppressed while expanded or mid-flip so it never fights those animations.
function cellClass(uid: number) {
  return {
    flipping: flippingUids.value.has(uid),
    focused: uid === focusedUid.value && props.expandedUid === null && !flippingUids.value.has(uid),
  };
}
// Hand the flip's timing to the stylesheet so the fade under it can't drift out of sync.
const flipVars = { "--flip-ms": `${FLIP_MS}ms`, "--flip-ease": FLIP_EASING };

// The zoomed cell is teleported up here; the target must exist before it moves, so
// hold off until mounted (covers a reload that restores a zoom).
const zoomMain = ref<HTMLElement | null>(null);
const mounted = ref(false);
onMounted(() => (mounted.value = true));
const zoomed = computed(() => props.expandedUid !== null && mounted.value);

// Where the background cells are mounted (see `backgroundCells`). They ride the SAME v-for as
// the page's cells, teleported out of the grid the way the zoomed cell is, for two reasons: a
// cell here is wired exactly like a cell on the page, with no second copy of that binding list
// to drift; and a cell that leaves this list for the page (its session arrived and its page is
// the one on screen) keeps its key, so it is moved, not started a second time.
const backgroundHost = ref<HTMLElement | null>(null);
const background = computed(() => (mounted.value ? (props.backgroundCells ?? []) : []));
const backgroundUids = computed(() => new Set(background.value.map((c) => c.uid)));
const mountedCells = computed(() => (background.value.length ? [...props.cells, ...background.value] : props.cells));
const teleportTarget = (uid: number) => (backgroundUids.value.has(uid) ? backgroundHost.value : zoomMain.value);
const teleported = (uid: number) => backgroundUids.value.has(uid) || (zoomed.value && uid === props.expandedUid);

const stage = ref<HTMLElement | null>(null);
// The cells currently flying between slots. Also gates the stylesheet: the cells not in
// flight fade in under them, and the stage stops taking clicks until the batch lands.
const flippingUids = ref<Set<number>>(new Set());
// One expand/collapse is one batch. A newer batch cancels every animation the last one
// still had running, so a fast double-click never leaves a cell stranded mid-transform.
let running: Animation[] = [];

const cellEl = (uid: number) => stage.value?.querySelector<HTMLElement>(`[data-uid="${uid}"]`) ?? null;

// Measure every currently-rendered cell's slot, dropping any the layout has parked
// off-screen. Taken once before the patch and once after; flipPairs keeps only the cells
// on-screen in BOTH, so a cell hidden in one layout (cockpit list mode parks the grid at
// left:-99999px) fades rather than flying across the viewport. Each survivor flies from
// its own old slot.
function measureCells(uids: number[]): Map<number, DOMRect> {
  const rects = new Map<number, DOMRect>();
  for (const uid of uids) {
    const el = cellEl(uid);
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (onScreen(rect, window.innerWidth, window.innerHeight)) rects.set(uid, rect);
  }
  return rects;
}

function flipCells(before: Map<number, DOMRect>) {
  // Cancel the previous batch FIRST: a transform still on a cell would move its box, so
  // the `after` measurement below has to read resting layout, not a mid-flight rect.
  running.forEach((a) => a.cancel());
  running = [];
  flippingUids.value = new Set();

  const after = measureCells([...before.keys()]);
  const animations = flipPairs(before, after)
    .map(({ uid, first, last }) => {
      const el = cellEl(uid);
      const frames = el && flipKeyframes(first, last);
      return el && frames ? { uid, anim: el.animate(frames, { duration: FLIP_MS, easing: FLIP_EASING }) } : null;
    })
    .filter((x): x is { uid: number; anim: Animation } => x !== null);
  if (!animations.length) return;

  const batch = animations.map((a) => a.anim);
  running = batch;
  flippingUids.value = new Set(animations.map((a) => a.uid));
  const settle = () => {
    if (running !== batch) return; // a newer batch took over — it owns the class now
    running = [];
    flippingUids.value = new Set();
  };
  // The batch shares one duration + easing, so the last to finish settles them all.
  Promise.allSettled(batch.map((a) => a.finished)).then(settle);
}

// Pre-flush, so the cells are still in the slots they are leaving when we measure them.
// EVERY rendered cell is measured, not just the one being zoomed, so the filmstrip cells
// slide into place alongside it instead of snapping.
watch(
  () => props.expandedUid,
  (to, from) => {
    if (!shouldFlipZoom(to, from, window.matchMedia("(prefers-reduced-motion: reduce)").matches)) return;
    const before = measureCells(props.cells.map((c) => c.uid));
    nextTick(() => flipCells(before));
  },
);

// Keep the roster scrolled to whichever terminal is enlarged. Without this, moving the zoom
// from the keyboard highlights a row that is off-screen in a list of every session, so the
// one list meant to say "here is where you are" says nothing.
const rosterRoot = useTemplateRef<HTMLElement>("roster");
watch(
  () => props.expandedUid,
  (uid) => {
    if (uid === null) return;
    nextTick(() => {
      const row = rosterRoot.value?.querySelector(`[data-uid="${uid}"]`);
      // `nearest` so a row already in view is left alone — re-centring on every step would
      // make the list jump under a user who can already see what they picked.
      row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  },
);
</script>

<template>
  <div
    ref="stage"
    class="stage"
    :class="{ zoomed, listmode: listMode, flipping: flippingUids.size > 0 }"
    :style="flipVars"
    @focusin="onFocusIn"
    @dragover="onCellDragOver"
    @drop="onCellDrop"
  >
    <!-- Cockpit roster: a tall text row per cell (status / dir / summary / prompt / latest
         reply). Click a row to swap which terminal is enlarged. -->
    <aside
      v-if="zoomed && listMode"
      ref="roster"
      data-testid="cockpit"
      class="flex min-w-0 shrink-0 grow-0 basis-[360px] flex-col gap-[5px] overflow-y-auto bg-deep p-1.5"
    >
      <div
        v-for="row in listRows"
        :key="row.uid"
        :data-uid="row.uid"
        role="button"
        :tabindex="0"
        data-testid="cockpit-row"
        class="flex shrink-0 cursor-pointer flex-col gap-1 overflow-hidden rounded-lg border border-l-[3px] bg-panel px-2.5 py-2 text-left text-fg hover:brightness-[1.15] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#4a9eff]"
        :class="row.uid === expandedUid ? 'border-[#4a9eff] border-l-[#4a9eff]' : 'border-border border-l-transparent'"
        @click="row.uid !== expandedUid && emit('toggle-expand', row.uid)"
        @keydown.enter.self.prevent="row.uid !== expandedUid && emit('toggle-expand', row.uid)"
        @keydown.space.self.prevent="row.uid !== expandedUid && emit('toggle-expand', row.uid)"
      >
        <!-- The status + directory line is the row's header: a bar tinted with the directory's
             configured header colour, pulled to the row's top and side edges. Shared with the
             strip thumbnails (CockpitHeader) so both read as the same directory. -->
        <CockpitHeader
          class="-mx-2.5 -mt-2"
          :status="row.status"
          :agent="row.agent"
          :cwd="row.cwd"
          :home="home"
          :header-color="row.headerColor"
          :header-text-color="row.headerTextColor"
          :work-phase="row.workPhase"
          :phase="row.phase"
        >
          <CockpitRowMenu v-if="reorderable" :can-up="row.canUp" :can-down="row.canDown" @move="(dir) => emit('move', row.uid, dir)" />
        </CockpitHeader>
        <!-- The clamp is a runtime value, so the utility reads a CSS variable each line sets for
             itself — `line-clamp-N` only exists for the literals Tailwind found in the source.
             `title` carries the rest, so a low clamp hides nothing you can't get at. -->
        <span
          v-if="row.summary"
          data-testid="cockpit-line"
          class="line-clamp-[var(--cockpit-lines)] overflow-hidden text-[12px] leading-[1.35]"
          :style="{ '--cockpit-lines': cockpitLines.summary }"
          :title="row.summary"
          ><b class="mr-1 text-[10px] font-bold text-[#7a8aa0]">summary</b> {{ row.summary }}</span
        >
        <span
          data-testid="cockpit-line"
          class="line-clamp-[var(--cockpit-lines)] overflow-hidden text-[12px] leading-[1.35]"
          :style="{ '--cockpit-lines': cockpitLines.prompt }"
          :title="row.prompt || row.fallback || undefined"
          ><b class="mr-1 text-[10px] font-bold text-[#7a8aa0]">prompt</b> {{ row.prompt || row.fallback || "—" }}</span
        >
        <span
          v-if="row.response"
          data-testid="cockpit-line"
          class="line-clamp-[var(--cockpit-lines)] overflow-hidden text-[12px] leading-[1.35] text-dim"
          :style="{ '--cockpit-lines': cockpitLines.response }"
          :title="row.response"
          ><b class="mr-1 text-[10px] font-bold text-[#7a8aa0]">reply</b> {{ row.response }}</span
        >
      </div>
    </aside>
    <div ref="zoomMain" class="zoom-main" />
    <!-- Cells being started off screen. `inert`: a terminal that grabbed the cursor on attach
         from here would take the keyboard away from the pane the operator is typing in. -->
    <div ref="backgroundHost" class="background-launch" aria-hidden="true" inert />
    <div class="grid" :style="gridStyle">
      <template v-for="cell in mountedCells" :key="cell.uid">
        <!-- The block line standing before this column (2026-08-26). Not teleported: it
             belongs to the grid's track template, never to the zoomed slot. -->
        <GridSeparator
          v-if="!backgroundUids.has(cell.uid) && separatorBefore(cell.uid)"
          :id="separatorBefore(cell.uid)!.id"
          :label="separatorBefore(cell.uid)!.label"
          :can-left="separatorCan(cell.uid, -1)"
          :can-right="separatorCan(cell.uid, 1)"
          @move="(id, dir) => emit('separator-move', id, dir)"
          @rename="(id, label) => emit('separator-rename', id, label)"
          @remove="(id) => emit('separator-remove', id)"
        />
        <Teleport :to="teleportTarget(cell.uid)" :disabled="!teleported(cell.uid)">
          <CommandCell
            v-if="cell.command"
            :data-uid="cell.uid"
            :class="cellClass(cell.uid)"
            :expanded="cell.uid === expandedUid"
            :zoomed="zoomed"
            :command="cell.command"
            :home="home"
            :reorderable="reorderable"
            :page-targets="pageTargets?.[cell.uid]"
            @toggle-expand="emit('toggle-expand', cell.uid)"
            @close="emit('close', cell.uid)"
            @move="(dir) => emit('move', cell.uid, dir)"
            @move-to-page="(page) => emit('move-to-page', cell.uid, page)"
            @status="(s) => emit('status', cell.uid, s)"
          />
          <LauncherCell
            v-else-if="cell.launcher"
            :uid="cell.uid"
            :data-uid="cell.uid"
            :class="cellClass(cell.uid)"
            :expanded="cell.uid === expandedUid"
            :zoomed="zoomed"
            :launcher="cell.launcher"
            :session="cell.session"
            :cwd="cell.cwd"
            :home="home"
            :reorderable="reorderable"
            :page-targets="pageTargets?.[cell.uid]"
            @toggle-expand="emit('toggle-expand', cell.uid)"
            @close="emit('close', cell.uid)"
            @move="(dir) => emit('move', cell.uid, dir)"
            @move-to-page="(page) => emit('move-to-page', cell.uid, page)"
            @status="(s) => emit('status', cell.uid, s)"
            @session="(id) => emit('session', cell.uid, id)"
          />
          <TerminalCell
            v-else
            :uid="cell.uid"
            :data-uid="cell.uid"
            :class="cellClass(cell.uid)"
            :expanded="cell.uid === expandedUid"
            :zoomed="zoomed"
            :initial-session-id="cell.session"
            :initial-cwd="cell.cwd"
            :initial-agent="cell.agent"
            :initial-fork="cell.fork"
            :default-cwd="defaultCwd"
            :presets="presets"
            :launchers="launchers"
            :home="home"
            :open-session-ids="openSessionIds"
            :open-cwds="openCwds"
            :cancellable="cancelUids.includes(cell.uid)"
            :reorderable="reorderable"
            :auto-launch="cell.uid === autoLaunchUid || backgroundUids.has(cell.uid)"
            :name="cell.name ?? null"
            :park-note="cell.parkNote ?? null"
            :account="cellConnectAccount(cell, pageAccounts?.[cell.uid])"
            :page-account="pageAccounts?.[cell.uid] ?? null"
            :group="groups?.[cell.uid] ?? null"
            :page-targets="pageTargets?.[cell.uid]"
            @rename="(value) => emit('rename', cell.uid, value)"
            @move-to-page="(page) => emit('move-to-page', cell.uid, page)"
            @toggle-expand="emit('toggle-expand', cell.uid)"
            @session="(id) => emit('session', cell.uid, id)"
            @agent="(a) => emit('agent', cell.uid, a)"
            @cwd="(c) => emit('cwd', cell.uid, c)"
            @record-cwd="(c) => emit('record-cwd', c)"
            @remove-preset="(path) => emit('remove-preset', path)"
            @run="(cmd) => emit('run', cell.uid, cmd)"
            @run-spare="(cmd) => emit('runSpare', cell.uid, cmd)"
            @launch="(pick) => emit('launch', cell.uid, pick)"
            @close="emit('close', cell.uid)"
            @move="(dir) => emit('move', cell.uid, dir)"
            @status="(s) => emit('status', cell.uid, s)"
            @fork="emit('fork', cell.uid)"
            @park="(note) => emit('park', cell.uid, note)"
          />
        </Teleport>
      </template>
      <!-- The lines between neighbouring columns (operator request 2026-09-08). Out of the
           track flow, so they never cost a pane a pixel. -->
      <div
        v-for="h in handles"
        :key="`handle-${h.left.uid}-${h.right.uid}`"
        class="col-handle"
        :style="{ gridColumn: `${h.track} / ${h.track + 1}` }"
        role="separator"
        tabindex="0"
        aria-orientation="vertical"
        aria-label="Resize columns"
        :data-resize-left="h.left.uid"
        title="ドラッグで列幅を変更（ダブルクリックで均等に戻す）"
        @mousedown="(e) => startColumnDrag(e, h.left, h.right)"
        @dblclick.prevent="resetPair(h.left, h.right)"
        @keydown="(e) => onColumnKey(e, h.left, h.right)"
      />
    </div>
  </div>
</template>

<style scoped>
.stage {
  height: 100%;
  width: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  background: var(--bg-deep);
}

.grid {
  flex: 1;
  min-height: 0;
  display: grid;
  padding: 1px;
  box-sizing: border-box;
  /* The column handles are absolutely positioned against their track (see .col-handle). */
  position: relative;
}

/* A column's right edge, straddling the 1px gap to the next column: 7px of grab area, a
   3px overlap onto each pane. Invisible until hovered or focused, so the grid stays the grid. */
.col-handle {
  position: absolute;
  top: 0;
  bottom: 0;
  right: -4px;
  width: 7px;
  z-index: 5;
  cursor: col-resize;
  background: transparent;
  transition: background 120ms;
}
.col-handle:hover,
.col-handle:focus-visible {
  background: var(--accent);
  outline: none;
}
/* Zoomed (roster or filmstrip): the grid is off-screen or a strip; the lines mean nothing. */
.stage.zoomed .col-handle {
  display: none;
}

/* Fork-local (iTerm2 mode): the focused cell no longer scales (see `.focused`), so the
   grid reserves NO inset for the growth — every recovered pixel goes to the panes.
   R14: 1px, matching the inter-pane gap — the outer frame is not worth more than the
   separators between panes. */
.stage:not(.zoomed) .grid {
  padding: 1px;
}

/* Cells being started off screen (`backgroundCells`). A real box, parked out of view, for the
   same reason as the list-mode grid below: xterm must never fit to zero. */
.background-launch {
  position: absolute;
  left: -99999px;
  top: 0;
  width: 900px;
  height: 600px;
  overflow: hidden;
}

.background-launch > * {
  width: 900px;
  height: 600px;
}

/* Inert until a cell is zoomed. */
.zoom-main {
  display: none;
}

.zoom-main > * {
  flex: 1;
  min-width: 0;
  min-height: 0;
}

.stage.zoomed .zoom-main {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
}

/* List mode: text roster on the left, the expanded terminal on the right. */
.stage.zoomed.listmode {
  flex-direction: row;
}

.stage.zoomed.listmode .zoom-main {
  padding: 2px 2px 2px 0;
}

/* Keep the non-expanded cells mounted (connections + metadata stay live) but OFF the visible
   layout. A real off-screen box means xterm never fits to zero. */
.stage.zoomed.listmode .grid {
  position: absolute;
  left: -99999px;
  top: 0;
  width: 900px;
  height: 600px;
  display: block;
  overflow: hidden;
  padding: 0;
}

.stage.zoomed.listmode .grid > * {
  width: 900px;
  height: 600px;
}

/* Strip mode (toggle): the original filmstrip — expanded terminal on top, thumbnails below. */
.stage.zoomed:not(.listmode) {
  flex-direction: column;
}

.stage.zoomed:not(.listmode) .zoom-main {
  padding: 2px 2px 0;
}

.stage.zoomed:not(.listmode) .grid {
  flex: 0 0 150px;
  display: flex;
  gap: 6px;
  overflow-x: auto;
  overflow-y: hidden;
}

.stage.zoomed:not(.listmode) .grid > * {
  flex: 0 0 260px;
  height: 100%;
  min-width: 0;
}

/* A block line stays a line in the filmstrip too. */
.stage.zoomed:not(.listmode) .grid > .grid-separator {
  flex: 0 0 18px;
}

/* The keyboard-focused cell lifts and grows slightly, in place — tiled grid only, so it never
   applies to a filmstrip thumbnail (.stage.zoomed) or a cell mid-FLIP. The transform doesn't change
   the cell's layout size, so xterm isn't refit and the PTY isn't resized. */
.stage:not(.zoomed) .grid > *:not(.flipping) {
  transition:
    transform 140ms ease,
    box-shadow 140ms ease;
}

/* Fork-local (iTerm2 mode): focus is a RING, not a scale — the operator asked for the
   zoom's reserved margin back, and a ring still answers "which pane receives my keys"
   (mis-typing into the wrong session is the one focus accident that matters).
   R14 second pass: NEUTRAL, not accent-coloured — the operator asked for zero colour
   highlights on the frames; a slightly brighter grey line still marks the focused pane. */
.stage:not(.zoomed) .grid > .focused {
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--text) 35%, transparent);
  z-index: 5;
}

@media (prefers-reduced-motion: reduce) {
  .stage:not(.zoomed) .grid > *:not(.flipping) {
    transition: none;
  }
}

/* A second click landing mid-flight would measure a transformed cell and flip from the
   wrong rect, so the stage stays inert until the cell lands. */
.stage.flipping {
  pointer-events: none;
}

/* Restoring shrinks the cell from the overlay's rect back into its grid slot, so it
   starts out overflowing its siblings — it has to paint above them the whole way. */
.stage.flipping .flipping {
  z-index: 1;
}

/* Cells present in both layouts fly (they carry `.flipping`); the ones left here are the
   other tabs' cells, which appear in (or vanish from) the filmstrip with no counterpart to
   fly from, so they cross-fade instead. */
.stage.flipping .grid > *:not(.flipping) {
  animation: cell-in var(--flip-ms) var(--flip-ease);
}

.stage.flipping.zoomed .grid > *:not(.flipping) {
  animation-name: strip-in;
}

@keyframes cell-in {
  from {
    opacity: 0;
  }
}

@keyframes strip-in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
}
</style>

// @vitest-environment node
// Where an agent's column appears. It used to be whichever socket the room listed first —
// insertion order — so a MulmoTerminal left open in a background window collected the columns
// and the operator saw nothing appear in front of them (operator report 2026-09-14).
import { describe, it, expect } from "vitest";
import { pickOneSubscriber } from "../../../server/infra/pubsub.js";

describe("pickOneSubscriber", () => {
  it("prefers a tab someone is looking at over one that was there first", () => {
    expect(pickOneSubscriber(["background", "front"], new Set(["background"]))).toBe("front");
  });

  it("keeps the first when nothing is hidden — the behaviour before tabs reported themselves", () => {
    expect(pickOneSubscriber(["a", "b"], new Set())).toBe("a");
  });

  // Every window minimized is still better answered than refused: the action was asked for,
  // and the tab will show it when it comes back.
  it("falls back to the first when every tab is hidden", () => {
    expect(pickOneSubscriber(["a", "b"], new Set(["a", "b"]))).toBe("a");
  });

  it("is null when nobody is subscribed at all", () => {
    expect(pickOneSubscriber([], new Set())).toBeNull();
  });

  // Operator report 2026-11-11: a Reader tab in a second window is "visible" too, and it was
  // listed first — so it took the column, turned itself into a second grid, and the pane that
  // asked got nothing beside it.
  describe("with tabs reporting their grid", () => {
    const grids = new Map([
      ["gridA", new Set(["s1", "s2"])],
      ["gridB", new Set(["s3"])],
    ]);

    it("goes to the grid that holds the asking pane, even when that tab is hidden", () => {
      expect(pickOneSubscriber(["reader", "gridA", "gridB"], new Set(["gridB"]), grids, "s3")).toBe("gridB");
    });

    it("prefers a tab showing the grid over a visible tab showing something else", () => {
      expect(pickOneSubscriber(["reader", "gridA"], new Set(), grids)).toBe("gridA");
      expect(pickOneSubscriber(["reader", "gridA"], new Set(["gridA"]), grids)).toBe("gridA");
    });

    it("picks the visible grid when the asker is unknown or held by none", () => {
      expect(pickOneSubscriber(["gridA", "gridB"], new Set(["gridA"]), grids)).toBe("gridB");
      expect(pickOneSubscriber(["gridA", "gridB"], new Set(["gridA"]), grids, "gone")).toBe("gridB");
    });

    it("ignores a grid report from a socket that is not in the room", () => {
      expect(pickOneSubscriber(["reader"], new Set(), grids, "s1")).toBe("reader");
    });
  });
});

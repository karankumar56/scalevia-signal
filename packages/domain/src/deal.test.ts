import { describe, expect, it } from "vitest";
import {
  allowedDealStageKinds,
  canMoveDeal,
  dealIsClosed,
  DEFAULT_PIPELINE_STAGES,
  isClosedDealStage,
} from "./deal";

/**
 * The default board, and the one flow rule a stored deal is subject to.
 *
 * These tests exist because the list is a copy of specification §11 and the rule is the reason a reported
 * number stays reported. The database checks what a single row owes; what a deal may do next is here, and it
 * is the part a future caller would otherwise invent.
 */

/** §11, in the order the specification writes it. */
const SPECIFICATION_STAGES = [
  "Discovered",
  "Researching",
  "Qualified",
  "Priority",
  "Ready for contact",
  "Outreach drafted",
  "Contacted",
  "Replied",
  "Interested",
  "Meeting booked",
  "Proposal sent",
  "Negotiation",
  "Won",
  "Lost",
  "Nurture",
  "Disqualified",
];

describe("the default pipeline", () => {
  it("carries every stage §11 lists, and nothing else", () => {
    const names = DEFAULT_PIPELINE_STAGES.map((stage) => stage.name);
    expect(names).toHaveLength(SPECIFICATION_STAGES.length);
    expect([...names].sort()).toEqual([...SPECIFICATION_STAGES].sort());
  });

  it("reads as a board rather than as a list, with the outcomes at the end", () => {
    // The specification bullets the stages without numbering them. The order here is the one a person sees
    // when they open the board, so the two ways a deal finishes sit at the right-hand end.
    expect(DEFAULT_PIPELINE_STAGES.slice(-2).map((stage) => [stage.name, stage.kind])).toEqual([
      ["Won", "won"],
      ["Lost", "lost"],
    ]);
    const qualified = DEFAULT_PIPELINE_STAGES.findIndex((stage) => stage.name === "Qualified");
    const contacted = DEFAULT_PIPELINE_STAGES.findIndex((stage) => stage.name === "Contacted");
    expect(qualified).toBeLessThan(contacted);
  });

  it("parks a nurture deal and finishes a disqualified one", () => {
    const kinds = new Map(DEFAULT_PIPELINE_STAGES.map((stage) => [stage.name, stage.kind]));
    // Nurture stays inside the pipeline total: it is postponed, not over. Disqualified leaves it, because a
    // dead opportunity counted as live forever is the inflated metric §11 exists to avoid.
    expect(kinds.get("Nurture")).toBe("open");
    expect(kinds.get("Disqualified")).toBe("lost");
  });

  it("has one way to win and two ways to finish without winning", () => {
    expect(DEFAULT_PIPELINE_STAGES.filter((stage) => stage.kind === "won")).toHaveLength(1);
    expect(DEFAULT_PIPELINE_STAGES.filter((stage) => stage.kind === "lost").map((s) => s.name)).toEqual([
      "Disqualified",
      "Lost",
    ]);
  });
});

describe("what a stage does to the numbers", () => {
  it("takes only the outcome stages off the open board", () => {
    expect(isClosedDealStage("open")).toBe(false);
    expect(isClosedDealStage("won")).toBe(true);
    expect(isClosedDealStage("lost")).toBe(true);
  });

  it("reads a closed deal from its stamps, not from where it is standing", () => {
    expect(dealIsClosed({ wonAt: null, lostAt: null })).toBe(false);
    expect(dealIsClosed({ wonAt: new Date("2026-12-20T10:00:00.000Z"), lostAt: null })).toBe(true);
    expect(dealIsClosed({ wonAt: null, lostAt: new Date("2026-12-20T10:00:00.000Z") })).toBe(true);
  });
});

describe("moving a deal", () => {
  it("lets an open deal stay open, win or lose", () => {
    expect(allowedDealStageKinds("open")).toEqual(["open", "won", "lost"]);
    expect(canMoveDeal("open", "open")).toBe(true);
    expect(canMoveDeal("open", "won")).toBe(true);
    expect(canMoveDeal("open", "lost")).toBe(true);
  });

  it("refuses to move a deal that has already been counted", () => {
    // A won deal moved back to an open column changes a figure somebody reported, with no record that it
    // was ever wrong. Until `activity` and `field_history` exist, the honest rule is the one that refuses.
    expect(allowedDealStageKinds("won")).toHaveLength(0);
    expect(canMoveDeal("won", "open")).toBe(false);
    expect(canMoveDeal("lost", "won")).toBe(false);
    expect(canMoveDeal("lost", "lost")).toBe(false);
  });

  it("does not let one outcome be exchanged for another", () => {
    expect(canMoveDeal("won", "lost")).toBe(false);
    expect(canMoveDeal("lost", "won")).toBe(false);
  });
});

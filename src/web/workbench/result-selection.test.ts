import { describe, expect, it } from "vitest";
import {
  clearResultSelection,
  selectVisibleResults,
  toggleResultSelection,
} from "./result-selection";

describe("result selection", () => {
  it("toggles one result without mutating the previous set", () => {
    const initial = new Set<string>();
    const selected = toggleResultSelection(initial, "one");
    expect([...initial]).toEqual([]);
    expect([...selected]).toEqual(["one"]);
    expect([...toggleResultSelection(selected, "one")]).toEqual([]);
  });

  it("adds visible results while retaining hidden selections", () => {
    expect([...selectVisibleResults(new Set(["hidden"]), ["one", "two"])]).toEqual(["hidden", "one", "two"]);
  });

  it("clears every selected result", () => {
    expect(clearResultSelection().size).toBe(0);
  });
});

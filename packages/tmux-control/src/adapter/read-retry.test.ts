/**
 * A read that catches tmux mid-change is read again, a bounded number of times.
 * The row below is the one a live run captured: a pane listed before tmux had
 * given it a pid.
 */
import { describe, expect, it } from "vitest";
import { parseTmuxRow, retryWhileChanging, TmuxRowError, TmuxUnavailableError } from "./read.js";

const HALF_STARTED_PANE = "@2|%2|0|Georges-MacBook-Pro.local|sleep|/tmp/x|";

describe("retryWhileChanging", () => {
  it("a half-started pane row is a TmuxRowError that names the row", () => {
    expect(() => parseTmuxRow(HALF_STARTED_PANE, 9)).toThrow(TmuxRowError);
    expect(() => parseTmuxRow(HALF_STARTED_PANE, 9)).toThrow(/received 7: "@2\|%2\|0\|/);
  });

  it("reads again after a malformed row, and returns the good read", async () => {
    let calls = 0;
    const result = await retryWhileChanging(async () => {
      calls += 1;
      if (calls < 3) parseTmuxRow(HALF_STARTED_PANE, 9);
      return "snapshot";
    }, [0, 0, 0]);
    expect(result).toBe("snapshot");
    expect(calls).toBe(3);
  });

  it("reads again after a structure change between the two passes", async () => {
    let calls = 0;
    const result = await retryWhileChanging(async () => {
      calls += 1;
      if (calls === 1) throw new TmuxUnavailableError("changed", "snapshot-changed");
      return calls;
    }, [0]);
    expect(result).toBe(2);
  });

  it("gives up after the last pause, as snapshot-changed with the row", async () => {
    let calls = 0;
    const failing = retryWhileChanging(async () => {
      calls += 1;
      return parseTmuxRow(HALF_STARTED_PANE, 9);
    }, [0, 0]);
    await expect(failing).rejects.toMatchObject({ reason: "snapshot-changed" });
    await expect(failing).rejects.toThrow(/kept changing.*received 7/);
    expect(calls).toBe(3);
  });

  it("does not retry other failures", async () => {
    let calls = 0;
    await expect(
      retryWhileChanging(async () => {
        calls += 1;
        throw new TmuxUnavailableError("no server", "server-missing");
      }, [0, 0, 0]),
    ).rejects.toMatchObject({ reason: "server-missing" });
    expect(calls).toBe(1);
  });
});

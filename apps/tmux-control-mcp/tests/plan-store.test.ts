import { userInfo } from "node:os";
import { describe, expect, it } from "vitest";
import { defaultPlanDir } from "../src/plan-store.js";

describe("plan store directory", () => {
  it("is namespaced per user, so a shared tmpdir cannot lock other accounts out", () => {
    const u = userInfo();
    const id = u.uid >= 0 ? String(u.uid) : u.username;
    expect(defaultPlanDir()).toMatch(new RegExp(`tmux-control-plans-${id}$`));
  });
});

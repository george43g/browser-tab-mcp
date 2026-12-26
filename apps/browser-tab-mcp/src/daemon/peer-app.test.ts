import { describe, expect, it } from "vitest";
import { browserFor, ownerPid } from "./peer-app.js";

const CHATGPT =
  "/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Versions/159.0.8154.113/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)";
const CHROME =
  "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/159.0.8154.113/Helpers/Google Chrome Helper (Aperitif).app/Contents/MacOS/Google Chrome Helper (Aperitif)";

describe("ownerPid", () => {
  // Real lsof output, 2026-12-26: the browser's end and the daemon's.
  const both = [
    "p2665",
    "f17",
    "n127.0.0.1:8790->127.0.0.1:52461",
    "p1010",
    "f34",
    "n127.0.0.1:52461->127.0.0.1:8790",
  ].join("\n");

  it("picks the process whose own end is the port, whatever the order", () => {
    expect(ownerPid(both, 52461)).toBe(1010);
  });

  it("is undefined when only the daemon's end is listed", () => {
    expect(ownerPid("p2665\nf17\nn127.0.0.1:8790->127.0.0.1:52461\n", 52461)).toBeUndefined();
  });
});

describe("browserFor", () => {
  it("names ChatGPT's browser although it claims to be Chrome", () => {
    expect(browserFor("chrome", CHATGPT)).toBe("chatgpt");
  });

  it("leaves Chrome, an unknown owner and an explicit choice alone", () => {
    expect(browserFor("chrome", CHROME)).toBe("chrome");
    expect(browserFor("chrome", undefined)).toBe("chrome");
    expect(browserFor("brave", CHATGPT)).toBe("brave");
  });
});

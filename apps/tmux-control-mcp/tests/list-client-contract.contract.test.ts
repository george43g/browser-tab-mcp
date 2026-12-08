/**
 * PUBLIC CONTRACT: the client fields of `list --processes`.
 *
 * wm-stack's console focus (the ("console","focus") verb, through dotfiles'
 * claude-notify-focus.sh) picks the terminal OS window from these fields
 * (agreed 2026-12-06). A rename here silently drops that caller back to
 * title matching, which is the bug it was adopted to fix. So the names and
 * types below change only with a major version and a notice to wm-stack.
 *
 * It reads the EMITTED schema (what a client sees in tools/list), not the
 * Zod source, so it also holds across a Zod upgrade.
 */
import { describe, expect, it } from "vitest";
import { ListOutputSchema } from "../src/tools/list.js";
import { makeAppRegistry } from "../src/tools/registry.js";

type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  required?: string[];
};

/** The object branch of a nullable field (`anyOf: [object, null]` or a type array). */
function objectOf(schema: JsonSchema | undefined): JsonSchema {
  if (!schema) throw new Error("schema missing");
  if (schema.properties) return schema;
  const branch = schema.anyOf?.find((s) => s.properties);
  if (!branch) throw new Error(`no object branch in ${JSON.stringify(schema).slice(0, 120)}`);
  return branch;
}

function typesOf(schema: JsonSchema | undefined): string[] {
  if (!schema) return [];
  if (schema.anyOf) return schema.anyOf.flatMap(typesOf);
  return schema.type === undefined ? [] : [schema.type].flat();
}

describe("list --processes client contract (consumed by wm-stack's console focus)", () => {
  const list = makeAppRegistry()
    .toMcpTools(false)
    .find((t) => t.name === "list");
  const out = list?.outputSchema as JsonSchema;
  const client = out.properties?.clients?.items as JsonSchema;
  const session = out.properties?.sessions?.items as JsonSchema;

  it("names every field the focus script joins on", () => {
    expect(Object.keys(client.properties ?? {})).toEqual(
      expect.arrayContaining(["tty", "pid", "sessionId", "terminal", "osWindow", "ambiguous"]),
    );
    // A client carries the session's id, not its name: the join is sessions[].id -> name.
    expect(Object.keys(session.properties ?? {})).toEqual(expect.arrayContaining(["id", "name"]));
    expect(typesOf(client.properties?.sessionId)).toContain("string");
    expect(typesOf(client.properties?.tty)).toContain("string");
  });

  it("osWindow.cgWindowId is an integer (yabai's window id), and osWindow may be null", () => {
    const osWindow = client.properties?.osWindow;
    expect(typesOf(osWindow)).toContain("null");
    const cg = objectOf(osWindow).properties?.cgWindowId;
    expect(typesOf(cg)).toContain("integer");
    expect(objectOf(osWindow).required).toContain("cgWindowId");
  });

  it("a null osWindow travels with an `ambiguous` reason string", () => {
    expect(typesOf(client.properties?.ambiguous)).toContain("string");
  });

  it("the row sent to wm-stack on 2026-12-06 still parses", () => {
    // Verbatim from a live `tmux-control --json list --processes`, with a
    // minimal envelope around it. Control: the same row without its
    // sessionId must NOT parse, so a passing parse means the shape is checked.
    const row = {
      kind: "client",
      key: "client:84156",
      tty: "/dev/ttys000",
      name: "/dev/ttys000",
      pid: 84156,
      sessionId: "$0",
      width: 285,
      height: 86,
      terminal: { app: "kitty", pid: 653 },
      osWindow: { cgWindowId: 296, title: "Georges-MacBook-Pro ❐ gmac-fleet ● 1 executive" },
    };
    const clients = ListOutputSchema.shape.clients;
    expect(clients.safeParse([row]).success).toBe(true);
    const { sessionId: _dropped, ...withoutSession } = row;
    expect(clients.safeParse([withoutSession]).success).toBe(false);
  });
});

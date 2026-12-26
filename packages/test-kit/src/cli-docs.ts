/** The slice of commander's Command this reads, so test-kit needs no dependency on it. */
export interface CommandLike {
  name(): string;
  aliases(): readonly string[];
  commands: readonly CommandLike[];
  options: readonly { long?: string | null | undefined; short?: string | null | undefined }[];
  parent: CommandLike | null;
}

/** Shell words of one line, up to the first pipe, `;`, `&&` or comment. Good enough for docs. */
function words(line: string): string[] {
  const out: string[] = [];
  for (const [word] of line.matchAll(/'[^']*'|"[^"]*"|<[^>]*>|\S+/g)) {
    if (/^(\||;|&&|#)/.test(word)) break;
    out.push(word.replace(/^['"]|['"]$/g, ""));
  }
  return out;
}

/**
 * Check every `<bin> …` command in a Markdown file's bash blocks against the
 * real command tree. Returns one message per problem: an unknown subcommand, or
 * a flag neither the command nor its parents take.
 */
export function checkDocumentedCommands(
  markdown: string,
  program: CommandLike,
): { checked: number; problems: string[] } {
  const problems: string[] = [];
  let checked = 0;
  const blocks = [...markdown.matchAll(/```(?:bash|sh)\n([\s\S]*?)```/g)].map((m) => m[1] ?? "");
  for (const line of blocks.flatMap((block) => block.split(/\n|(?<=\s);\s/))) {
    const [bin, ...rest] = words(line.trim());
    if (bin !== program.name()) continue;
    checked += 1;
    let command = program;
    const flags: string[] = [];
    for (const word of rest) {
      if (word.startsWith("-") && !/^-\d/.test(word)) {
        flags.push(word.split("=")[0] ?? word);
        continue;
      }
      if (flags.length > 0 || command.commands.length === 0) continue;
      const next = command.commands.find((c) => c.name() === word || c.aliases().includes(word));
      if (next) command = next;
      else if (command === program) problems.push(`no command "${word}": ${line.trim()}`);
    }
    const known = new Set(["--help", "-h"]);
    for (let at: CommandLike | null = command; at; at = at.parent)
      for (const option of at.options) {
        if (option.long) known.add(option.long);
        if (option.short) known.add(option.short);
      }
    for (const flag of flags)
      if (!known.has(flag)) problems.push(`no flag ${flag} on "${command.name()}": ${line.trim()}`);
  }
  return { checked, problems };
}

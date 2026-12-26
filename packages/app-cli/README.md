# app-cli

What every app CLI in this repo shares. It knows nothing about browsers or tmux.

- `addOutputFlags(program)` adds `--json`, `--human`, `-q`, `-v` and `--no-color`.
- `makePrinter(render)` prints a tool result: JSON when stdout is piped or
  `--json` is given, the app's own text otherwise or with `--human`. Failures
  print one shape and exit 1 in every mode. A tool with no renderer prints whole
  JSON, never the 4 KB-capped text block that MCP hosts get.
- Everything `--human` prints to a pipe, failures and JSON fallbacks too, comes inside `<untrusted>` markers, because titles
  and names in it are chosen by web pages and programs. A terminal gets it clean.
  Use `printer.text(...)` or `printer.value(...)` for what is not a tool result; never write a
  rendered result to stdout directly.
- `layoutRow`, `truncate`, `layoutWidth`, `clockOf`, `shortDuration`: rows that
  keep to a width by dropping optional columns, and never drop an id.

A third app should need only its commands and a `render(tool, value, width)`.

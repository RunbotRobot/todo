// The rules that keep this bridge from ever completing, deleting or
// rewording the owner's tasks. The Worker enforces them on the server, so
// they hold no matter what a caller sends.

// "??" (a question for Claude) and "..." (a task not yet placed) are markers
// the owner types; Claude removes them once handled. Nothing else about the
// owner's words may change.
const MARKER = /^(\s*)(\?\?|\.\.\.)\s*/;

export function stripMarker(line) {
  return line.replace(MARKER, "$1");
}

export function firstLine(text) {
  return String(text ?? "").split("\n")[0];
}

// Claude's own tasks ("higglehaven: ...") may be rewritten freely, because
// the protocol says new information edits the task it belongs to.
export function isClaudeTask(text) {
  return /^higglehaven:/i.test(stripMarker(firstLine(text)).trim());
}

// An edit to one of the owner's tasks is allowed only if every original line
// is still there, in order, with at most a "??" or "..." marker removed.
// New lines may be added anywhere (that is how Claude answers).
export function editAllowed(oldText, newText) {
  oldText = String(oldText ?? "");
  newText = String(newText ?? "");
  if (newText.trim() === "") return false;
  if (isClaudeTask(oldText)) return true;
  const oldLines = oldText.split("\n").map(stripMarker);
  const newLines = newText.split("\n").map(stripMarker);
  let j = 0;
  for (const line of oldLines) {
    while (j < newLines.length && newLines[j] !== line) j++;
    if (j === newLines.length) return false;
    j++;
  }
  return true;
}

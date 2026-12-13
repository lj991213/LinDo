import { destinations, officialBase } from "./featureCatalog";
export { destinations };
export type Destination = typeof destinations[number];
export type GuestChoice = "welcome" | "browse" | "expired";
const key = "lindo.start.unauthed.v1";
export function readGuestChoice(): GuestChoice {
  try {
    const saved = localStorage.getItem(key);
    if (saved === "browse" || saved === "expired") return saved;
  } catch { /* Missing storage is not consent to browsing. */ }
  return "welcome";
}
export function writeGuestChoice(value: GuestChoice): boolean {
  try {
    if (value === "welcome") localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch { return false; }
}
export function guestBoot(choice: GuestChoice, authorized: boolean, recovering: boolean) {
  return !authorized && !recovering && choice !== "welcome";
}
// Compare the input before URL parsing. Browsers canonicalize dot segments, ports and separators.
export function resolveFeature(raw: string) {
  return destinations.find(d => [d.url, officialBase + d.id + "/"].some(s => raw === s || raw === s.slice(0, -1)));
}
export function featureMarkdown(item: Destination, label = "") {
  const clean = label.replace(/[\[\]\\\r\n<>]/g," ").trim();
  return "[" + (clean || "LinDo · " + item.path) + "](" + item.url + ")";
}
export function pastedFeature(raw: string, before: string, after: string, selected = "") {
  const target = resolveFeature(raw);
  if (!target || /[\x60(\[]$/.test(before) || /^[)\]\x60]/.test(after) ||
      (before.match(/\x60/g)?.length ?? 0) % 2 || /^(?: {4}|\t)/.test(before.split("\n").at(-1) ?? "")) return;
  return featureMarkdown(target, selected);
}

// Only presentation targets. A guest action must never enqueue an HTTP operation.
export type GuestTarget =
  | { kind: "reply"; topic: number; floor?: number; post?: number; quote?: string }
  | { kind: "reader"; topic: number; floor?: number }
  | { kind: "category"; id: number }
  | { kind: "pm"; recipient: string }
  | { kind: "new" };

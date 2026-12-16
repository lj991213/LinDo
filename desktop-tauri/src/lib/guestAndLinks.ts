import { destinations } from "./featureCatalog";
import { redactLegacyHost, resolveFeature } from "./featureRoutes";
export { destinations, resolveFeature };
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
export function featureMarkdown(item: Destination, label = "") {
  const clean = redactLegacyHost(label) === label ? label.replace(/[\[\]\\\r\n<>]/g," ").trim() : "";
  return "[" + (clean || "LinDo · " + item.path) + "](" + item.anchor + ")";
}
export function pastedFeature(raw: string, before: string, after: string, selected = "") {
  if (raw.length > 512) return;
  const old = /^\[([^\]\r\n]+)\]\((https:\/\/[^\s()]+)\)$/.exec(raw);
  const target = resolveFeature(old?.[2] ?? raw);
  if (!target || /[\x60(\[]$/.test(before) || /^[)\]\x60]/.test(after) ||
      (before.match(/\x60/g)?.length ?? 0) % 2 || /^(?: {4}|\t)/.test(before.split("\n").at(-1) ?? "")) return;
  return featureMarkdown(target, old?.[1] ?? selected);
}

// Only presentation targets. A guest action must never enqueue an HTTP operation.
export type GuestTarget =
  | { kind: "reply"; topic: number; floor?: number; post?: number; quote?: string }
  | { kind: "reader"; topic: number; floor?: number }
  | { kind: "category"; id: number }
  | { kind: "pm"; recipient: string }
  | { kind: "chat"; recipient: string }
  | { kind: "new" };

import { destinations } from "./featureCatalog";

// Read-only compatibility. No retired host in the binary. This fingerprint never authorizes I/O.
function legacyHost(host: string) {
  if (host.length !== 24) return false;
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < host.length; i++)
    h = BigInt.asUintN(64, (h ^ BigInt(host.charCodeAt(i))) * 1099511628211n);
  return h === 0x1ce1003d48c6cef1n;
}
export function redactLegacyHost(text: string) {
  return /\.org/i.test(text) ? text.replace(/\b[a-zA-Z0-9.-]{24}\b/g, name =>
    legacyHost(name.toLowerCase()) ? "<REDACTED_HOST>" : name) : text;
}

const oldGuide = "https://lucaslus.github.io/LinDo/go/";
const topicFragment = /^(?:https:\/\/linux\.do)?\/t\/(?:[^/?#\s]+\/)?[0-9]+(?:\/[0-9]+)?\/?(#lindo-go-[a-z]+)$/;
const legacyUrl = /^https:\/\/([a-z0-9.-]{24}):18443\/dl\/assets\/lindo-go\/([a-z]+)\/?$/;

// Compare input before any URL normalization. Only six presentation targets, never actions.
export function resolveFeature(raw: string) {
  if (raw.length < 12 || raw.length > 180) return;
  let key: string;
  if (raw.startsWith("lindo://go/") || raw.startsWith("#lindo-go-")) key = raw;
  else if (raw.startsWith(oldGuide)) key = "lindo://go/" + raw.slice(oldGuide.length).replace(/\/$/, "");
  else if (raw.includes("#lindo-go-")) key = topicFragment.exec(raw)?.[1] ?? "";
  else if (raw.includes("/dl/assets/lindo-go/")) {
    const match = legacyUrl.exec(raw);
    if (!match || !legacyHost(match[1])) return;
    key = "lindo://go/" + match[2];
  } else return;
  return destinations.find(item => key === item.url || key === item.anchor);
}

export const bareFeaturePattern = /(?<![A-Za-z0-9:/._?&=%-])lindo:\/\/go\/[a-z]+(?=$|[\s。，！？、；：）】」,;!)\]]|\.(?=\s|$))/g;

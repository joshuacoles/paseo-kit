import { readFileSync } from "node:fs";

/**
 * Virtual interfaces mirror traffic already counted on the physical one: bridges and container
 * links, and VPN tunnels, whose packets leave through the physical interface once encapsulated.
 */
const IGNORED_INTERFACE = /^(lo|veth|docker|br-|virbr|tailscale|wg|tun|tap|zt)/;

export interface NetworkTotals {
  rx: number;
  tx: number;
}

/** Bytes received and sent since boot, summed over the counted interfaces of /proc/net/dev text. */
export function parseNetDev(raw: string): NetworkTotals {
  let rx = 0;
  let tx = 0;
  // The first two lines are column headers.
  for (const line of raw.split("\n").slice(2)) {
    const [name, counters] = line.split(":");
    if (!name || !counters || IGNORED_INTERFACE.test(name.trim())) continue;
    const fields = counters.trim().split(/\s+/).map(Number);
    rx += fields[0] ?? 0;
    tx += fields[8] ?? 0;
  }
  return { rx, tx };
}

/** Linux: totals from /proc/net/dev; null where the file is missing. */
export function readNetworkTotals(): NetworkTotals | null {
  let raw: string;
  try {
    raw = readFileSync("/proc/net/dev", "utf8");
  } catch {
    return null;
  }
  return parseNetDev(raw);
}

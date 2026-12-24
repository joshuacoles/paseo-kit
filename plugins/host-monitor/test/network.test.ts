import assert from "node:assert/strict";
import { test } from "node:test";
import { parseNetDev } from "../server/network.ts";

const HEADER = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
`;

const line = (name: string, rx: number, tx: number) => `${name}: ${rx} 1 0 0 0 0 0 0 ${tx} 1 0 0 0 0 0 0\n`;

test("sums physical interfaces", () => {
  const raw = HEADER + line("  eth0", 1000, 200) + line("enp3s0", 30, 4) + line("wlan0", 500, 60);
  assert.deepEqual(parseNetDev(raw), { rx: 1530, tx: 264 });
});

test("leaves out loopback, container links and bridges", () => {
  const virtual = ["lo", "veth5fd3dc2", "docker0", "br-e02fe77c82e8", "virbr0"];
  const raw = HEADER + line("ens18", 1000, 200) + virtual.map((name) => line(name, 7, 7)).join("");
  assert.deepEqual(parseNetDev(raw), { rx: 1000, tx: 200 });
});

test("does not count VPN tunnel traffic a second time", () => {
  const tunnels = ["tailscale0", "wg0", "tun0", "tap0", "ztabcdefgh"];
  const raw = HEADER + line("ens18", 1000, 200) + tunnels.map((name) => line(name, 7, 7)).join("");
  assert.deepEqual(parseNetDev(raw), { rx: 1000, tx: 200 });
});

import { readdirSync, readFileSync } from "node:fs";

/**
 * Block devices that are not disks, or only mirror I/O already counted on one: loop, RAM and
 * network block devices, optical and floppy drives, raw flash, and the boot and RPMB areas of an
 * eMMC, which the kernel lists beside the eMMC itself.
 */
const IGNORED_BLOCK_DEVICE = /^(loop|ram|zram|nbd|sr|fd|mtdblock)\d|^mmcblk\d+(boot\d+|rpmb)$/;
// /proc/diskstats counts sectors of 512 bytes whatever the device's real sector size.
const DISKSTATS_SECTOR_BYTES = 512;

export interface DiskCounters {
  reads: number;
  writes: number;
  readBytes: number;
  writeBytes: number;
  /** Milliseconds the device had at least one request in flight. */
  busyMs: number;
}

export interface DiskActivity {
  readBytesPerSec: number;
  writeBytesPerSec: number;
  readOpsPerSec: number;
  writeOpsPerSec: number;
  busyPercent: number;
  busiestDisk: string | null;
}

export const IDLE_DISKS: DiskActivity = {
  readBytesPerSec: 0,
  writeBytesPerSec: 0,
  readOpsPerSec: 0,
  writeOpsPerSec: 0,
  busyPercent: 0,
  busiestDisk: null,
};

/**
 * Whether a /sys/block entry is a whole disk to count. Partitions are not listed there;
 * device-mapper and md devices are, but they have the disks below them as slaves, so their I/O
 * is already counted.
 */
export function isPhysicalDisk(name: string, slaveCount: number): boolean {
  return !IGNORED_BLOCK_DEVICE.test(name) && slaveCount === 0;
}

/** Linux: the whole disks under /sys/block. The list changes only when a disk comes or goes. */
export function readPhysicalDisks(): Set<string> {
  const names = new Set<string>();
  let entries: string[];
  try {
    entries = readdirSync("/sys/block");
  } catch {
    return names;
  }
  for (const name of entries) {
    let slaves = 0;
    try {
      slaves = readdirSync(`/sys/block/${name}/slaves`).length;
    } catch {
      // No slaves directory: a plain disk.
    }
    if (isPhysicalDisk(name, slaves)) names.add(name);
  }
  return names;
}

/** Per-disk counters from the text of /proc/diskstats, for the given disks only. */
export function parseDiskstats(raw: string, disks: ReadonlySet<string>): Map<string, DiskCounters> {
  const counters = new Map<string, DiskCounters>();
  for (const line of raw.split("\n")) {
    // major minor name reads merged sectors ms writes merged sectors ms in-flight io_ms ...
    const [, , name, ...rest] = line.trim().split(/\s+/);
    if (!name || !disks.has(name) || rest.length < 10) continue;
    const fields = rest.map(Number);
    counters.set(name, {
      reads: fields[0] ?? 0,
      readBytes: (fields[2] ?? 0) * DISKSTATS_SECTOR_BYTES,
      writes: fields[4] ?? 0,
      writeBytes: (fields[6] ?? 0) * DISKSTATS_SECTOR_BYTES,
      busyMs: fields[9] ?? 0,
    });
  }
  return counters;
}

/** Linux: per-disk counters from /proc/diskstats; null where the file is missing. */
export function readDiskCounters(disks: ReadonlySet<string>): Map<string, DiskCounters> | null {
  let raw: string;
  try {
    raw = readFileSync("/proc/diskstats", "utf8");
  } catch {
    return null;
  }
  return parseDiskstats(raw, disks);
}

/**
 * Throughput and operations summed over all disks; busy time, like iostat's %util, from the
 * busiest one, since one saturated disk stalls whatever waits on it however idle the others are.
 */
export function diskActivity(
  previous: Map<string, DiskCounters> | null,
  next: Map<string, DiskCounters> | null,
  seconds: number,
): DiskActivity {
  if (!previous || !next) return IDLE_DISKS;
  const activity = { ...IDLE_DISKS };
  const rate = (delta: number) => Math.max(delta, 0) / seconds;
  for (const [name, now] of next) {
    const before = previous.get(name);
    // A disk that just appeared has no baseline yet.
    if (!before) continue;
    activity.readBytesPerSec += rate(now.readBytes - before.readBytes);
    activity.writeBytesPerSec += rate(now.writeBytes - before.writeBytes);
    activity.readOpsPerSec += rate(now.reads - before.reads);
    activity.writeOpsPerSec += rate(now.writes - before.writes);
    const busyPercent = Math.min((rate(now.busyMs - before.busyMs) / 1000) * 100, 100);
    if (activity.busiestDisk === null || busyPercent > activity.busyPercent) {
      activity.busyPercent = busyPercent;
      activity.busiestDisk = name;
    }
  }
  return activity;
}

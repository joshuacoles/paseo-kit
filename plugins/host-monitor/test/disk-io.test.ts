import assert from "node:assert/strict";
import { test } from "node:test";
import { diskActivity, isPhysicalDisk, parseDiskstats } from "../server/disk-io.ts";

// A host with an LVM volume on sda3, an md mirror of two NVMe partitions, an eMMC and a CD drive.
const DISKSTATS = `
   7       0 loop0 11 0 28 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   8       0 sda 1000 10 20000 500 2000 20 40000 900 0 1200 1400 0 0 0 0 0 0
   8       3 sda3 990 10 19900 495 1990 20 39900 895 0 1190 1390 0 0 0 0 0 0
 252       0 dm-0 1200 0 20000 600 4000 0 40000 1800 1 1300 2400 0 0 0 0 0 0
 259       0 nvme0n1 300 0 6000 30 400 0 8000 40 0 50 70
 259       1 nvme0n1p1 300 0 6000 30 400 0 8000 40 0 50 70
 259       2 nvme1n1 310 0 6200 31 410 0 8200 41 0 51 72
   9       0 md0 600 0 12000 0 800 0 16000 0 0 0 0
 179       0 mmcblk0 50 0 100 5 60 0 120 6 0 9 11
 179       8 mmcblk0boot0 4 0 8 0 0 0 0 0 0 1 1
  11       0 sr0 3 0 6 1 0 0 0 0 0 1 1
`;

// Slave counts as /sys/block/<name>/slaves would give them.
const SYS_BLOCK: Record<string, number> = {
  loop0: 0,
  sda: 0,
  "dm-0": 1,
  nvme0n1: 0,
  nvme1n1: 0,
  md0: 2,
  mmcblk0: 0,
  mmcblk0boot0: 0,
  sr0: 0,
  zram0: 0,
  nbd3: 0,
  fd0: 0,
  mtdblock2: 0,
  mmcblk1rpmb: 0,
};

const physical = new Set(Object.entries(SYS_BLOCK).filter(([n, s]) => isPhysicalDisk(n, s)).map(([n]) => n));

test("keeps whole disks and drops stacked, virtual and auxiliary devices", () => {
  assert.deepEqual([...physical].sort(), ["mmcblk0", "nvme0n1", "nvme1n1", "sda"]);
});

test("does not mistake real disks for ignored prefixes", () => {
  for (const name of ["sda", "sdr", "vda", "xvda", "fd-not-floppy", "mmcblk1", "srv"]) {
    assert.equal(isPhysicalDisk(name, 0), true, name);
  }
});

test("parses counters for listed disks only, in bytes", () => {
  const counters = parseDiskstats(DISKSTATS, physical);
  assert.deepEqual([...counters.keys()].sort(), ["mmcblk0", "nvme0n1", "nvme1n1", "sda"]);
  assert.deepEqual(counters.get("sda"), {
    reads: 1000,
    readBytes: 20000 * 512,
    writes: 2000,
    writeBytes: 40000 * 512,
    busyMs: 1200,
  });
});

test("skips short or blank lines", () => {
  assert.equal(parseDiskstats("8 0 sda 1 2 3\n\n", new Set(["sda"])).size, 0);
});

test("sums throughput and takes busy time from the busiest disk", () => {
  const before = parseDiskstats(DISKSTATS, physical);
  const after = new Map(before);
  const sda = before.get("sda")!;
  const nvme = before.get("nvme0n1")!;
  // Over 2 s: sda reads 1 MiB in 20 ops and is busy 500 ms; nvme0n1 writes 2 MiB in 40 ops, busy 1500 ms.
  after.set("sda", { ...sda, reads: sda.reads + 20, readBytes: sda.readBytes + 1048576, busyMs: sda.busyMs + 500 });
  after.set("nvme0n1", {
    ...nvme,
    writes: nvme.writes + 40,
    writeBytes: nvme.writeBytes + 2097152,
    busyMs: nvme.busyMs + 1500,
  });
  const activity = diskActivity(before, after, 2);
  assert.equal(activity.readBytesPerSec, 524288);
  assert.equal(activity.writeBytesPerSec, 1048576);
  assert.equal(activity.readOpsPerSec, 10);
  assert.equal(activity.writeOpsPerSec, 20);
  assert.equal(activity.busyPercent, 75);
  assert.equal(activity.busiestDisk, "nvme0n1");
});

test("caps busy time at 100% and ignores counters that went backwards", () => {
  const before = new Map([["sda", { reads: 100, writes: 100, readBytes: 1000, writeBytes: 1000, busyMs: 1000 }]]);
  const after = new Map([["sda", { reads: 50, writes: 100, readBytes: 1000, writeBytes: 1000, busyMs: 4000 }]]);
  const activity = diskActivity(before, after, 2);
  assert.equal(activity.busyPercent, 100);
  assert.equal(activity.readOpsPerSec, 0);
});

test("a disk without a baseline is left out until the next sample", () => {
  const after = new Map([["sdb", { reads: 9, writes: 9, readBytes: 9, writeBytes: 9, busyMs: 9 }]]);
  const activity = diskActivity(new Map(), after, 2);
  assert.equal(activity.busiestDisk, null);
  assert.equal(activity.readOpsPerSec, 0);
});

test("is idle when either reading is missing", () => {
  assert.equal(diskActivity(null, new Map(), 2).busiestDisk, null);
});

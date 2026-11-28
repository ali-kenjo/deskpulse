#!/usr/bin/env python3
"""Copy the /proc and /sys files the daemon reads into a fixture tree.

    scripts/capture-fixture.py tests/fixtures/laptop-hybrid

Only small, world-readable files are copied; nothing personal (no serial numbers beyond what
dmi_memory_id publishes to every user, which is stripped here).
"""
import os
import re
import shutil
import sys

DEST = sys.argv[1] if len(sys.argv) > 1 else "tests/fixtures/captured"

FILES = [
    "/proc/stat", "/proc/cpuinfo", "/proc/meminfo", "/proc/loadavg", "/proc/uptime",
    "/proc/pressure/memory", "/proc/net/route", "/etc/prime-discrete",
    "/sys/module/zswap/parameters/enabled",
    "/sys/devices/system/cpu/intel_pstate/no_turbo",
    "/sys/devices/system/cpu/cpufreq/boost",
]
PATTERNS = [
    r"^/sys/devices/system/cpu/cpu\d+/topology/core_id$",
    r"^/sys/devices/system/cpu/cpu\d+/cpufreq/(scaling_cur_freq|scaling_governor|energy_performance_preference|cpuinfo_max_freq|cpuinfo_min_freq|base_frequency)$",
    r"^/sys/devices/system/cpu/cpu\d+/cache/index\d+/(level|type|size|shared_cpu_list)$",
    r"^/sys/devices/system/cpu/cpu\d+/thermal_throttle/\w+_count$",
    r"^/sys/devices/system/cpu/vulnerabilities/\w+$",
    r"^/sys/class/hwmon/hwmon\d+/(name|temp\d+_(input|label|max|crit))$",
    r"^/sys/class/powercap/intel-rapl:0/(name|max_energy_range_uj|constraint_\d_(name|power_limit_uw))$",
    r"^/sys/class/thermal/thermal_zone\d+/(type|temp)$",
    r"^/sys/class/net/[^/]+/(operstate|type|address|uevent)$",
    r"^/sys/class/net/[^/]+/statistics/(rx|tx)_bytes$",
    r"^/sys/bus/pci/devices/[^/]+/(class|vendor|device|boot_vga)$",
    r"^/sys/bus/pci/devices/[^/]+/power/(runtime_status|control)$",
    r"^/sys/class/drm/card\d+/(gt_cur_freq_mhz|gt_act_freq_mhz|gt_min_freq_mhz|gt_max_freq_mhz|gt_RP0_freq_mhz|gt_RPn_freq_mhz)$",
    r"^/sys/class/drm/card\d+/gt/gt0/rc6_residency_ms$",
    r"^/sys/class/drm/card\d+-[^/]+/(status|enabled)$",
]
WALK = ["/sys/devices/system/cpu", "/sys/class/hwmon", "/sys/class/powercap", "/sys/class/thermal",
        "/sys/class/net", "/sys/bus/pci/devices", "/sys/class/drm"]


def put(src, dst_root):
    try:
        if os.path.getsize(src) > 65536 and not src.startswith("/proc"):
            return
        data = open(src, "rb").read(65536)
    except (OSError, PermissionError):
        return
    dst = os.path.join(dst_root, src.lstrip("/"))
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    open(dst, "wb").write(data)


def main():
    if os.path.exists(DEST):
        shutil.rmtree(DEST)
    os.makedirs(DEST)
    for f in FILES:
        if os.path.exists(f):
            put(f, DEST)
    pats = [re.compile(p) for p in PATTERNS]
    for root in WALK:
        # /sys/class/* entries are symlinks, so follow them; depth and name filters keep it finite.
        for dp, dns, fns in os.walk(root, followlinks=True):
            skip = ("subsystem", "device", "driver", "firmware_node", "of_node", "iommu", "msi_irqs", "consumer", "supplier", "drm_dp_aux", "i2c")
            dns[:] = [d for d in dns if d not in skip and not d.startswith(("consumer:", "supplier:"))]
            depth = dp[len(root):].count("/")
            if depth > 4:
                dns[:] = []
            for fn in fns:
                p = os.path.join(dp, fn)
                if any(x.match(p) for x in pats):
                    put(p, DEST)
    # symlinks the code resolves: driver name of every PCI device and network interface type
    for dev in os.listdir("/sys/bus/pci/devices"):
        link = f"/sys/bus/pci/devices/{dev}/driver"
        if os.path.islink(link):
            tgt = os.path.basename(os.readlink(link))
            dst = os.path.join(DEST, link.lstrip("/"))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            os.symlink(f"../../../../bus/pci/drivers/{tgt}", dst)
    for card in os.listdir("/sys/class/drm"):
        if re.fullmatch(r"card\d+", card):
            real = os.path.realpath(f"/sys/class/drm/{card}")
            dev = os.path.basename(os.path.dirname(os.path.dirname(real)))
            os.makedirs(os.path.join(DEST, f"sys/bus/pci/devices/{dev}/drm/{card}"), exist_ok=True)
    # SMBIOS memory properties as every user can read them (serial numbers stripped)
    try:
        out = os.popen("LC_ALL=C udevadm info /sys/devices/virtual/dmi/id").read()
        keep = [l for l in out.splitlines() if "MEMORY_" in l and "SERIAL_NUMBER" not in l and "ASSET_TAG" not in l]
        dst = os.path.join(DEST, "run/udev/data/+dmi:id")
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        open(dst, "w").write("\n".join(keep) + "\n")
    except OSError:
        pass
    # cpu/vulnerabilities and class/net/lo are fine; hostnames and addresses of interfaces are anonymised
    for dp, _, fns in os.walk(os.path.join(DEST, "sys/class/net")):
        for fn in fns:
            if fn == "address":
                open(os.path.join(dp, fn), "w").write("02:00:00:00:00:00\n")
    n = sum(len(f) for _, _, f in os.walk(DEST))
    print(f"captured {n} files into {DEST}")


main()

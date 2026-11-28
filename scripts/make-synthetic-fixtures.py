#!/usr/bin/env python3
"""Generate small synthetic fixture trees for machines we do not own.

    scripts/make-synthetic-fixtures.py

amd-desktop      Ryzen with k10temp, amdgpu, no battery, Ethernet only, two DDR5 DIMMs in ChannelA/B
intel-xe-laptop  Intel CPU, Xe iGPU (xe driver), soldered single LPDDR5 module, Wi-Fi
no-nvidia-driver Intel iGPU plus an NVIDIA card running nouveau, runtime-suspended
"""
import os
import shutil

ROOT = "tests/fixtures"


def w(base, path, content):
    p = os.path.join(base, path.lstrip("/"))
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w") as f:
        f.write(content if content.endswith("\n") else content + "\n")


def link(base, path, target):
    p = os.path.join(base, path.lstrip("/"))
    os.makedirs(os.path.dirname(p), exist_ok=True)
    os.symlink(target, p)


def cpu_common(base, vendor, family, model, name, threads, cores, microcode, flags, mhz=3600.0):
    cpuinfo = []
    for i in range(threads):
        cpuinfo.append(
            f"processor\t: {i}\nvendor_id\t: {vendor}\ncpu family\t: {family}\nmodel\t\t: {model}\nmodel name\t: {name}\n"
            f"stepping\t: 1\nmicrocode\t: {microcode}\ncpu MHz\t\t: {mhz}\ncore id\t\t: {i % cores}\nflags\t\t: {flags}\n"
        )
    w(base, "/proc/cpuinfo", "\n".join(cpuinfo))
    stat = ["cpu  4000 0 1000 90000 500 0 0 0 0 0"]
    for i in range(threads):
        stat.append(f"cpu{i} 500 0 125 11250 60 0 0 0 0 0")
    w(base, "/proc/stat", "\n".join(stat))
    w(base, "/proc/loadavg", "0.52 0.40 0.31 2/880 12345")
    w(base, "/proc/uptime", "7200.55 50000.00")
    w(base, "/proc/meminfo", "MemTotal: 32768000 kB\nMemFree: 20000000 kB\nMemAvailable: 28000000 kB\nBuffers: 400000 kB\nCached: 6000000 kB\nShmem: 300000 kB\nSReclaimable: 200000 kB\nSwapTotal: 8388604 kB\nSwapFree: 8388604 kB\nZswap: 0 kB\nZswapped: 0 kB")
    w(base, "/proc/pressure/memory", "some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0")
    for i in range(threads):
        d = f"/sys/devices/system/cpu/cpu{i}"
        w(base, f"{d}/topology/core_id", str(i % cores))
        w(base, f"{d}/cpufreq/scaling_cur_freq", str(int(mhz * 1000) + i * 10000))
        w(base, f"{d}/cpufreq/scaling_governor", "schedutil")
        w(base, f"{d}/cpufreq/cpuinfo_max_freq", "5000000")
        w(base, f"{d}/cpufreq/cpuinfo_min_freq", "550000")
    for idx, (lvl, typ, size, shared) in enumerate([(1, "Data", "32K", "0-1"), (1, "Instruction", "32K", "0-1"), (2, "Unified", "1024K", "0-1"), (3, "Unified", "32768K", f"0-{threads - 1}")]):
        d = f"/sys/devices/system/cpu/cpu0/cache/index{idx}"
        w(base, f"{d}/level", str(lvl)); w(base, f"{d}/type", typ); w(base, f"{d}/size", size); w(base, f"{d}/shared_cpu_list", shared)
    w(base, "/sys/devices/system/cpu/vulnerabilities/spectre_v2", "Mitigation: Enhanced / Automatic IBRS")
    w(base, "/sys/devices/system/cpu/vulnerabilities/meltdown", "Not affected")


def hwmon(base, n, name, temps):
    d = f"/sys/class/hwmon/hwmon{n}"
    w(base, f"{d}/name", name)
    for i, (label, val, mx, crit) in enumerate(temps, 1):
        w(base, f"{d}/temp{i}_input", str(int(val * 1000)))
        if label:
            w(base, f"{d}/temp{i}_label", label)
        if mx:
            w(base, f"{d}/temp{i}_max", str(int(mx * 1000)))
        if crit:
            w(base, f"{d}/temp{i}_crit", str(int(crit * 1000)))


def pci(base, addr, vendor, device, driver, runtime="active", boot_vga=0, cls="0x030000"):
    d = f"/sys/bus/pci/devices/{addr}"
    w(base, f"{d}/class", cls); w(base, f"{d}/vendor", vendor); w(base, f"{d}/device", device)
    w(base, f"{d}/boot_vga", str(boot_vga)); w(base, f"{d}/power/runtime_status", runtime); w(base, f"{d}/power/control", "auto")
    link(base, f"{d}/driver", f"../../../../bus/pci/drivers/{driver}")


def net(base, name, kind, rx, tx, up=True, route=False):
    d = f"/sys/class/net/{name}"
    w(base, f"{d}/operstate", "up" if up else "down"); w(base, f"{d}/type", "1"); w(base, f"{d}/address", "02:00:00:00:00:01")
    w(base, f"{d}/statistics/rx_bytes", str(rx)); w(base, f"{d}/statistics/tx_bytes", str(tx))
    w(base, f"{d}/uevent", "DEVTYPE=wlan" if kind == "wifi" else "")
    if route:
        w(base, "/proc/net/route", f"Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n{name}\t00000000\t0100A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0")


def amd_desktop():
    b = f"{ROOT}/amd-desktop"
    cpu_common(b, "AuthenticAMD", 25, 33, "AMD Ryzen 7 5800X 8-Core Processor", 16, 8, "0xa201210", "fpu avx avx2 aes sha_ni svm fma sse4_2")
    hwmon(b, 0, "nvme", [("Composite", 38, 83, 87)])
    hwmon(b, 1, "k10temp", [("Tctl", 52.0, None, None), ("Tdie", 52.0, None, None), ("Tccd1", 48.5, None, None)])
    hwmon(b, 2, "amdgpu", [("edge", 44, None, 100), ("junction", 47, None, 110), ("mem", 54, None, 100)])
    for f, v in [("power1_average", "58000000"), ("power1_cap", "203000000"), ("freq1_input", "1850000000"), ("freq2_input", "1000000000"), ("pwm1", "102"), ("fan1_input", "1100")]:
        w(b, f"/sys/bus/pci/devices/0000:0a:00.0/hwmon/hwmon2/{f}", v)
    w(b, "/sys/bus/pci/devices/0000:0a:00.0/hwmon/hwmon2/temp1_input", "44000")
    w(b, "/sys/bus/pci/devices/0000:0a:00.0/hwmon/hwmon2/temp1_crit", "100000")
    w(b, "/sys/bus/pci/devices/0000:0a:00.0/hwmon/hwmon2/temp2_input", "47000")
    w(b, "/sys/bus/pci/devices/0000:0a:00.0/hwmon/hwmon2/temp3_input", "54000")
    pci(b, "0000:0a:00.0", "0x1002", "0x73bf", "amdgpu", boot_vga=1)
    for f, v in [("gpu_busy_percent", "37"), ("mem_info_vram_used", "2147483648"), ("mem_info_vram_total", "17163091968")]:
        w(b, f"/sys/bus/pci/devices/0000:0a:00.0/{f}", v)
    net(b, "enp5s0", "ethernet", 123456789, 23456789, route=True)
    net(b, "lo", "loop", 1000, 1000)
    w(b, "/run/udev/data/+dmi:id", "\n".join([
        "E:MEMORY_ARRAY_MAX_CAPACITY=137438953472", "E:MEMORY_ARRAY_NUM_DEVICES=4",
        "E:MEMORY_DEVICE_0_SIZE=17179869184", "E:MEMORY_DEVICE_0_FORM_FACTOR=DIMM", "E:MEMORY_DEVICE_0_LOCATOR=DIMM_A1", "E:MEMORY_DEVICE_0_BANK_LOCATOR=BANK 0",
        "E:MEMORY_DEVICE_0_TYPE=DDR5", "E:MEMORY_DEVICE_0_SPEED_MTS=5600", "E:MEMORY_DEVICE_0_CONFIGURED_SPEED_MTS=4800", "E:MEMORY_DEVICE_0_MANUFACTURER=G.Skill", "E:MEMORY_DEVICE_0_PART_NUMBER=F5-5600J3636C16G", "E:MEMORY_DEVICE_0_RANK=1",
        "E:MEMORY_DEVICE_1_SIZE=17179869184", "E:MEMORY_DEVICE_1_FORM_FACTOR=DIMM", "E:MEMORY_DEVICE_1_LOCATOR=DIMM_B1", "E:MEMORY_DEVICE_1_BANK_LOCATOR=BANK 1",
        "E:MEMORY_DEVICE_1_TYPE=DDR5", "E:MEMORY_DEVICE_1_SPEED_MTS=5600", "E:MEMORY_DEVICE_1_CONFIGURED_SPEED_MTS=4800", "E:MEMORY_DEVICE_1_MANUFACTURER=G.Skill", "E:MEMORY_DEVICE_1_PART_NUMBER=F5-5600J3636C16G", "E:MEMORY_DEVICE_1_RANK=1",
    ]))


def intel_xe_laptop():
    b = f"{ROOT}/intel-xe-laptop"
    cpu_common(b, "GenuineIntel", 6, 170, "Intel(R) Core(TM) Ultra 7 155H", 22, 16, "0x1c", "fpu avx avx2 aes sha_ni vmx fma sse4_2 avx_vnni", 3000.0)
    hwmon(b, 0, "coretemp", [("Package id 0", 55, 110, 110)] + [(f"Core {i}", 50 + i, 110, 110) for i in range(8)])
    hwmon(b, 1, "BAT0", [])
    pci(b, "0000:00:02.0", "0x8086", "0x7d55", "xe", boot_vga=1)
    d = "/sys/bus/pci/devices/0000:00:02.0/tile0/gt0"
    w(b, f"{d}/freq0/cur_freq", "450"); w(b, f"{d}/freq0/act_freq", "400"); w(b, f"{d}/freq0/min_freq", "400"); w(b, f"{d}/freq0/max_freq", "2250")
    w(b, f"{d}/gtidle/idle_residency_ms", "123456")
    w(b, "/sys/class/drm/card0-eDP-1/status", "connected"); w(b, "/sys/class/drm/card0-eDP-1/enabled", "enabled")
    os.makedirs(f"{b}/sys/bus/pci/devices/0000:00:02.0/drm/card0", exist_ok=True)
    net(b, "wlp0s20f3", "wifi", 987654321, 87654321, route=True)
    w(b, "/run/udev/data/+dmi:id", "\n".join([
        "E:MEMORY_ARRAY_MAX_CAPACITY=34359738368", "E:MEMORY_ARRAY_NUM_DEVICES=1",
        "E:MEMORY_DEVICE_0_SIZE=17179869184", "E:MEMORY_DEVICE_0_FORM_FACTOR=Row of chips", "E:MEMORY_DEVICE_0_LOCATOR=Controller0-ChannelA", "E:MEMORY_DEVICE_0_BANK_LOCATOR=BANK 0",
        "E:MEMORY_DEVICE_0_TYPE=LPDDR5", "E:MEMORY_DEVICE_0_SPEED_MTS=7467", "E:MEMORY_DEVICE_0_CONFIGURED_SPEED_MTS=7467", "E:MEMORY_DEVICE_0_MANUFACTURER=Samsung", "E:MEMORY_DEVICE_0_RANK=2",
    ]))


def no_nvidia_driver():
    b = f"{ROOT}/no-nvidia-driver"
    cpu_common(b, "GenuineIntel", 6, 158, "Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz", 12, 6, "0xf8", "fpu avx avx2 aes vmx fma sse4_2")
    hwmon(b, 0, "coretemp", [("Package id 0", 61, 100, 100)] + [(f"Core {i}", 58 + i, 100, 100) for i in range(6)])
    pci(b, "0000:00:02.0", "0x8086", "0x3e9b", "i915", boot_vga=1)
    w(b, "/sys/class/drm/card0/gt_cur_freq_mhz", "350"); w(b, "/sys/class/drm/card0/gt_max_freq_mhz", "1150"); w(b, "/sys/class/drm/card0/gt/gt0/rc6_residency_ms", "55555")
    os.makedirs(f"{b}/sys/bus/pci/devices/0000:00:02.0/drm/card0", exist_ok=True)
    pci(b, "0000:01:00.0", "0x10de", "0x1f95", "nouveau", runtime="suspended")
    net(b, "eno1", "ethernet", 5, 5, route=True)


if __name__ == "__main__":
    for name in ("amd-desktop", "intel-xe-laptop", "no-nvidia-driver"):
        shutil.rmtree(f"{ROOT}/{name}", ignore_errors=True)
    amd_desktop(); intel_xe_laptop(); no_nvidia_driver()
    print("synthetic fixtures written")

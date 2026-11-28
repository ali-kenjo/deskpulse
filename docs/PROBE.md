# PROBE: raw machine facts

Captured 2026-11-28T14:18:48+01:00 on ubuntu. Used as test fixtures; do not hand-edit.

## Session and shell

```
$ gnome-shell --version
GNOME Shell 50.1

$ echo $XDG_SESSION_TYPE
wayland

$ uname -r
7.0.0-44-generic

$ gnome-extensions list --enabled
drive-menu@gnome-shell-extensions.gcampax.github.com
gsconnect@andyholmes.github.io
ding@rastersoft.com
snapd-prompting@canonical.com
snapd-search-provider@canonical.com
tiling-assistant@ubuntu.com
ubuntu-appindicators@ubuntu.com
ubuntu-dock@ubuntu.com
web-search-provider@ubuntu.com

$ cat /etc/os-release | head -5
PRETTY_NAME="Ubuntu 26.04.1 LTS"
NAME="Ubuntu"
VERSION_ID="26.04"
VERSION="26.04.1 LTS (Resolute Raccoon)"
VERSION_CODENAME=resolute

```

## CPU

```
$ lscpu -J
{
   "lscpu": [
      {
         "field": "Architektur:",
         "data": "x86_64"
      },{
         "field": "CPU Operationsmodus:",
         "data": "32-bit, 64-bit"
      },{
         "field": "Adressgrößen:",
         "data": "39 bits physical, 48 bits virtual"
      },{
         "field": "Byte-Reihenfolge:",
         "data": "Little Endian"
      },{
         "field": "CPU(s):",
         "data": "8"
      },{
         "field": "Liste der Online-CPU(s):",
         "data": "0-7"
      },{
         "field": "Anbieterkennung:",
         "data": "GenuineIntel"
      },{
         "field": "Modellname:",
         "data": "Intel(R) Core(TM) i5-10300H CPU @ 2.50GHz"
      },{
         "field": "Prozessorfamilie:",
         "data": "6"
      },{
         "field": "Modell:",
         "data": "165"
      },{
         "field": "Thread(s) pro Kern:",
         "data": "2"
      },{
         "field": "Kern(e) pro Sockel:",
         "data": "4"
      },{
         "field": "Sockel:",
         "data": "1"
      },{
         "field": "Stepping:",
         "data": "2"
      },{
         "field": "Skalierung der CPU(s):",
         "data": "93%"
      },{
         "field": "Maximale Taktfrequenz der CPU:",
         "data": "4500,0000"
      },{
         "field": "Minimale Taktfrequenz der CPU:",
         "data": "800,0000"
      },{
         "field": "BogoMIPS:",
         "data": "4999,90"
      },{
         "field": "Markierungen:",
         "data": "fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush dts acpi mmx fxsr sse sse2 ss ht tm pbe syscall nx pdpe1gb rdtscp lm constant_tsc art arch_perfmon pebs bts rep_good nopl xtopology nonstop_tsc cpuid aperfmperf pni pclmulqdq dtes64 monitor ds_cpl vmx est tm2 ssse3 sdbg fma cx16 xtpr pdcm pcid sse4_1 sse4_2 x2apic movbe popcnt tsc_deadline_timer aes xsave avx f16c rdrand lahf_lm abm 3dnowprefetch cpuid_fault epb ssbd ibrs ibpb stibp ibrs_enhanced tpr_shadow flexpriority ept vpid ept_ad fsgsbase tsc_adjust bmi1 avx2 smep bmi2 erms invpcid mpx rdseed adx smap clflushopt intel_pt xsaveopt xsavec xgetbv1 xsaves dtherm ida arat pln pts hwp hwp_notify hwp_act_window hwp_epp vnmi pku ospke md_clear flush_l1d arch_capabilities"
      },{
         "field": "Virtualisierung:",
         "data": "VT-x"
      },{
         "field": "L1d Cache:",
         "data": "128 KiB (4 Instanzen)"
      },{
         "field": "L1i Cache:",
         "data": "128 KiB (4 Instanzen)"
      },{
         "field": "L2 Cache:",
         "data": "1 MiB (4 Instanzen)"
      },{
         "field": "L3 Cache:",
         "data": "8 MiB (1 Instanz)"
      },{
         "field": "NUMA-Knoten:",
         "data": "1"
      },{
         "field": "NUMA-Knoten0 CPU(s):",
         "data": "0-7"
      },{
         "field": "Schwachstelle Gather data sampling:",
         "data": "Vulnerable"
      },{
         "field": "Schwachstelle Ghostwrite:",
         "data": "Not affected"
      },{
         "field": "Schwachstelle Indirect target selection:",
         "data": "Mitigation; Aligned branch/return thunks"
      },{
         "field": "Schwachstelle Itlb multihit:",
         "data": "KVM: Mitigation: Split huge pages"
      },{
         "field": "Schwachstelle L1tf:",
         "data": "Not affected"
      },{
         "field": "Schwachstelle Mds:",
         "data": "Not affected"
      },{
         "field": "Schwachstelle Meltdown:",
         "data": "Not affected"
      },{
         "field": "Schwachstelle Mmio stale data:",
         "data": "Mitigation; Clear CPU buffers; SMT vulnerable"
      },{
         "field": "Schwachstelle Old microcode:",
         "data": "Not affected"
      },{
         "field": "Schwachstelle Reg file data sampling:",
         "data": "Not affected"
      },{
         "field": "Schwachstelle Retbleed:",
         "data": "Mitigation; Enhanced IBRS"
      },{
         "field": "Schwachstelle Spec rstack overflow:",
         "data": "Not affected"
      },{
         "field": "Schwachstelle Spec store bypass:",
         "data": "Mitigation; Speculative Store Bypass disabled via prctl"
      },{
         "field": "Schwachstelle Spectre v1:",
         "data": "Mitigation; usercopy/swapgs barriers and __user pointer sanitization"
      },{
         "field": "Schwachstelle Spectre v2:",
         "data": "Mitigation; Enhanced / Automatic IBRS; IBPB conditional; PBRSB-eIBRS SW sequence; BHI SW loop, KVM SW loop"
      },{
         "field": "Schwachstelle Srbds:",
         "data": "Mitigation; Microcode"
      },{
         "field": "Schwachstelle Tsa:",
         "data": "Not affected"
      },{
         "field": "Schwachstelle Tsx async abort:",
         "data": "Not affected"
      },{
         "field": "Schwachstelle Vmscape:",
         "data": "Mitigation; IBPB before exit to userspace"
      }
   ]
}

$ head -30 /proc/cpuinfo
processor	: 0
vendor_id	: GenuineIntel
cpu family	: 6
model		: 165
model name	: Intel(R) Core(TM) i5-10300H CPU @ 2.50GHz
stepping	: 2
microcode	: 0x100
cpu MHz		: 4296.969
cache size	: 8192 KB
physical id	: 0
siblings	: 8
core id		: 0
cpu cores	: 4
apicid		: 0
initial apicid	: 0
fpu		: yes
fpu_exception	: yes
cpuid level	: 22
wp		: yes
flags		: fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush dts acpi mmx fxsr sse sse2 ss ht tm pbe syscall nx pdpe1gb rdtscp lm constant_tsc art arch_perfmon pebs bts rep_good nopl xtopology nonstop_tsc cpuid aperfmperf pni pclmulqdq dtes64 monitor ds_cpl vmx est tm2 ssse3 sdbg fma cx16 xtpr pdcm pcid sse4_1 sse4_2 x2apic movbe popcnt tsc_deadline_timer aes xsave avx f16c rdrand lahf_lm abm 3dnowprefetch cpuid_fault epb ssbd ibrs ibpb stibp ibrs_enhanced tpr_shadow flexpriority ept vpid ept_ad fsgsbase tsc_adjust bmi1 avx2 smep bmi2 erms invpcid mpx rdseed adx smap clflushopt intel_pt xsaveopt xsavec xgetbv1 xsaves dtherm ida arat pln pts hwp hwp_notify hwp_act_window hwp_epp vnmi pku ospke md_clear flush_l1d arch_capabilities
vmx flags	: vnmi preemption_timer posted_intr invvpid ept_x_only ept_ad ept_1gb flexpriority apicv tsc_offset vtpr mtf vapic ept vpid unrestricted_guest vapic_reg vid ple pml ept_violation_ve ept_mode_based_exec
bugs		: spectre_v1 spectre_v2 spec_store_bypass swapgs itlb_multihit srbds mmio_stale_data retbleed eibrs_pbrsb gds bhi spectre_v2_user its vmscape
bogomips	: 4999.90
clflush size	: 64
cache_alignment	: 64
address sizes	: 39 bits physical, 48 bits virtual
power management:

processor	: 1
vendor_id	: GenuineIntel

$ for h in /sys/class/hwmon/hwmon*; do echo "$h $(cat $h/name)"; done
/sys/class/hwmon/hwmon0 ACAD
/sys/class/hwmon/hwmon1 acpitz
/sys/class/hwmon/hwmon2 BAT1
/sys/class/hwmon/hwmon3 nvme
/sys/class/hwmon/hwmon4 pch_cometlake
/sys/class/hwmon/hwmon5 coretemp
/sys/class/hwmon/hwmon6 hp

$ ls /sys/class/thermal /sys/class/powercap
/sys/class/powercap:
intel-rapl
intel-rapl-mmio
intel-rapl-mmio:0
intel-rapl-mmio:0:0
intel-rapl:0
intel-rapl:0:0
intel-rapl:0:1
intel-rapl:0:2
intel-rapl:1

/sys/class/thermal:
cooling_device0
cooling_device1
cooling_device10
cooling_device11
cooling_device12
cooling_device13
cooling_device14
cooling_device15
cooling_device16
cooling_device17
cooling_device18
cooling_device19
cooling_device2
cooling_device3
cooling_device4
cooling_device5
cooling_device6
cooling_device7
cooling_device8
cooling_device9
thermal_zone0
thermal_zone1
thermal_zone2
thermal_zone3
thermal_zone4
thermal_zone5
thermal_zone6
thermal_zone7
thermal_zone8

$ cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor
powersave

$ cat /sys/devices/system/cpu/cpu0/cpufreq/energy_performance_preference
performance

$ cat /sys/devices/system/cpu/intel_pstate/no_turbo
0

$ ls /sys/devices/system/cpu/cpu0/thermal_throttle; head /sys/devices/system/cpu/cpu0/thermal_throttle/*
core_throttle_count
core_throttle_max_time_ms
core_throttle_total_time_ms
package_throttle_count
package_throttle_max_time_ms
package_throttle_total_time_ms
==> /sys/devices/system/cpu/cpu0/thermal_throttle/core_throttle_count <==
0

==> /sys/devices/system/cpu/cpu0/thermal_throttle/core_throttle_max_time_ms <==
0

==> /sys/devices/system/cpu/cpu0/thermal_throttle/core_throttle_total_time_ms <==
0

==> /sys/devices/system/cpu/cpu0/thermal_throttle/package_throttle_count <==
0

==> /sys/devices/system/cpu/cpu0/thermal_throttle/package_throttle_max_time_ms <==
0

==> /sys/devices/system/cpu/cpu0/thermal_throttle/package_throttle_total_time_ms <==
0

$ ls -la /sys/class/powercap/intel-rapl:0/ ; cat /sys/class/powercap/intel-rapl:0/name; cat /sys/class/powercap/intel-rapl:0/energy_uj
total 0
drwxr-xr-x 6 root root    0 Nov 28 12:54 .
drwxr-xr-x 5 root root    0 Nov 28 12:54 ..
-r--r--r-- 1 root root 4096 Nov 28 12:54 constraint_0_max_power_uw
-r--r--r-- 1 root root 4096 Nov 28 12:54 constraint_0_name
-rw-r--r-- 1 root root 4096 Nov 28 12:54 constraint_0_power_limit_uw
-rw-r--r-- 1 root root 4096 Nov 28 12:54 constraint_0_time_window_us
-r--r--r-- 1 root root 4096 Nov 28 12:54 constraint_1_max_power_uw
-r--r--r-- 1 root root 4096 Nov 28 12:54 constraint_1_name
-rw-r--r-- 1 root root 4096 Nov 28 12:54 constraint_1_power_limit_uw
-rw-r--r-- 1 root root 4096 Nov 28 12:54 constraint_1_time_window_us
lrwxrwxrwx 1 root root    0 Nov 28 12:54 device -> ../../intel-rapl
-rw-r--r-- 1 root root 4096 Nov 28 12:54 enabled
-r-------- 1 root root 4096 Nov 28 12:54 energy_uj
drwxr-xr-x 3 root root    0 Nov 28 12:54 intel-rapl:0:0
drwxr-xr-x 3 root root    0 Nov 28 12:54 intel-rapl:0:1
drwxr-xr-x 3 root root    0 Nov 28 12:54 intel-rapl:0:2
-r--r--r-- 1 root root 4096 Nov 28 12:54 max_energy_range_uj
-r--r--r-- 1 root root 4096 Nov 28 12:54 name
drwxr-xr-x 2 root root    0 Nov 28 12:54 power
lrwxrwxrwx 1 root root    0 Nov 28 12:54 subsystem -> ../../../../../class/powercap
-rw-r--r-- 1 root root 4096 Nov 28 12:54 uevent
package-0
cat: /sys/class/powercap/intel-rapl:0/energy_uj: Permission denied

$ for f in /sys/devices/system/cpu/vulnerabilities/*; do echo "$(basename $f): $(cat $f)"; done
gather_data_sampling: Vulnerable
ghostwrite: Not affected
indirect_target_selection: Mitigation: Aligned branch/return thunks
itlb_multihit: KVM: Mitigation: Split huge pages
l1tf: Not affected
mds: Not affected
meltdown: Not affected
mmio_stale_data: Mitigation: Clear CPU buffers; SMT vulnerable
old_microcode: Not affected
reg_file_data_sampling: Not affected
retbleed: Mitigation: Enhanced IBRS
spec_rstack_overflow: Not affected
spec_store_bypass: Mitigation: Speculative Store Bypass disabled via prctl
spectre_v1: Mitigation: usercopy/swapgs barriers and __user pointer sanitization
spectre_v2: Mitigation: Enhanced / Automatic IBRS; IBPB: conditional; PBRSB-eIBRS: SW sequence; BHI: SW loop, KVM: SW loop
srbds: Mitigation: Microcode
tsa: Not affected
tsx_async_abort: Not affected
vmscape: Mitigation: IBPB before exit to userspace

$ ls /sys/devices/system/cpu/cpu0/cache/index*/ ; for i in /sys/devices/system/cpu/cpu0/cache/index*; do echo "$(cat $i/level) $(cat $i/type) $(cat $i/size)"; done
/sys/devices/system/cpu/cpu0/cache/index0/:
coherency_line_size
id
level
number_of_sets
physical_line_partition
shared_cpu_list
shared_cpu_map
size
type
uevent
ways_of_associativity

/sys/devices/system/cpu/cpu0/cache/index1/:
coherency_line_size
id
level
number_of_sets
physical_line_partition
shared_cpu_list
shared_cpu_map
size
type
uevent
ways_of_associativity

/sys/devices/system/cpu/cpu0/cache/index2/:
coherency_line_size
id
level
number_of_sets
physical_line_partition
shared_cpu_list
shared_cpu_map
size
type
uevent
ways_of_associativity

/sys/devices/system/cpu/cpu0/cache/index3/:
coherency_line_size
id
level
number_of_sets
physical_line_partition
shared_cpu_list
shared_cpu_map
size
type
uevent
ways_of_associativity
1 Data 32K
1 Instruction 32K
2 Unified 256K
3 Unified 8192K

$ grep -m1 microcode /proc/cpuinfo
microcode	: 0x100

$ gdbus call --session --dest org.freedesktop.UPower.PowerProfiles --object-path /org/freedesktop/UPower/PowerProfiles --method org.freedesktop.DBus.Properties.Get org.freedesktop.UPower.PowerProfiles ActiveProfile
Fehler: GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown: The name org.freedesktop.UPower.PowerProfiles was not provided by any .service files

$ gdbus call --system --dest net.hadess.PowerProfiles --object-path /net/hadess/PowerProfiles --method org.freedesktop.DBus.Properties.Get net.hadess.PowerProfiles ActiveProfile
(<'performance'>,)

$ gdbus call --system --dest org.freedesktop.UPower --object-path /org/freedesktop/UPower --method org.freedesktop.DBus.Properties.Get org.freedesktop.UPower OnBattery
(<false>,)

$ for h in /sys/class/hwmon/hwmon*; do n=$(cat $h/name); echo "== $h $n"; ls $h | grep -E "temp[0-9]+_(input|label|max|crit)" | while read f; do echo "$f: $(cat $h/$f 2>/dev/null)"; done; done
== /sys/class/hwmon/hwmon0 ACAD
== /sys/class/hwmon/hwmon1 acpitz
temp1_input: 27800
temp2_input: 10000
== /sys/class/hwmon/hwmon2 BAT1
== /sys/class/hwmon/hwmon3 nvme
temp1_crit: 81850
temp1_input: 10850
temp1_label: Composite
temp1_max: 78850
temp2_input: 11850
temp2_label: Sensor 1
temp2_max: 65261850
== /sys/class/hwmon/hwmon4 pch_cometlake
temp1_input: 41000
== /sys/class/hwmon/hwmon5 coretemp
temp1_crit: 100000
temp1_crit_alarm: 0
temp1_input: 48000
temp1_label: Package id 0
temp1_max: 100000
temp2_crit: 100000
temp2_crit_alarm: 0
temp2_input: 47000
temp2_label: Core 0
temp2_max: 100000
temp3_crit: 100000
temp3_crit_alarm: 0
temp3_input: 45000
temp3_label: Core 1
temp3_max: 100000
temp4_crit: 100000
temp4_crit_alarm: 0
temp4_input: 45000
temp4_label: Core 2
temp4_max: 100000
temp5_crit: 100000
temp5_crit_alarm: 0
temp5_input: 45000
temp5_label: Core 3
temp5_max: 100000
== /sys/class/hwmon/hwmon6 hp

```

## GPU (runtime_status read BEFORE anything touches the GPU)

```
$ lspci -nnk | grep -EA3 "VGA|3D|Display"
00:02.0 VGA compatible controller [0300]: Intel Corporation CometLake-H GT2 [UHD Graphics] [8086:9bc4] (rev 05)
	Subsystem: Hewlett-Packard Company Device [103c:8741]
	Kernel driver in use: i915
	Kernel modules: i915
--
01:00.0 VGA compatible controller [0300]: NVIDIA Corporation TU116M [GeForce GTX 1660 Ti Mobile] [10de:2191] (rev a1)
	Subsystem: Hewlett-Packard Company Device [103c:8741]
	Kernel driver in use: nvidia
	Kernel modules: nvidiafb, nouveau, nvidia_drm, nvidia

runtime_status BEFORE 0000:00:02.0 (0x030000): active / control=auto
runtime_status BEFORE 0000:01:00.0 (0x030000): active / control=auto

$ ls -la /sys/class/drm
total 0
drwxr-xr-x  2 root root    0 Nov 28 12:54 .
drwxr-xr-x 90 root root    0 Nov 28 12:54 ..
lrwxrwxrwx  1 root root    0 Nov 28 12:54 card1 -> ../../devices/pci0000:00/0000:00:02.0/drm/card1
lrwxrwxrwx  1 root root    0 Nov 28 12:54 card1-DP-1 -> ../../devices/pci0000:00/0000:00:02.0/drm/card1/card1-DP-1
lrwxrwxrwx  1 root root    0 Nov 28 12:54 card1-HDMI-A-1 -> ../../devices/pci0000:00/0000:00:02.0/drm/card1/card1-HDMI-A-1
lrwxrwxrwx  1 root root    0 Nov 28 12:54 card1-eDP-1 -> ../../devices/pci0000:00/0000:00:02.0/drm/card1/card1-eDP-1
lrwxrwxrwx  1 root root    0 Nov 28 12:54 card2 -> ../../devices/pci0000:00/0000:00:01.0/0000:01:00.0/drm/card2
lrwxrwxrwx  1 root root    0 Nov 28 12:54 card2-DP-2 -> ../../devices/pci0000:00/0000:00:01.0/0000:01:00.0/drm/card2/card2-DP-2
lrwxrwxrwx  1 root root    0 Nov 28 12:54 card2-HDMI-A-2 -> ../../devices/pci0000:00/0000:00:01.0/0000:01:00.0/drm/card2/card2-HDMI-A-2
lrwxrwxrwx  1 root root    0 Nov 28 12:54 renderD128 -> ../../devices/pci0000:00/0000:00:02.0/drm/renderD128
lrwxrwxrwx  1 root root    0 Nov 28 12:54 renderD129 -> ../../devices/pci0000:00/0000:00:01.0/0000:01:00.0/drm/renderD129
-r--r--r--  1 root root 4096 Nov 28 12:54 version

$ prime-select query
on-demand

$ nvidia-smi -q

==============NVSMI LOG==============

Timestamp                                              : Sat Nov 28 14:18:49 2026
Driver Version                                         : 595.99.02
CUDA Version                                           : 13.2

Attached GPUs                                          : 1
GPU 00000000:01:00.0
    Product Name                                       : NVIDIA GeForce GTX 1660 Ti with Max-Q Design
    Product Brand                                      : GeForce
    Product Architecture                               : Turing
    Display Mode                                       : Requested functionality has been deprecated
    Display Attached                                   : Yes
    Display Active                                     : Enabled
    Persistence Mode                                   : Disabled
    Addressing Mode                                    : HMM
    MIG Mode
        Current                                        : N/A
        Pending                                        : N/A
    Accounting Mode                                    : Disabled
    Accounting Mode Buffer Size                        : 4000
    Driver Model
        Current                                        : N/A
        Pending                                        : N/A
    Serial Number                                      : N/A
    GPU UUID                                           : GPU-00000000-0000-0000-0000-000000000000
    GPU PDI                                            : 0x0000000000000000
    Minor Number                                       : 0
    VBIOS Version                                      : 90.16.1F.00.1F
    MultiGPU Board                                     : No
    Board ID                                           : 0x100
    Board Part Number                                  : N/A
    GPU Part Number                                    : 2191-750-A1
    FRU Part Number                                    : N/A
    Platform Info
        Chassis Serial Number                          : N/A
        Slot Number                                    : N/A
        Tray Index                                     : N/A
        Host ID                                        : N/A
        Peer Type                                      : N/A
        Module Id                                      : 1
        GPU Fabric GUID                                : N/A
    Inforom Version
        Image Version                                  : G001.0000.02.04
        OEM Object                                     : 1.1
        ECC Object                                     : N/A
        Power Management Object                        : N/A
    Inforom BBX Object Flush
        Latest Timestamp                               : N/A
        Latest Duration                                : N/A
    GPU Operation Mode
        Current                                        : N/A
        Pending                                        : N/A
    GPU C2C Mode                                       : N/A
    GPU Virtualization Mode
        Virtualization Mode                            : None
        Host VGPU Mode                                 : N/A
        vGPU Heterogeneous Mode                        : N/A
    GPU Recovery Action                                : None
    GSP Firmware Version                               : 595.99.02
    IBMNPU
        Relaxed Ordering Mode                          : N/A
    PCI
        Bus                                            : 0x01
        Device                                         : 0x00
        Domain                                         : 0x0000
        Base Classcode                                 : 0x3
        Sub Classcode                                  : 0x0
        Device Id                                      : 0x219110DE
        Bus Id                                         : 00000000:01:00.0
        Sub System Id                                  : 0x8741103C
        GPU Link Info
            PCIe Generation
                Max                                    : 3
                Current                                : 1
                Device Current                         : 1
                Device Max                             : 3
                Host Max                               : 3
            Link Width
                Max                                    : 16x
                Current                                : 16x
        Bridge Chip
            Type                                       : N/A
            Firmware                                   : N/A
        Replays Since Reset                            : 0
        Replay Number Rollovers                        : 0
        Tx Throughput                                  : 3613 KB/s
        Rx Throughput                                  : 488 KB/s
        Atomic Caps Outbound                           : N/A
        Atomic Caps Inbound                            : N/A
    Fan Speed                                          : N/A
    Performance State                                  : P8
    Clocks Event Reasons
        Idle                                           : Active
        Applications Clocks Setting                    : Not Active
        SW Power Cap                                   : Not Active
        HW Slowdown                                    : Not Active
            HW Thermal Slowdown                        : Not Active
            HW Power Brake Slowdown                    : Not Active
        Sync Boost                                     : Not Active
        SW Thermal Slowdown                            : Not Active
        Display Clock Setting                          : Not Active
    Clocks Event Reasons Counters
        SW Power Capping                               : 0 us
        Sync Boost                                     : 0 us
        SW Thermal Slowdown                            : 0 us
        HW Thermal Slowdown                            : 0 us
        HW Power Braking                               : 0 us
    Sparse Operation Mode                              : N/A
    FB Memory Usage
        Total                                          : 6144 MiB
        Reserved                                       : 396 MiB
        Used                                           : 33 MiB
        Free                                           : 5717 MiB
    BAR1 Memory Usage
        Total                                          : 256 MiB
        Used                                           : 12 MiB
        Free                                           : 244 MiB
    Conf Compute Protected Memory Usage
        Total                                          : 0 MiB
        Used                                           : 0 MiB
        Free                                           : 0 MiB
    Compute Mode                                       : Default
    Utilization
        GPU                                            : 4 %
        Memory                                         : 4 %
        Encoder                                        : 0 %
        Decoder                                        : 0 %
        JPEG                                           : 0 %
        OFA                                            : 0 %
    Encoder Stats
        Active Sessions                                : 0
        Average FPS                                    : 0
        Average Latency                                : 0
    FBC Stats
        Active Sessions                                : 0
        Average FPS                                    : 0
        Average Latency                                : 0
    DRAM Encryption Mode
        Current                                        : N/A
        Pending                                        : N/A
    ECC Mode
        Current                                        : N/A
        Pending                                        : N/A
    ECC Errors
        Volatile
            SRAM Correctable                           : N/A
            SRAM Uncorrectable                         : N/A
            DRAM Correctable                           : N/A
            DRAM Uncorrectable                         : N/A
        Aggregate
            SRAM Correctable                           : N/A
            SRAM Uncorrectable                         : N/A
            DRAM Correctable                           : N/A
            DRAM Uncorrectable                         : N/A
    Retired Pages
        Single Bit ECC                                 : N/A
        Double Bit ECC                                 : N/A
        Pending Page Blacklist                         : N/A
    Remapped Rows                                      : N/A
    Temperature
        GPU Current Temp                               : 40 C
        GPU T.Limit Temp                               : N/A
        GPU Shutdown Temp                              : 100 C
        GPU Slowdown Temp                              : 95 C
        GPU Max Operating Temp                         : 102 C
        GPU Target Temperature                         : 87 C
        Memory Current Temp                            : N/A
        Memory Max Operating Temp                      : N/A
    GPU Power Readings
        Average Power Draw                             : N/A
        Instantaneous Power Draw                       : 6.17 W
        Current Power Limit                            : 60.00 W
        Requested Power Limit                          : 60.00 W
        Default Power Limit                            : 60.00 W
        Min Power Limit                                : 1.00 W
        Max Power Limit                                : 60.00 W
    GPU Memory Power Readings 
        Average Power Draw                             : N/A
        Instantaneous Power Draw                       : N/A
    Module Power Readings
        Average Power Draw                             : N/A
        Instantaneous Power Draw                       : N/A
        Current Power Limit                            : N/A
        Requested Power Limit                          : N/A
        Default Power Limit                            : N/A
        Min Power Limit                                : N/A
        Max Power Limit                                : N/A
    Power Smoothing                                    : N/A
    Workload Power Profiles
        Requested Profiles                             : N/A
        Enforced Profiles                              : N/A
    EDPp Multiplier                                    : N/A
    Clocks
        Graphics                                       : 300 MHz
        SM                                             : 300 MHz
        Memory                                         : 405 MHz
        Video                                          : 540 MHz
    Applications Clocks
        Graphics                                       : Requested functionality has been deprecated
        Memory                                         : Requested functionality has been deprecated
    Default Applications Clocks
        Graphics                                       : Requested functionality has been deprecated
        Memory                                         : Requested functionality has been deprecated
    Deferred Clocks
        Memory                                         : N/A
    Max Clocks
        Graphics                                       : 2100 MHz
        SM                                             : 2100 MHz
        Memory                                         : 6001 MHz
        Video                                          : 1950 MHz
    Max Customer Boost Clocks
        Graphics                                       : N/A
    Clock Policy
        Auto Boost                                     : N/A
        Auto Boost Default                             : N/A
    Fabric
        State                                          : N/A
        Status                                         : N/A
        CliqueId                                       : N/A
        ClusterUUID                                    : N/A
        Health
            Summary                                    : N/A
            Bandwidth                                  : N/A
            Route Recovery in progress                 : N/A
            Route Unhealthy                            : N/A
            Access Timeout Recovery                    : N/A
            Incorrect Configuration                    : N/A
            Partition Assigned                         : N/A
    Processes
        GPU instance ID                   : N/A
        Compute instance ID               : N/A
        Process ID                        : 5896
            Type                          : G
            Name                          : /usr/bin/gnome-shell
            Used GPU Memory               : 2 MiB
    Capabilities
        EGM                                            : disabled


runtime_status AFTER nvidia-smi 0000:00:02.0: active
runtime_status AFTER nvidia-smi 0000:01:00.0: active
```

## Intel iGPU sysfs

```
$ for c in /sys/class/drm/card*/; do echo "== $c driver: $(basename $(readlink -f $c/device/driver 2>/dev/null))"; done
== /sys/class/drm/card1/ driver: i915
== /sys/class/drm/card1-DP-1/ driver: driver
== /sys/class/drm/card1-eDP-1/ driver: driver
== /sys/class/drm/card1-HDMI-A-1/ driver: driver
== /sys/class/drm/card2/ driver: nvidia
== /sys/class/drm/card2-DP-2/ driver: driver
== /sys/class/drm/card2-HDMI-A-2/ driver: driver

$ ls /sys/class/drm/card*/gt 2>&1 | head -30
gt0

$ for f in /sys/class/drm/card*/gt_cur_freq_mhz /sys/class/drm/card*/gt_min_freq_mhz /sys/class/drm/card*/gt_max_freq_mhz /sys/class/drm/card*/gt/gt0/rc6_residency_ms /sys/class/drm/card*/power/rc6_residency_ms; do [ -r $f ] && echo "$f: $(cat $f)"; done
/sys/class/drm/card1/gt_cur_freq_mhz: 350
/sys/class/drm/card1/gt_min_freq_mhz: 350
/sys/class/drm/card1/gt_max_freq_mhz: 1050
/sys/class/drm/card1/gt/gt0/rc6_residency_ms: 2709166
/sys/class/drm/card1/power/rc6_residency_ms: 2709168

$ ls /sys/class/drm/card*/device/ | head -80
/sys/class/drm/card1-DP-1/device/:
boot_display
card1-DP-1
card1-HDMI-A-1
card1-eDP-1
dev
device
engine
error
gt
gt_RP0_freq_mhz
gt_RP1_freq_mhz
gt_RPn_freq_mhz
gt_act_freq_mhz
gt_boost_freq_mhz
gt_cur_freq_mhz
gt_max_freq_mhz
gt_min_freq_mhz
metrics
power
subsystem
uevent

/sys/class/drm/card1-HDMI-A-1/device/:
boot_display
card1-DP-1
card1-HDMI-A-1
card1-eDP-1
dev
device
engine
error
gt
gt_RP0_freq_mhz
gt_RP1_freq_mhz
gt_RPn_freq_mhz
gt_act_freq_mhz
gt_boost_freq_mhz
gt_cur_freq_mhz
gt_max_freq_mhz
gt_min_freq_mhz
metrics
power
subsystem
uevent

/sys/class/drm/card1-eDP-1/device/:
boot_display
card1-DP-1
card1-HDMI-A-1
card1-eDP-1
dev
device
engine
error
gt
gt_RP0_freq_mhz
gt_RP1_freq_mhz
gt_RPn_freq_mhz
gt_act_freq_mhz
gt_boost_freq_mhz
gt_cur_freq_mhz
gt_max_freq_mhz
gt_min_freq_mhz
metrics
power
subsystem
uevent

/sys/class/drm/card1/device/:
aer
ari_enabled
boot_vga
broken_parity_status
class
config
consistent_dma_mask_bits
consumer:pci:0000:00:1f.3
current_link_speed
current_link_width

```

## RAM

```
$ udevadm info /sys/devices/virtual/dmi/id | grep MEMORY_
E: MEMORY_ARRAY_LOCATION=System Board Or Motherboard
E: MEMORY_ARRAY_MAX_CAPACITY=34359738368
E: MEMORY_DEVICE_0_TOTAL_WIDTH=64
E: MEMORY_DEVICE_0_DATA_WIDTH=64
E: MEMORY_DEVICE_0_SIZE=8589934592
E: MEMORY_DEVICE_0_FORM_FACTOR=SODIMM
E: MEMORY_DEVICE_0_LOCATOR=Bottom-Slot 1 (left)
E: MEMORY_DEVICE_0_BANK_LOCATOR=BANK 0
E: MEMORY_DEVICE_0_TYPE=DDR4
E: MEMORY_DEVICE_0_TYPE_DETAIL=Synchronous
E: MEMORY_DEVICE_0_SPEED_MTS=3200
E: MEMORY_DEVICE_0_MANUFACTURER=SK Hynix
E: MEMORY_DEVICE_0_SERIAL_NUMBER=43C18BEE
E: MEMORY_DEVICE_0_ASSET_TAG=Not Specified
E: MEMORY_DEVICE_0_PART_NUMBER=HMA81GS6DJR8N-XN
E: MEMORY_DEVICE_0_RANK=1
E: MEMORY_DEVICE_0_CONFIGURED_SPEED_MTS=2933
E: MEMORY_DEVICE_0_CONFIGURED_VOLTAGE=1
E: MEMORY_DEVICE_0_MEMORY_TECHNOLOGY=DRAM
E: MEMORY_DEVICE_0_MEMORY_OPERATING_MODE_CAPABILITY=Volatile memory
E: MEMORY_DEVICE_0_FIRMWARE_VERSION=Not Specified
E: MEMORY_DEVICE_0_MODULE_MANUFACTURER_ID=Bank 1, Hex 0xAD
E: MEMORY_DEVICE_0_VOLATILE_SIZE=8589934592
E: MEMORY_DEVICE_1_TOTAL_WIDTH=64
E: MEMORY_DEVICE_1_DATA_WIDTH=64
E: MEMORY_DEVICE_1_SIZE=8589934592
E: MEMORY_DEVICE_1_FORM_FACTOR=SODIMM
E: MEMORY_DEVICE_1_LOCATOR=Bottom-Slot 2 (right)
E: MEMORY_DEVICE_1_BANK_LOCATOR=BANK 2
E: MEMORY_DEVICE_1_TYPE=DDR4
E: MEMORY_DEVICE_1_TYPE_DETAIL=Synchronous
E: MEMORY_DEVICE_1_SPEED_MTS=3200
E: MEMORY_DEVICE_1_MANUFACTURER=SK Hynix
E: MEMORY_DEVICE_1_SERIAL_NUMBER=43C18C77
E: MEMORY_DEVICE_1_ASSET_TAG=Not Specified
E: MEMORY_DEVICE_1_PART_NUMBER=HMA81GS6DJR8N-XN
E: MEMORY_DEVICE_1_RANK=1
E: MEMORY_DEVICE_1_CONFIGURED_SPEED_MTS=2933
E: MEMORY_DEVICE_1_CONFIGURED_VOLTAGE=1
E: MEMORY_DEVICE_1_MEMORY_TECHNOLOGY=DRAM
E: MEMORY_DEVICE_1_MEMORY_OPERATING_MODE_CAPABILITY=Volatile memory
E: MEMORY_DEVICE_1_FIRMWARE_VERSION=Not Specified
E: MEMORY_DEVICE_1_MODULE_MANUFACTURER_ID=Bank 1, Hex 0xAD
E: MEMORY_DEVICE_1_VOLATILE_SIZE=8589934592
E: MEMORY_ARRAY_NUM_DEVICES=2

$ cat /proc/meminfo | head -30
MemTotal:       15617076 kB
MemFree:         6659024 kB
MemAvailable:   11844824 kB
Buffers:          711652 kB
Cached:          5014412 kB
SwapCached:            0 kB
Active:          4421936 kB
Inactive:        2662356 kB
Active(anon):    2050528 kB
Inactive(anon):        0 kB
Active(file):    2371408 kB
Inactive(file):  2662356 kB
Unevictable:      600452 kB
Mlocked:              48 kB
SwapTotal:       4194300 kB
SwapFree:        4194300 kB
Zswap:                 0 kB
Zswapped:              0 kB
Dirty:              9420 kB
Writeback:             0 kB
AnonPages:       1958996 kB
Mapped:           864624 kB
Shmem:            692616 kB
KReclaimable:     494548 kB
Slab:             620356 kB
SReclaimable:     343460 kB
SUnreclaim:       276896 kB
KernelStack:       17024 kB
PageTables:        45500 kB
SecPageTables:      3116 kB

$ cat /proc/pressure/memory /proc/pressure/cpu /proc/pressure/io
some avg10=0.00 avg60=0.00 avg300=0.00 total=15
full avg10=0.00 avg60=0.00 avg300=0.00 total=14
some avg10=0.12 avg60=0.17 avg300=0.19 total=48816396
full avg10=0.00 avg60=0.00 avg300=0.00 total=0
some avg10=0.00 avg60=0.00 avg300=0.00 total=9427325
full avg10=0.00 avg60=0.00 avg300=0.00 total=8152427

$ swapon --show; ls /sys/block | grep zram; cat /sys/module/zswap/parameters/enabled
NAME      TYPE SIZE USED PRIO
/swap.img file   4G   0B   -1
N

```

## Audio

```
$ wpctl status
PipeWire 'pipewire-0' [1.6.2, user@ubuntu, cookie:0]
 └─ Clients:
        33. WirePlumber                         [1.6.2, user@ubuntu, pid:5392]
        38. WirePlumber [export]                [1.6.2, user@ubuntu, pid:5392]
        40. pipewire                            [1.6.2, user@ubuntu, pid:5404]
        68. GNOME Volume Control Media Keys     [1.6.2, user@ubuntu, pid:6055]
        69. gnome-shell                         [1.6.2, user@ubuntu, pid:5896]
        70. GNOME Shell Volume Control          [1.6.2, user@ubuntu, pid:5896]
        71. xdg-desktop-portal                  [1.6.2, user@ubuntu, pid:6379]
        72. gjs                                 [1.6.2, user@ubuntu, pid:12248]
        73. Claude                              [1.6.2, user@ubuntu, pid:17310]
        78. wpctl                               [1.6.2, user@ubuntu, pid:20136]

Audio
 ├─ Devices:
 │      51. TU116 High Definition Audio Controller [alsa]
 │      52. Internes Audio                      [alsa]
 │  
 ├─ Sinks:
 │  *   41. Internes Audio Analoges Stereo      [vol: 0.28]
 │      58. TU116 High Definition Audio Controller Digitales Stereo (HDMI) [vol: 0.40]
 │  
 ├─ Sources:
 │  *   47. Internes Audio Analoges Stereo      [vol: 0.27]
 │  
 ├─ Filters:
 │  
 └─ Streams:

Video
 ├─ Devices:
 │      53. HP Wide Vision HD Camera            [v4l2]
 │      54. HP Wide Vision HD Camera            [v4l2]
 │  
 ├─ Sinks:
 │  
 ├─ Sources:
 │  *   66. HP Wide Vision HD Camera (V4L2)    
 │  
 ├─ Filters:
 │  
 └─ Streams:

Settings
 └─ Default Configured Devices:
         0. Audio/Sink    bluez_output.xx:xx:xx:xx:xx:xx
         1. Audio/Source  alsa_input.pci-0000_00_1f.3.analog-stereo

$ pactl info
bash: Zeile 1: pactl: Kommando nicht gefunden

```

## Network

```
$ nmcli -t device
wlo1:wifi:connected:HomeNet
lo:loopback:connected (externally):lo
xx:xx:xx:xx:xx:xx:bt:disconnected:
eno1:ethernet:unavailable:

$ cat /proc/sys/net/ipv4/ping_group_range
0	2147483647

$ ls /sys/class/net; for i in /sys/class/net/*; do echo "$i: $(cat $i/operstate) type=$(cat $i/type)"; done
eno1
lo
wlo1
/sys/class/net/eno1: down type=1
/sys/class/net/lo: unknown type=772
/sys/class/net/wlo1: up type=1

$ nmcli -t -f ACTIVE,SSID,CHAN,FREQ,RATE,SIGNAL,SECURITY device wifi list --rescan no | grep "^yes"

```

## Look

```
$ gsettings get org.gnome.desktop.background picture-uri
'file:///home/user/.local/share/backgrounds/wallpaper.png'

$ gsettings get org.gnome.desktop.background picture-uri-dark
'file:///home/user/.local/share/backgrounds/wallpaper.png'

$ gsettings get org.gnome.desktop.interface accent-color
'orange'

$ gsettings get org.gnome.desktop.interface color-scheme
'prefer-dark'

$ gsettings get org.gnome.desktop.interface clock-format
'24h'

$ gsettings get org.gnome.desktop.interface enable-animations
true

$ gsettings get org.gnome.shell.world-clocks locations
@av []

```

## Extras (DING, mutter-devkit, toolchain)

```
$ gnome-extensions list
extension-list@tu.berry
drive-menu@gnome-shell-extensions.gcampax.github.com
gsconnect@andyholmes.github.io
opaline-desktop@ali-kenjo.github.io
ding@rastersoft.com
snapd-prompting@canonical.com
snapd-search-provider@canonical.com
tiling-assistant@ubuntu.com
ubuntu-appindicators@ubuntu.com
ubuntu-dock@ubuntu.com
web-search-provider@ubuntu.com

$ ls /usr/libexec | grep -i -E "mutter|devkit"
mutter-backlight-helper
mutter-x11-frames

$ dpkg -S /usr/libexec/mutter-devkit
dpkg-query: Kein Pfad gefunden, der auf Muster /usr/libexec/mutter-devkit passt

$ ls /usr/share/gnome-shell/extensions/
ding@rastersoft.com
snapd-prompting@canonical.com
snapd-search-provider@canonical.com
tiling-assistant@ubuntu.com
ubuntu-appindicators@ubuntu.com
ubuntu-dock@ubuntu.com
web-search-provider@ubuntu.com

$ which cargo rustc node npm tsc pnpm dpkg-buildpackage debuild gettext msgfmt glib-compile-schemas gjs pidstat powertop stress-ng dmidecode vkcube glxgears pipewire pw-cli pw-dump busctl gdbus udevadm xgettext dbus-run-session; true
/home/user/.cargo/bin/cargo
/home/user/.cargo/bin/rustc
/home/user/.nvm/versions/node/v24.19.0/bin/node
/home/user/.nvm/versions/node/v24.19.0/bin/npm
/home/user/.nvm/versions/node/v24.19.0/bin/pnpm
/usr/bin/dpkg-buildpackage
/usr/bin/gettext
/usr/bin/msgfmt
/usr/bin/glib-compile-schemas
/usr/bin/gjs
/usr/bin/pidstat
/usr/sbin/dmidecode
/usr/bin/pipewire
/usr/bin/pw-cli
/usr/bin/pw-dump
/usr/bin/busctl
/usr/bin/gdbus
/usr/bin/udevadm
/usr/bin/xgettext
/usr/bin/dbus-run-session

$ cargo --version; rustc --version; node --version; npm --version
cargo 1.98.0 (797e8a9bc 2026-08-05)
rustc 1.98.0 (88d9e12ae 2026-08-18)
v24.19.0
11.17.0

$ pkg-config --modversion libpipewire-0.3 libspa-0.2 dbus-1 gio-2.0 libadwaita-1 gtk4
Package libadwaita-1 was not found in the pkg-config search path.
Perhaps you should add the directory containing `libadwaita-1.pc'
to the PKG_CONFIG_PATH environment variable
Package 'libadwaita-1' not found
Package 'gtk4' not found

```

## Supplement (added after first pass; LC_ALL=C)

```
$ gdbus call --system --dest org.freedesktop.UPower.PowerProfiles --object-path /org/freedesktop/UPower/PowerProfiles --method org.freedesktop.DBus.Properties.Get org.freedesktop.UPower.PowerProfiles ActiveProfile
(<'performance'>,)

$ for c in /sys/class/drm/card*-*; do echo "$c $(cat $c/status) enabled=$(cat $c/enabled)"; done
/sys/class/drm/card1-DP-1 disconnected enabled=disabled
/sys/class/drm/card1-HDMI-A-1 disconnected enabled=disabled
/sys/class/drm/card1-eDP-1 connected enabled=enabled
/sys/class/drm/card2-DP-2 disconnected enabled=disabled
/sys/class/drm/card2-HDMI-A-2 connected enabled=enabled

$ cd /sys/bus/pci/devices/0000:01:00.0/power && grep . runtime_status runtime_usage runtime_active_kids control
runtime_status:active
runtime_usage:1
runtime_active_kids:0
control:auto

$ nmcli -t -f ACTIVE,SSID,CHAN,FREQ,RATE,SIGNAL,SECURITY device wifi list --rescan no | head -5
yes:HomeNet:36:5180 MHz:1170 Mbit/s:67:WPA2

$ lscpu | head -20
Architecture:                            x86_64
CPU op-mode(s):                          32-bit, 64-bit
Address sizes:                           39 bits physical, 48 bits virtual
Byte Order:                              Little Endian
CPU(s):                                  8
On-line CPU(s) list:                     0-7
Vendor ID:                               GenuineIntel
Model name:                              Intel(R) Core(TM) i5-10300H CPU @ 2.50GHz
CPU family:                              6
Model:                                   165
Thread(s) per core:                      2
Core(s) per socket:                      4
Socket(s):                               1
Stepping:                                2
CPU(s) scaling MHz:                      94%
CPU max MHz:                             4500.0000
CPU min MHz:                             800.0000
BogoMIPS:                                4999.90
Flags:                                   fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush dts acpi mmx fxsr sse sse2 ss ht tm pbe syscall nx pdpe1gb rdtscp lm constant_tsc art arch_perfmon pebs bts rep_good nopl xtopology nonstop_tsc cpuid aperfmperf pni pclmulqdq dtes64 monitor ds_cpl vmx est tm2 ssse3 sdbg fma cx16 xtpr pdcm pcid sse4_1 sse4_2 x2apic movbe popcnt tsc_deadline_timer aes xsave avx f16c rdrand lahf_lm abm 3dnowprefetch cpuid_fault epb ssbd ibrs ibpb stibp ibrs_enhanced tpr_shadow flexpriority ept vpid ept_ad fsgsbase tsc_adjust bmi1 avx2 smep bmi2 erms invpcid mpx rdseed adx smap clflushopt intel_pt xsaveopt xsavec xgetbv1 xsaves dtherm ida arat pln pts hwp hwp_notify hwp_act_window hwp_epp vnmi pku ospke md_clear flush_l1d arch_capabilities
Virtualization:                          VT-x

$ apt-cache search mutter | head -20
gir1.2-mutter-18 - GObject introspection data for Mutter
libmutter-18-0 - window manager library from the Mutter window manager
libmutter-18-dev - Development files for the Mutter window manager
mutter-common - shared files for the Mutter window manager
mutter-common-bin - shared programs for the Mutter window manager
budgie-applications-menu-applet - Stylish Applications Menu for Budgie-Desktop
budgie-backgrounds - Default set of background images for the Budgie Desktop
budgie-desktop-view - Desktop Icons for the Budgie-Desktop
gnome-kiosk - mutter based compositor for kiosks
gnome-ponytail-daemon - Helper daemon for dogtail on Wayland
hyprland - Dynamic tiling Wayland compositor
hyprland-backgrounds - Set of backgrounds packaged with the hyprland Wayland compositor
hyprland-dev - Development files for Hyprland
kylin-wayland-compositor - Kylin window manager
kylin-wayland-compositor-tools - Tools for kylin window manager
libkywc1 - Kylin window manager client libraries
libkywc1-dev - Development files for libkywc
libmutter-test-18 - Test helper library for GNOME's window manager library
mutter - Example window manager using GNOME's window manager library
mutter-18-tests - Tests for GNOME's window manager library

$ apt-cache policy mutter-dev-bin libmutter-dev | head
mutter-dev-bin:
  Installed: (none)
  Candidate: 50.1-0ubuntu2.5
  Version table:
     50.1-0ubuntu2.5 500
        500 http://de.archive.ubuntu.com/ubuntu resolute-updates/universe amd64 Packages
     50.1-0ubuntu2 500
        500 http://de.archive.ubuntu.com/ubuntu resolute/universe amd64 Packages

$ dpkg -l | grep -E "^ii +(libpipewire-0.3-dev|libspa-0.2-dev|libadwaita-1-dev|libgtk-4-dev|libgtk-4-1|libudev-dev|clang|libclang-dev|libdbus-1-dev|build-essential|pkg-config|devscripts|debhelper|dh-cargo|fakeroot|stress-ng|powertop|sysstat|gir1.2-adw|gir1.2-gtk-4|libglib2.0-dev-bin|dmidecode|gir1.2-gnomedesktop|mesa-utils|vulkan-tools|gettext|lintian|git|jq|gh|libadwaita-1-0|gnome-shell|gnome-shell-extension-prefs|xvfb|weston) " | awk "{print \$2, \$3}"
build-essential 12.12ubuntu2.26.04.2
debhelper 13.31ubuntu1
dmidecode 3.6-2ubuntu1
fakeroot 1.37.2-1
gettext 0.23.2-1
gh 2.46.0-4
git 1:2.53.0-1ubuntu1.1
gnome-shell 50.1-0ubuntu1.5
jq 1.8.1-4ubuntu2
libglib2.0-dev-bin 2.88.0-1ubuntu0.1
sysstat 12.7.7-0ubuntu2

$ dpkg -l | grep -E "mutter|libgnome-desktop|gnome-shell" | awk "{print \$2, \$3}"
gir1.2-mutter-18:amd64 50.1-0ubuntu2.5
gnome-shell 50.1-0ubuntu1.5
gnome-shell-common 50.1-0ubuntu1.5
gnome-shell-extension-manager 0.6.5-1
gnome-shell-ubuntu-extensions 50.26.04.8ubuntu
libgnome-desktop-3-20t64:amd64 44.5-1ubuntu1
libgnome-desktop-4-2t64:amd64 44.5-1ubuntu1
libmutter-18-0:amd64 50.1-0ubuntu2.5
mutter-common 50.1-0ubuntu2.5
mutter-common-bin 50.1-0ubuntu2.5
yaru-theme-gnome-shell 26.04.5.1ubuntu

$ gnome-extensions info opaline-desktop@ali-kenjo.github.io | head -8; ls ~/.local/share/gnome-shell/extensions/
opaline-desktop@ali-kenjo.github.io
  Name: Opaline Desktop Integration
  Description: Places Opaline's widget layer on the desktop: above the desktop icons, below windows, on every workspace, hidden from Alt-Tab and the overview. Only does window placement; Opaline itself renders the widgets.
  Path: /usr/share/gnome-shell/extensions/opaline-desktop@ali-kenjo.github.io
  URL: https://github.com/ali-kenjo/opaline
  Version: 2.0
  Enabled: No
  State: INACTIVE
drive-menu@gnome-shell-extensions.gcampax.github.com
extension-list@tu.berry
gsconnect@andyholmes.github.io

$ cat /usr/share/gnome-shell/extensions/ding@rastersoft.com/metadata.json; ls /usr/share/gnome-shell/extensions/ding@rastersoft.com/
{
    "description": "Adds icons to the desktop. Fork of the original Desktop Icons extension, with several enhancements .",
    "name": "Desktop Icons NG (DING)",
    "shell-version": ["46", "47", "48", "49", "50"],
    "uuid": "ding@rastersoft.com",
    "url": "https://gitlab.com/rastersoft/desktop-icons-ng"
}
app
emulateX11WindowType.js
extension.js
gnomeShellOverride.js
metadata.json
prefs.js
visibleArea.js

$ gsettings get org.gnome.mutter experimental-features
['scale-monitor-framebuffer', 'xwayland-native-scaling']

$ git --version; gh --version | head -1; git config --global user.name; git config --global user.email
git version 2.53.0
gh version 2.46.0 (2025-12-13 Ubuntu 2.46.0-4)

$ df -h /home | tail -1; nproc
/dev/nvme0n1p2  468G  169G  275G  39% /
8

```

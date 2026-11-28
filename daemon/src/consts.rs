//! Identity constants. Rename the product here (one edit per component).

pub const PRODUCT: &str = "Deskpulse";
pub const BUS_NAME: &str = "io.github.ali_kenjo.Deskpulse1";
pub const OBJECT_PATH: &str = "/io/github/ali_kenjo/Deskpulse1";
pub const INTERFACE: &str = "io.github.ali_kenjo.Deskpulse1";
pub const API_VERSION: u32 = 1;
/// Directory name below ~/.config, ~/.cache and ~/.local/state.
pub const DIR_NAME: &str = "deskpulse";
/// Group that may read RAPL energy counters after the opt-in.
pub const POWER_GROUP: &str = "deskpulse";
pub const POLKIT_ACTION_POWER: &str = "io.github.ali_kenjo.Deskpulse.power-readings";
pub const POLKIT_ACTION_DMI: &str = "io.github.ali_kenjo.Deskpulse.read-memory";
pub const HELPER_PATH: &str = "/usr/libexec/deskpulse-helper";
pub const UDEV_RULE_PATH: &str = "/etc/udev/rules.d/90-deskpulse-rapl.rules";

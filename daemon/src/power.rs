//! Power state: UPower `OnBattery` and the active power profile.

use zbus::Connection;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PowerState {
    pub on_battery: bool,
    pub profile: Option<String>,
    pub upower_ok: bool,
    pub profiles_ok: bool,
}

async fn get<T>(conn: &Connection, dest: &str, path: &str, iface: &str, name: &str) -> Option<T>
where
    T: TryFrom<zbus::zvariant::OwnedValue>,
{
    let p = zbus::Proxy::new(conn, dest.to_owned(), path.to_owned(), iface.to_owned()).await.ok()?;
    let v: zbus::zvariant::OwnedValue = p.get_property(name).await.ok()?;
    T::try_from(v).ok()
}

pub async fn read(system: &Connection) -> PowerState {
    let mut st = PowerState::default();
    if let Some(b) = get::<bool>(system, "org.freedesktop.UPower", "/org/freedesktop/UPower", "org.freedesktop.UPower", "OnBattery").await {
        st.on_battery = b;
        st.upower_ok = true;
    }
    // Newer UPower exports the profiles API itself; older systems use power-profiles-daemon's own name.
    let a = get::<String>(
        system,
        "org.freedesktop.UPower.PowerProfiles",
        "/org/freedesktop/UPower/PowerProfiles",
        "org.freedesktop.UPower.PowerProfiles",
        "ActiveProfile",
    )
    .await;
    let p = match a {
        Some(p) => Some(p),
        None => get::<String>(system, "net.hadess.PowerProfiles", "/net/hadess/PowerProfiles", "net.hadess.PowerProfiles", "ActiveProfile").await,
    };
    st.profiles_ok = p.is_some();
    st.profile = p;
    st
}

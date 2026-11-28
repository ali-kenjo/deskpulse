//! Developer tool: resident memory cost of NVML (`cargo run --release --example nvml_rss`).
use nvml_wrapper::Nvml;

fn rss() -> String {
    std::fs::read_to_string("/proc/self/status").unwrap().lines().find(|l| l.starts_with("VmRSS")).unwrap().to_string()
}

fn main() {
    println!("start        {}", rss());
    let nvml = Nvml::init().unwrap();
    println!("after init   {}", rss());
    let dev = nvml.device_by_index(0).unwrap();
    let _ = dev.utilization_rates();
    let _ = dev.temperature(nvml_wrapper::enum_wrappers::device::TemperatureSensor::Gpu);
    println!("after query  {}", rss());
    drop(nvml);
    println!("after drop   {}", rss());
    let nvml = Nvml::init().unwrap();
    let _ = nvml.device_by_index(0).unwrap().utilization_rates();
    drop(nvml);
    println!("after 2nd    {}", rss());
}

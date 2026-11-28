//! Developer tool: how long does each NVML query take on this machine? (`cargo run --release --example nvml_timing`)
use nvml_wrapper::enum_wrappers::device::{Clock, TemperatureSensor, TemperatureThreshold};
use nvml_wrapper::Nvml;
use std::time::Instant;

macro_rules! t {
    ($name:expr, $e:expr) => {{
        let t = Instant::now();
        let r = $e;
        println!("{:<28} {:>8.2} ms {}", $name, t.elapsed().as_secs_f64() * 1000.0, if r.is_ok() { "ok" } else { "err" });
        r
    }};
}

fn main() {
    let t0 = Instant::now();
    let nvml = Nvml::init().expect("NVML");
    println!("init {:.2} ms", t0.elapsed().as_secs_f64() * 1000.0);
    let dev = nvml.device_by_index(0).expect("device");
    for round in 0..2 {
        println!("-- round {round}");
        let _ = t!("name", dev.name());
        let _ = t!("utilization_rates", dev.utilization_rates());
        let _ = t!("encoder_utilization", dev.encoder_utilization());
        let _ = t!("decoder_utilization", dev.decoder_utilization());
        let _ = t!("temperature", dev.temperature(TemperatureSensor::Gpu));
        let _ = t!("temp slowdown", dev.temperature_threshold(TemperatureThreshold::Slowdown));
        let _ = t!("temp shutdown", dev.temperature_threshold(TemperatureThreshold::Shutdown));
        let _ = t!("memory_info", dev.memory_info());
        let _ = t!("clock gfx", dev.clock_info(Clock::Graphics));
        let _ = t!("clock gfx max", dev.max_clock_info(Clock::Graphics));
        let _ = t!("clock mem", dev.clock_info(Clock::Memory));
        let _ = t!("clock mem max", dev.max_clock_info(Clock::Memory));
        let _ = t!("performance_state", dev.performance_state());
        let _ = t!("throttle_reasons", dev.current_throttle_reasons());
        let _ = t!("power_usage", dev.power_usage());
        let _ = t!("power_limit", dev.enforced_power_limit());
        let _ = t!("fan_speed", dev.fan_speed(0));
        let _ = t!("pcie gen", dev.current_pcie_link_gen());
        let _ = t!("pcie width", dev.current_pcie_link_width());
    }
}

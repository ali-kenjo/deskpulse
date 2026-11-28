//! Developer tool: cost of one transient compact poll (init, five queries, shutdown).
use nvml_wrapper::enum_wrappers::device::{Clock, TemperatureSensor};
use nvml_wrapper::Nvml;
use std::time::Instant;

fn main() {
    for round in 0..5 {
        let t0 = Instant::now();
        let nvml = Nvml::init().unwrap();
        let t_init = t0.elapsed();
        let dev = nvml.device_by_index(0).unwrap();
        let t1 = Instant::now();
        let _ = dev.utilization_rates();
        let _ = dev.temperature(TemperatureSensor::Gpu);
        let _ = dev.memory_info();
        let t_q = t1.elapsed();
        let t2 = Instant::now();
        let _ = dev.clock_info(Clock::Graphics);
        let _ = dev.performance_state();
        let t_c = t2.elapsed();
        let t3 = Instant::now();
        drop(nvml);
        println!("round {round}: init {:.1} ms, util+temp+mem {:.1} ms, clock+pstate {:.1} ms, shutdown {:.1} ms", t_init.as_secs_f64() * 1e3, t_q.as_secs_f64() * 1e3, t_c.as_secs_f64() * 1e3, t3.elapsed().as_secs_f64() * 1e3);
    }
}

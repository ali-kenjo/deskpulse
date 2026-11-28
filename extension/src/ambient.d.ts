/** Minimal typing for GWeather (no @girs package is installed; it is optional at runtime). */
declare module 'gi://GWeather?version=4.0' {
    interface GWeatherTimezone {
        get_tzid(): string;
    }
    interface GWeatherLocation {
        get_city_name(): string;
        get_timezone(): GWeatherTimezone | null;
    }
    const GWeather: {
        Location: {
            deserialize(v: unknown): GWeatherLocation | null;
        };
    };
    export default GWeather;
}

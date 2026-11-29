/** Pure helper for condensing raw /proc/cpuinfo model names for compact cards (zero GI imports). */

/**
 * Strip trademark noise, redundant clock/core suffixes and extra spaces while preserving the
 * recognizable CPU model name (e.g. "Intel(R) Core(TM) i5-10300H CPU @ 2.50GHz" → "Intel Core i5-10300H").
 */
export function shortCpuModel(raw: string | null | undefined): string {
    if (!raw) return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';
    const cleaned = trimmed
        .replace(/\((?:R|TM|C)\)/gi, '')
        .replace(/\s+CPU\s*@.*$/i, '')
        .replace(/\s+@\s*\d+(?:\.\d+)?\s*[MG]Hz\b.*$/i, '')
        .replace(/\s+\d+-Core\s+Processor\b.*$/i, '')
        .replace(/\s+w\/\s*Radeon\b.*$/i, '')
        .replace(/\s+with\s+Radeon\b.*$/i, '')
        .replace(/\s+Processor$/i, '')
        .replace(/\s+CPU$/i, '')
        .replace(/\s+/g, ' ')
        .trim();
    return cleaned || trimmed;
}

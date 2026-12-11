"""
parser.py - Ultra-Tolerant Telemetry String Ingestion & Diagnostics Engine
==========================================================================
Handles robust, multi-variant parsing of SESS (Solar Energy Storage System) telemetry frames from:
  1. ESP32 USB Serial Monitor / Bluetooth SPP
  2. ESP32 MQTT Payloads (plain text, key-value, or JSON)
  3. Manual copy-pasted serial strings

Supported Formats:
  - Standard ASCII: T:25.30C H:60.10% P:1013hPa Lux:450 Vbat:12.10V I:120.50mA SoC:85% [ALL SENSORS LIVE]
  - Space-tolerant: T: 25.3C  H: 60.1%  P: 1013  Lux: 450  Vbat: 12.10V  I: 120.5mA  SoC: 85%
  - Key-variant:    Temp:25.3 Hum:60.1 Pres:1013 L:450 V:12.10 Current:120.5 Bat:85%
  - Offline sensors: T:0.00C H:0.00% P:0hPa Lux:0 Vbat:0.00V I:0.00mA SoC:0% [INA219(disconnected)...]
  - JSON strings:   {"temperature": 25.3, "vbat": 12.1, "current": 120.5, "soc": 85}
"""

import re
import json
import time
from dataclasses import dataclass, asdict
from typing import Optional, Dict, Any, Tuple, List


@dataclass
class TelemetryRecord:
    """Structured representation of a single SESS telemetry frame."""
    timestamp: float           # Unix timestamp (seconds)
    time_str: str              # Formatted HH:MM:SS
    temperature: float         # Ambient Temperature (°C)
    humidity: float            # Relative Humidity (%)
    pressure: float            # Atmospheric Pressure (hPa)
    lux: float                 # Light Intensity (Lux)
    voltage: float             # Battery Pack Voltage (V)
    current_ma: float          # Pack Current (mA, positive=discharge, negative=charge)
    soc: float                 # State of Charge reported by ESP32 (%)
    power_w: float             # Instantaneous Electrical Power (Watts, V * I)
    current_direction: str     # "Discharging" | "Charging" | "Idle"
    raw_payload: str           # Original raw line for audit log
    battery_temp: Optional[float] = None     # DS18B20 pack surface temperature (°C)
    status_tags: str = "[ALL SENSORS LIVE]"  # Hardware sensor status tags
    is_valid: bool = True      # Physical sanity check flag
    diagnostic_notes: str = "" # Explanatory notes about missing fields or boundary warnings

    def to_dict(self) -> Dict[str, Any]:
        """Convert record to Python dictionary with both voltage and vbat keys."""
        d = asdict(self)
        d["vbat"] = self.voltage
        return d


# Known aliases for various naming conventions
METRIC_ALIASES: Dict[str, List[str]] = {
    "voltage": ["vbat", "v", "volt", "voltage", "v_pack", "vcell", "v_bat"],
    "current": ["i", "current", "curr", "i_ma", "current_ma", "amps", "ma", "currentma"],
    "soc": ["soc", "charge", "bat", "battery", "percent", "soc%"],
    "temp": ["t", "temp", "temperature", "celsius", "c"],
    "battery_temp": ["tbat", "t_bat", "bat_temp", "battery_temp", "ds18b20_temp"],
    "hum": ["h", "hum", "humidity", "rh"],
    "pres": ["p", "pres", "pressure", "baro", "hpa"],
    "lux": ["lux", "l", "light", "solar"],
}


def parse_sensor_payload_detailed(line: str) -> Tuple[Optional[TelemetryRecord], str, Dict[str, Any]]:
    """
    Parses an incoming telemetry string with multi-stage tolerance and returns
    a tuple of (TelemetryRecord or None, diagnostic_summary, field_dictionary).
    """
    if not line or not isinstance(line, str):
        return None, "Empty payload string received.", {}

    clean_line = line.strip()
    if not clean_line:
        return None, "Empty whitespace payload received.", {}

    # 1. Extract optional bracketed status tags: e.g. [INA219(disconnected) ...]
    #    and inline sensor error tags: e.g. INA219:NOT_CONNECTED, BME280:READ_ERROR
    inline_err_matches = re.findall(r"\b([A-Za-z0-9_]+)\s*:\s*(NOT_CONNECTED|READ_ERROR)\b", clean_line, re.IGNORECASE)
    status_tags = "[ALL SENSORS LIVE]"
    tags_match = re.search(r"\[(.*?)\]", clean_line)
    if tags_match:
        status_tags = f"[{tags_match.group(1).strip()}]"
        # Temporarily strip tag for cleaner number extraction
        line_no_tags = clean_line[:tags_match.start()] + clean_line[tags_match.end():]
    else:
        line_no_tags = clean_line
        if inline_err_matches:
            status_tags = "[" + ", ".join(f"{s}:{err.upper()}" for s, err in inline_err_matches) + "]"

    # Strip inline error tokens so they don't interfere with numeric regex matching
    line_no_tags = re.sub(r"\b[A-Za-z0-9_]+\s*:\s*(?:NOT_CONNECTED|READ_ERROR)\b", " ", line_no_tags, flags=re.IGNORECASE)

    extracted_raw: Dict[str, float] = {}
    stage_used = "Regex / Token"

    # Stage A: Try JSON decoding
    if (line_no_tags.strip().startswith("{") and line_no_tags.strip().endswith("}")) or ("{" in line_no_tags and "}" in line_no_tags):
        try:
            start_idx = line_no_tags.find("{")
            end_idx = line_no_tags.rfind("}") + 1
            json_str = line_no_tags[start_idx:end_idx]
            parsed_json = json.loads(json_str)
            if isinstance(parsed_json, dict):
                for k, v in parsed_json.items():
                    try:
                        clean_val = float(re.sub(r"[^\d.\-+]", "", str(v)))
                        extracted_raw[k.lower().strip()] = clean_val
                    except Exception:
                        pass
                stage_used = "JSON"
        except Exception:
            pass

    # Stage B: Flexible Token extraction (handles space after colons and varied delimiters)
    if not extracted_raw:
        # Match tokens like: T: 25.3C or Vbat:12.10V or I=-12.5mA
        token_matches = re.findall(r"([A-Za-z_]+)\s*[:=]\s*([-+]?\d*\.?\d+)", line_no_tags)
        for key, val in token_matches:
            try:
                extracted_raw[key.lower().strip()] = float(val)
            except ValueError:
                pass
        if token_matches:
            stage_used = "Token Scanner"

    # Stage C: Fallback to direct key search if colons were missing or strange spacing occurred
    if not extracted_raw:
        for metric, aliases in METRIC_ALIASES.items():
            for alias in aliases:
                m = re.search(rf"\b{alias}\b\s*[:=\s]\s*([-+]?\d*\.?\d+)", line_no_tags, re.IGNORECASE)
                if m:
                    try:
                        extracted_raw[alias.lower()] = float(m.group(1))
                        break
                    except ValueError:
                        pass
        if extracted_raw:
            stage_used = "Fuzzy Alias Match"

    if not extracted_raw and not inline_err_matches:
        return (
            None,
            f"Failed: No recognizable sensor tokens (e.g. Vbat:, I:, T:, SoC:) found in: '{clean_line[:60]}...'",
            {},
        )

    # Map extracted raw keys to standard canonical metrics
    canonical: Dict[str, float] = {}
    missing_fields: List[str] = []

    for metric, aliases in METRIC_ALIASES.items():
        found = False
        for alias in aliases:
            if alias in extracted_raw:
                canonical[metric] = extracted_raw[alias]
                found = True
                break
        if not found:
            missing_fields.append(metric)

    # Minimum contract requirement: We need at least voltage/current, >=2 metrics, or explicit sensor error tags
    if "voltage" not in canonical and "current" not in canonical and len(canonical) < 2 and not inline_err_matches:
        return (
            None,
            f"Failed: Found {list(extracted_raw.keys())}, but missing primary battery metrics (Voltage/Current).",
            extracted_raw,
        )

    # Defaults for optional / missing metrics
    voltage = canonical.get("voltage", 0.00)
    current_ma = canonical.get("current", 0.00)
    soc = canonical.get("soc", 0.0)
    temp = canonical.get("temp", 25.0)
    battery_temp = canonical.get("battery_temp", None)
    humidity = canonical.get("hum", 50.0)
    pressure = canonical.get("pres", 1013.0)
    lux = canonical.get("lux", 450.0)

    # Derive Power (Watts)
    power_w = abs(voltage * (current_ma / 1000.0))

    # Flow direction
    if current_ma > 15.0:
        current_direction = "Discharging"
    elif current_ma < -15.0:
        current_direction = "Charging"
    else:
        current_direction = "Idle"

    # Physical sanity checks & diagnostic notes
    notes = []
    is_valid = True

    if voltage < 0.05:
        notes.append("Voltage is ~0.00V (INA219 disconnected or battery unattached)")
    elif voltage < 2.80:
        notes.append(f"Critically low voltage {voltage:.2f}V")
    elif voltage > 14.50:
        notes.append(f"Abnormally high pack voltage: {voltage:.2f}V")

    optional_missing = [m for m in missing_fields if m != "battery_temp"]
    if optional_missing:
        notes.append(f"Defaulted missing fields: {', '.join(optional_missing)}")

    diagnostic_summary = f"[PARSED] via {stage_used} (V={voltage:.2f}V, I={current_ma:.1f}mA, SoC={soc:.0f}%)"
    if notes:
        diagnostic_summary += f" - Note: {'; '.join(notes)}"


    now = time.time()
    time_str = time.strftime("%H:%M:%S", time.localtime(now))

    record = TelemetryRecord(
        timestamp=now,
        time_str=time_str,
        temperature=round(temp, 2),
        humidity=round(humidity, 1),
        pressure=round(pressure, 1),
        lux=round(lux, 1),
        voltage=round(voltage, 2),
        current_ma=round(current_ma, 1),
        soc=round(max(0.0, min(100.0, soc)), 1),
        power_w=round(power_w, 3),
        current_direction=current_direction,
        raw_payload=clean_line,
        battery_temp=round(battery_temp, 2) if battery_temp is not None else None,
        status_tags=status_tags,
        is_valid=is_valid,
        diagnostic_notes="; ".join(notes),
    )

    return record, diagnostic_summary, canonical


def parse_sensor_payload(line: str) -> Optional[TelemetryRecord]:
    """
    Backward-compatible wrapper returning the TelemetryRecord or None.
    """
    rec, _, _ = parse_sensor_payload_detailed(line)
    return rec

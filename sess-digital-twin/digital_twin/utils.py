"""
utils.py - Battery Physics Helpers & Unit Formatters
===================================================
Common mathematical routines, Peukert runtime estimation,
and formatting utilities for academic reporting.
"""

from typing import Optional, Tuple


def calculate_runtime_hours(
    soc_pct: float,
    current_ma: float,
    nominal_capacity_mah: float = 2200.0,
    soh_pct: float = 100.0,
    peukert_exponent: float = 1.05
) -> Optional[float]:
    """
    Estimates remaining discharge runtime in hours.
    
    Formula:
      Effective Capacity = Nominal Capacity * (SoH / 100) * (SoC / 100)
      Runtime = Effective Capacity / (Current ^ Peukert_k)
      
    Returns:
      Runtime in hours if discharging (I > 15mA),
      Negative value representing charge time to full if charging (I < -15mA),
      None if idle or current is near zero.
    """
    if abs(current_ma) < 1.0:
        return None

    # Available capacity taking aging (SoH) into account
    current_health_ratio = max(0.2, min(1.0, soh_pct / 100.0))
    effective_total_mah = nominal_capacity_mah * current_health_ratio
    
    if current_ma > 0:  # Discharging
        available_mah = effective_total_mah * (soc_pct / 100.0)
        # Simplified Peukert effect adjustment for moderate C-rates
        adj_current = current_ma ** peukert_exponent / (100.0 ** (peukert_exponent - 1.0))
        hours = available_mah / max(0.5, adj_current)
        return hours
    else:  # Charging (negative mA)
        remaining_to_charge_mah = effective_total_mah * ((100.0 - soc_pct) / 100.0)
        charge_rate_ma = abs(current_ma)
        # Charging efficiency factor ~90%
        hours = (remaining_to_charge_mah / max(0.5, charge_rate_ma)) / 0.90
        return -hours  # Negative indicates charging time to 100%


def format_duration(hours: Optional[float]) -> str:
    """
    Converts decimal hours to an exact human-readable duration (e.g. '112h 15m', '42m', 'Full 2h 08m').
    """
    if hours is None:
        return "Idle (0 mA)"

    is_charging = hours < 0
    abs_hours = abs(hours)

    total_seconds = round(abs_hours * 3600)
    if total_seconds < 60:
        duration_str = f"{total_seconds}s"
    else:
        total_minutes = round(abs_hours * 60)
        h = total_minutes // 60
        m = total_minutes % 60
        if h > 0:
            duration_str = f"{h}h {m:02d}m"
        else:
            duration_str = f"{m}m"

    if is_charging:
        return f"Full {duration_str}"
    return duration_str


def format_power(watts: float) -> str:
    """Formats power with appropriate scale (mW or W)."""
    if watts < 1.0:
        return f"{watts * 1000.0:.0f} mW"
    return f"{watts:.2f} W"

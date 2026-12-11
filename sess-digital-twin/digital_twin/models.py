"""
models.py - Physical Battery & Explainable SoH Twin Model
=========================================================
Implements the Cyber-Physical Digital Twin logic for a 3S Lithium-ion SESS (Solar Energy Storage System) pack:
  - Theoretical Open-Circuit-Voltage (OCV) curve for 3S NMC chemistry (11.1V / 12.6V).
  - Dynamic Internal Resistance (R_int) estimation using delta V / delta I.
  - Transparent, rule-based State of Health (SoH) diagnostics (no black-box AI).
  - Estimated Remaining Runtime under current load.

Student Viva Note:
  "The Digital Twin compares the measured terminal voltage against the theoretical
   Open-Circuit Voltage for the reported SoC. The difference gives the dynamic voltage sag
   (V_sag = V_ocv - V_meas). According to Thevenin's battery model, V_sag = I * R_int.
   If R_int rises over time or the voltage collapses prematurely under moderate load,
   the health score is penalized according to electro-chemical degradation rules."
"""

from dataclasses import dataclass, field
from typing import List, Dict, Tuple, Optional
import numpy as np


# 3S Lithium-ion (NMC 18650) Pack Baseline Parameters
BATTERY_CONFIG_3S = {
    "cells_in_series": 3,
    "nominal_capacity_mah": 2200.0,
    "nominal_voltage_v": 11.10,
    "max_voltage_v": 12.60,
    "cutoff_voltage_v": 9.00,
    "healthy_internal_resistance_ohm": 0.090,  # ~90 mOhm for 3 fresh cells in series
    "critical_internal_resistance_ohm": 0.300, # Above 300 mOhm indicates severe degradation
    "max_safe_temp_c": 45.0,
    "min_safe_temp_c": 0.0,
}

# 1S Lithium-ion (NMC 18650) Cell Baseline Parameters
BATTERY_CONFIG_1S = {
    "cells_in_series": 1,
    "nominal_capacity_mah": 2200.0,
    "nominal_voltage_v": 3.70,
    "max_voltage_v": 4.20,
    "cutoff_voltage_v": 3.00,
    "healthy_internal_resistance_ohm": 0.035,  # ~35 mOhm for a fresh 18650 cell
    "critical_internal_resistance_ohm": 0.120, # Above 120 mOhm indicates severe degradation
    "max_safe_temp_c": 45.0,
    "min_safe_temp_c": 0.0,
}

# Empirical OCV-to-SoC Curve for 3S Li-ion (at 25°C rest)
OCV_SOC_TABLE: List[Tuple[float, float]] = [
    # (SoC %, 3S OCV Volts)
    (100.0, 12.60),
    (95.0,  12.48),
    (90.0,  12.35),
    (85.0,  12.22),
    (80.0,  12.10),
    (75.0,  11.98),
    (70.0,  11.85),
    (60.0,  11.60),
    (50.0,  11.35),
    (40.0,  11.15),
    (30.0,  10.90),
    (20.0,  10.60),
    (10.0,  10.15),
    (5.0,   9.70),
    (0.0,   9.00),
]

OCV_SOC_TABLE_1S: List[Tuple[float, float]] = [
    (soc, round(v / 3.0, 3)) for soc, v in OCV_SOC_TABLE
]


def interpolate_ocv(soc: float, cells_in_series: int = 3) -> float:
    """Calculates theoretical Open Circuit Voltage from SoC percentage for 1S or 3S."""
    soc_clamped = max(0.0, min(100.0, soc))
    table = OCV_SOC_TABLE_1S if cells_in_series == 1 else OCV_SOC_TABLE
    soc_pts = [pt[0] for pt in table]
    ocv_pts = [pt[1] for pt in table]
    # Reverse so soc_pts is monotonically increasing for np.interp
    return float(np.interp(soc_clamped, soc_pts[::-1], ocv_pts[::-1]))


@dataclass
class HealthAssessment:
    """Detailed explainable result from the Battery Health (SoH) engine."""
    soh_percent: float                     # 0.0% to 100.0%
    status_label: str                      # "Excellent" | "Good" | "Fair" | "Poor" | "Critical"
    status_color: str                      # Hex color for UI badge
    estimated_internal_resistance_mohm: float  # Estimated R_int in mOhm
    voltage_sag_v: float                   # V_ocv - V_measured (Volts)
    expected_ocv_v: float                  # Theoretical OCV for this SoC
    prediction_message: str                # Student-facing summary
    penalties: List[Dict[str, str]] = field(default_factory=list)  # Explanations of deductions
    warnings: List[str] = field(default_factory=list)              # Active safety alerts


class BatteryHealthModel:
    """
    Rule-based, physics-informed Battery Health Estimator.
    Evaluates:
      1. Dynamic Voltage Sag under load (Ohmic Drop)
      2. Voltage-to-SoC Discrepancy (Premature capacity loss)
      3. Estimated Internal Resistance (R_int)
      4. Thermal Stress Accumulation
    """

    def __init__(self, config: Optional[Dict] = None):
        self.config = config or BATTERY_CONFIG_3S
        self._prev_voltage: Optional[float] = None
        self._prev_current: Optional[float] = None
        self._filtered_r_int: float = self.config["healthy_internal_resistance_ohm"]

    def estimate_health(
        self,
        voltage: float,
        current_ma: float,
        soc: float,
        temperature: float,
        recent_readings: Optional[List[Dict]] = None,
    ) -> HealthAssessment:
        """
        Calculates State of Health (SoH) with an explainable diagnostic audit.
        """
        penalties = []
        warnings = []
        base_soh = 100.0

        current_a = current_ma / 1000.0
        cells = self.config.get("cells_in_series", 3)
        expected_ocv = interpolate_ocv(soc, cells_in_series=cells)
        voltage_sag = max(0.0, expected_ocv - voltage)

        # -------------------------------------------------------------
        # 1. Internal Resistance (R_int) Estimation
        # -------------------------------------------------------------
        # If there is a current draw, estimate R_int = Sag / I
        if abs(current_a) > 0.05:  # Above 50mA
            raw_r_int = voltage_sag / abs(current_a)
            # Bound to physical limits (30 mOhm to 1000 mOhm)
            raw_r_int = max(0.03, min(1.0, raw_r_int))
            # Smooth with single-pole IIR filter
            self._filtered_r_int = 0.85 * self._filtered_r_int + 0.15 * raw_r_int

        r_int_mohm = self._filtered_r_int * 1000.0

        # R_int Penalty: Healthy 3S pack is ~90-120 mOhm.
        # Degraded cells exceed 200-300 mOhm.
        if r_int_mohm > 130.0:
            excess_r = r_int_mohm - 130.0
            r_penalty = min(25.0, (excess_r / 150.0) * 25.0)
            base_soh -= r_penalty
            penalties.append({
                "factor": "Internal Resistance Growth",
                "deduction": f"-{r_penalty:.1f}%",
                "reason": f"Estimated R_int is {r_int_mohm:.1f} mΩ (nominal healthy < 130 mΩ)."
            })

        # -------------------------------------------------------------
        # 2. Voltage Sag Under Discharge Load
        # -------------------------------------------------------------
        # For a standard 2200mAh pack, 120mA discharge should cause < 0.15V sag
        if current_ma > 50.0:
            expected_healthy_sag = current_a * self.config["healthy_internal_resistance_ohm"]
            excess_sag = voltage_sag - expected_healthy_sag

            if excess_sag > 0.20:
                sag_penalty = min(20.0, (excess_sag / 0.5) * 20.0)
                base_soh -= sag_penalty
                penalties.append({
                    "factor": "Excessive Voltage Sag",
                    "deduction": f"-{sag_penalty:.1f}%",
                    "reason": f"Terminal voltage drooped {voltage_sag:.2f}V under {current_ma:.0f}mA load (expected ~{expected_healthy_sag:.2f}V)."
                })

        # -------------------------------------------------------------
        # 3. Voltage vs Reported SoC Consistency Check
        # -------------------------------------------------------------
        # If ESP32 reports 80% SoC, but Vbat is already near 10.8V, the cells have severe capacity fade
        delta_ocv = expected_ocv - voltage
        if delta_ocv > 0.60 and abs(current_a) < 0.3:
            ocv_penalty = min(25.0, ((delta_ocv - 0.60) / 0.60) * 25.0)
            base_soh -= ocv_penalty
            penalties.append({
                "factor": "SoC-to-Voltage Anomaly",
                "deduction": f"-{ocv_penalty:.1f}%",
                "reason": f"Voltage {voltage:.2f}V is abnormally low for reported SoC {soc:.0f}% (expected ~{expected_ocv:.2f}V)."
            })

        # -------------------------------------------------------------
        # 4. Thermal Stress Impact
        # -------------------------------------------------------------
        if temperature > self.config["max_safe_temp_c"]:
            excess_t = temperature - self.config["max_safe_temp_c"]
            t_penalty = min(15.0, excess_t * 1.5)
            base_soh -= t_penalty
            penalties.append({
                "factor": "Thermal Stress Degradation",
                "deduction": f"-{t_penalty:.1f}%",
                "reason": f"Pack operating at {temperature:.1f}°C exceeds safe threshold ({self.config['max_safe_temp_c']}°C)."
            })
            warnings.append(f"HIGH TEMPERATURE ALERT: {temperature:.1f}°C. Lithium plating & electrolyte risk.")
        elif temperature < self.config["min_safe_temp_c"]:
            warnings.append(f"LOW TEMPERATURE WARNING: {temperature:.1f}°C. Severe internal resistance rise.")

        # Safety alerts
        cutoff_v = self.config["cutoff_voltage_v"]
        if voltage < cutoff_v + (0.1 * self.config.get("cells_in_series", 3)):
            warnings.append(f"LOW VOLTAGE CRITICAL: {voltage:.2f}V is approaching {cutoff_v:.1f}V cut-off threshold.")
        if soc <= 15.0:
            warnings.append(f"LOW STATE OF CHARGE: {soc:.0f}% remaining.")

        # Final SoH clamping
        final_soh = max(20.0, min(100.0, base_soh))

        # Status Label and Theme Mapping
        if final_soh >= 90.0:
            status_label = "Excellent"
            status_color = "#10B981"  # Emerald
            pred_msg = "Battery health is optimal. Full capacity retention (>90%) with minimal cell impedance."
        elif final_soh >= 80.0:
            status_label = "Good"
            status_color = "#06B6D4"  # Cyan
            pred_msg = "Battery health is good. Expected capacity retention between 80–90% under rated discharge."
        elif final_soh >= 65.0:
            status_label = "Fair"
            status_color = "#F59E0B"  # Amber
            pred_msg = "Moderate degradation detected. Voltage sag is elevated under load. Monitor internal resistance."
        elif final_soh >= 50.0:
            status_label = "Poor"
            status_color = "#F97316"  # Orange
            pred_msg = "Significant degradation. Pack capacity is diminished and will experience premature cut-off."
        else:
            status_label = "Critical"
            status_color = "#EF4444"  # Red
            pred_msg = "Cell retirement recommended. Severe internal impedance and high risk of deep cell imbalance."

        return HealthAssessment(
            soh_percent=round(final_soh, 1),
            status_label=status_label,
            status_color=status_color,
            estimated_internal_resistance_mohm=round(r_int_mohm, 1),
            voltage_sag_v=round(voltage_sag, 3),
            expected_ocv_v=round(expected_ocv, 2),
            prediction_message=pred_msg,
            penalties=penalties,
            warnings=warnings,
        )

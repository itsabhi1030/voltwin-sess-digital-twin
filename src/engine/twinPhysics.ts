/**
 * twinPhysics.ts - Client-Side Cyber-Physical Digital Twin Engine
 * Implements identical mathematical models as the Python backend:
 *   - Thevenin Equivalent Circuit (ECM) for 3S Li-ion NMC pack
 *   - Dynamic OCV lookup and voltage sag (V_sag = I * R_int)
 *   - Explainable State of Health (SoH) diagnostics
 *   - Telemetry frame parser with dual-pass regex
 */

import { TelemetryRecord, HealthAssessment, DegradationPenalty, SimulationProfile } from '../types';

// 3S NMC 18650 Pack Characteristics
export const PACK_CONFIG = {
  cellsInSeries: 3,
  nominalCapacityMah: 2200,
  nominalVoltageV: 11.1,
  maxVoltageV: 12.6,
  cutoffVoltageV: 9.0,
  healthyInternalResistanceOhm: 0.090, // 90 mOhm baseline
  criticalInternalResistanceOhm: 0.300,
  maxSafeTempC: 45.0,
  minSafeTempC: 0.0,
};

// Empirical OCV vs SoC Curve for 3S Li-ion (at 25°C rest)
export const OCV_SOC_TABLE: [number, number][] = [
  [100.0, 12.60],
  [95.0,  12.48],
  [90.0,  12.35],
  [85.0,  12.22],
  [80.0,  12.10],
  [75.0,  11.98],
  [70.0,  11.85],
  [60.0,  11.60],
  [50.0,  11.35],
  [40.0,  11.15],
  [30.0,  10.90],
  [20.0,  10.60],
  [10.0,  10.15],
  [5.0,   9.70],
  [0.0,   9.00],
];

/**
 * Linear interpolation to calculate theoretical 3S Open Circuit Voltage from SoC
 */
export function interpolateOcv(soc: number): number {
  const clampedSoc = Math.max(0, Math.min(100, soc));
  for (let i = 0; i < OCV_SOC_TABLE.length - 1; i++) {
    const [socA, ocvA] = OCV_SOC_TABLE[i];
    const [socB, ocvB] = OCV_SOC_TABLE[i + 1];
    if (clampedSoc <= socA && clampedSoc >= socB) {
      const ratio = (clampedSoc - socB) / (socA - socB);
      return ocvB + ratio * (ocvA - ocvB);
    }
  }
  return 9.00;
}

/**
 * Regular expression matching the standard ESP32 telemetry string:
 * T:25.3C H:60.1% P:1013hPa Lux:450 Vbat:12.10V I:120.5mA SoC:85%
 */
const TELEMETRY_REGEX = /T:([-+]?\d*\.?\d+)C\s+H:([-+]?\d*\.?\d+)%\s+P:([-+]?\d*\.?\d+)hPa\s+Lux:([-+]?\d*\.?\d+)\s+Vbat:([-+]?\d*\.?\d+)V\s+I:([-+]?\d*\.?\d+)mA\s+SoC:([-+]?\d*\.?\d+)%/i;

/**
 * Dual-pass frame parser
 */
export function parseTelemetryString(line: string): TelemetryRecord | null {
  if (!line || typeof line !== 'string') return null;
  const clean = line.trim();

  let temp = 0;
  let hum = 0;
  let pres = 0;
  let lux = 0;
  let vbat = 0;
  let currentMa = 0;
  let soc = 0;
  let parsed = false;

  const match = clean.match(TELEMETRY_REGEX);
  if (match) {
    temp = parseFloat(match[1]);
    hum = parseFloat(match[2]);
    pres = parseFloat(match[3]);
    lux = parseFloat(match[4]);
    vbat = parseFloat(match[5]);
    currentMa = parseFloat(match[6]);
    soc = parseFloat(match[7]);
    parsed = true;
  } else {
    // Fallback: token scanner
    const tokens = clean.match(/([a-zA-Z]+):([-+]?\d*\.?\d+)/g);
    if (tokens && tokens.length >= 7) {
      const map: Record<string, number> = {};
      tokens.forEach((t) => {
        const parts = t.split(':');
        if (parts.length === 2) {
          map[parts[0].toLowerCase()] = parseFloat(parts[1]);
        }
      });
      if (
        map.t !== undefined &&
        map.h !== undefined &&
        map.p !== undefined &&
        map.lux !== undefined &&
        map.vbat !== undefined &&
        map.i !== undefined &&
        map.soc !== undefined
      ) {
        temp = map.t;
        hum = map.h;
        pres = map.p;
        lux = map.lux;
        vbat = map.vbat;
        currentMa = map.i;
        soc = map.soc;
        parsed = true;
      }
    }
  }

  if (!parsed) return null;

  const powerW = Math.abs(vbat * (currentMa / 1000.0));
  let direction: 'Discharging' | 'Charging' | 'Idle' = 'Idle';
  if (currentMa > 15) direction = 'Discharging';
  else if (currentMa < -15) direction = 'Charging';

  const now = new Date();
  const timeStr = now.toTimeString().split(' ')[0];

  const isValid = vbat >= 7.0 && vbat <= 14.0 && soc >= 0 && soc <= 100;

  return {
    id: `${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    timestamp: Date.now(),
    timeStr,
    temperature: Math.round(temp * 10) / 10,
    humidity: Math.round(hum * 10) / 10,
    pressure: Math.round(pres * 10) / 10,
    lux: Math.round(lux),
    voltage: Math.round(vbat * 100) / 100,
    currentMa: Math.round(currentMa * 10) / 10,
    soc: Math.round(Math.max(0, Math.min(100, soc))),
    powerW: Math.round(powerW * 1000) / 1000,
    currentDirection: direction,
    rawPayload: clean,
    isValid,
  };
}

/**
 * Explainable Battery Health (SoH) Assessment Engine
 */
export function evaluateBatteryHealth(
  voltage: number,
  currentMa: number,
  soc: number,
  temperature: number,
  customRIntMohm?: number
): HealthAssessment {
  let baseSoh = 100.0;
  const penalties: DegradationPenalty[] = [];
  const warnings: string[] = [];

  const expectedOcv = interpolateOcv(soc);
  const voltageSag = Math.max(0, expectedOcv - voltage);
  const currentA = currentMa / 1000.0;

  // 1. Internal Resistance Estimation
  let rIntMohm = 95.0; // default healthy baseline
  if (customRIntMohm !== undefined) {
    rIntMohm = customRIntMohm;
  } else if (Math.abs(currentA) > 0.05) {
    const rawR = (voltageSag / Math.abs(currentA)) * 1000.0;
    rIntMohm = Math.max(40, Math.min(950, rawR));
  }

  // Penalty: Excess Internal Resistance
  if (rIntMohm > 130.0) {
    const excess = rIntMohm - 130.0;
    const penalty = Math.min(25.0, (excess / 150.0) * 25.0);
    baseSoh -= penalty;
    penalties.push({
      factor: 'Internal Resistance Growth',
      deduction: `-${penalty.toFixed(1)}%`,
      reason: `Estimated R_int is ${rIntMohm.toFixed(0)} mΩ (nominal healthy < 130 mΩ).`,
      impactScore: penalty,
    });
  }

  // 2. Excessive Voltage Sag Under Load
  if (currentMa > 50.0) {
    const expectedHealthySag = currentA * PACK_CONFIG.healthyInternalResistanceOhm;
    const excessSag = voltageSag - expectedHealthySag;
    if (excessSag > 0.20) {
      const penalty = Math.min(20.0, (excessSag / 0.5) * 20.0);
      baseSoh -= penalty;
      penalties.push({
        factor: 'Excessive Voltage Sag',
        deduction: `-${penalty.toFixed(1)}%`,
        reason: `Voltage dropped ${voltageSag.toFixed(2)}V under ${currentMa.toFixed(0)}mA load (expected ~${expectedHealthySag.toFixed(2)}V).`,
        impactScore: penalty,
      });
    }
  }

  // 3. SoC-to-OCV Anomaly
  const deltaOcv = expectedOcv - voltage;
  if (deltaOcv > 0.60 && Math.abs(currentA) < 0.3) {
    const penalty = Math.min(25.0, ((deltaOcv - 0.60) / 0.60) * 25.0);
    baseSoh -= penalty;
    penalties.push({
      factor: 'SoC-to-Voltage Discrepancy',
      deduction: `-${penalty.toFixed(1)}%`,
      reason: `Terminal voltage ${voltage.toFixed(2)}V is abnormally low for ${soc.toFixed(0)}% SoC (expected ~${expectedOcv.toFixed(2)}V).`,
      impactScore: penalty,
    });
  }

  // 4. Thermal Stress
  if (temperature > PACK_CONFIG.maxSafeTempC) {
    const excessT = temperature - PACK_CONFIG.maxSafeTempC;
    const penalty = Math.min(15.0, excessT * 1.5);
    baseSoh -= penalty;
    penalties.push({
      factor: 'Thermal Degradation',
      deduction: `-${penalty.toFixed(1)}%`,
      reason: `Operating at ${temperature.toFixed(1)}°C exceeds safe 45°C boundary.`,
      impactScore: penalty,
    });
    warnings.push(`HIGH TEMPERATURE ALERT: ${temperature.toFixed(1)}°C. Severe electrolyte degradation risk.`);
  } else if (temperature < PACK_CONFIG.minSafeTempC) {
    warnings.push(`LOW TEMPERATURE WARNING: ${temperature.toFixed(1)}°C. Lithium plating risk during charging.`);
  }

  // Critical Low Voltage & SoC
  if (voltage < PACK_CONFIG.cutoffVoltageV + 0.3) {
    warnings.push(`CRITICAL LOW VOLTAGE: ${voltage.toFixed(2)}V approaching 9.0V pack cutoff.`);
  }
  if (soc <= 15) {
    warnings.push(`LOW STATE OF CHARGE: Pack is depleted (${soc.toFixed(0)}%).`);
  }

  const finalSoh = Math.max(20.0, Math.min(100.0, baseSoh));

  let statusLabel: HealthAssessment['statusLabel'] = 'Good';
  let statusColor = '#06B6D4';
  let predictionMessage = 'Battery health is nominal with minimal internal impedance.';

  if (finalSoh >= 90) {
    statusLabel = 'Excellent';
    statusColor = '#10B981'; // Emerald
    predictionMessage = 'Battery health is optimal. Full capacity retention (>90%) with minimal cell impedance.';
  } else if (finalSoh >= 80) {
    statusLabel = 'Good';
    statusColor = '#06B6D4'; // Laser Cyan
    predictionMessage = 'Battery health is good. Expected capacity retention between 80–90% under standard discharge.';
  } else if (finalSoh >= 65) {
    statusLabel = 'Fair';
    statusColor = '#F59E0B'; // Amber
    predictionMessage = 'Moderate degradation detected. Elevated internal resistance causes increased voltage sag.';
  } else if (finalSoh >= 50) {
    statusLabel = 'Poor';
    statusColor = '#F97316'; // Orange
    predictionMessage = 'Significant cell degradation. Rapid voltage collapse under load and reduced usable capacity.';
  } else {
    statusLabel = 'Critical';
    statusColor = '#EF4444'; // Red
    predictionMessage = 'Cell retirement recommended. Severe internal resistance indicates end-of-life battery pack.';
  }

  return {
    sohPercent: Math.round(finalSoh * 10) / 10,
    statusLabel,
    statusColor,
    estimatedInternalResistanceMohm: Math.round(rIntMohm * 10) / 10,
    voltageSagV: Math.round(voltageSag * 1000) / 1000,
    expectedOcvV: Math.round(expectedOcv * 100) / 100,
    predictionMessage,
    penalties,
    warnings,
  };
}

/**
 * Calculates remaining runtime in hours and returns formatted label
 */
export function estimateRuntime(
  soc: number,
  currentMa: number,
  soh: number
): { hours: number | null; label: string } {
  if (Math.abs(currentMa) < 1.0) {
    return { hours: null, label: 'Idle (0 mA)' };
  }

  const effectiveCapacity = PACK_CONFIG.nominalCapacityMah * (soh / 100.0);

  if (currentMa > 0) {
    // Discharging
    const availableMah = effectiveCapacity * (soc / 100.0);
    const hours = availableMah / currentMa;
    const totalMin = Math.round(hours * 60);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    const str = h > 0 ? `${h}h ${m.toString().padStart(2, '0')}m` : `${m}m`;
    return { hours, label: str };
  } else {
    // Charging
    const remainingToFullMah = effectiveCapacity * ((100.0 - soc) / 100.0);
    const chargeCurrent = Math.abs(currentMa);
    const hours = (remainingToFullMah / chargeCurrent) / 0.90; // 90% charge efficiency
    const totalMin = Math.round(hours * 60);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    const str = h > 0 ? `${h}h ${m.toString().padStart(2, '0')}m` : `${m}m`;
    return { hours: -hours, label: `Full ${str}` };
  }
}

/**
 * Realistic 3S Physical Battery Simulator State Machine
 */
export class BatteryPhysicsSimulator {
  private soc: number = 85.0;
  private temp: number = 25.3;
  private currentMa: number = 120.5;
  private rIntOhm: number = 0.095;
  private isDegraded: boolean = false;
  private profile: SimulationProfile = 'discharge_normal';

  public setProfile(profile: SimulationProfile) {
    this.profile = profile;
    switch (profile) {
      case 'discharge_normal':
        this.currentMa = 120.0;
        this.rIntOhm = 0.095;
        this.isDegraded = false;
        break;
      case 'discharge_heavy':
        this.currentMa = 650.0;
        this.rIntOhm = 0.115;
        this.isDegraded = false;
        break;
      case 'charging':
        this.currentMa = -450.0;
        this.rIntOhm = 0.090;
        this.isDegraded = false;
        break;
      case 'idle':
        this.currentMa = 0.0;
        this.rIntOhm = 0.095;
        this.isDegraded = false;
        break;
      case 'degraded_cell':
        this.currentMa = 480.0;
        this.rIntOhm = 0.380; // High internal resistance
        this.isDegraded = true;
        break;
    }
  }

  public getProfile(): SimulationProfile {
    return this.profile;
  }

  public getRIntMohm(): number {
    return Math.round(this.rIntOhm * 1000);
  }

  /**
   * Generates the next telemetry reading every 2 seconds
   */
  public step(intervalSeconds: number = 2.0): TelemetryRecord {
    // 1. Coulomb counting integration
    const deltaSoc = (this.currentMa * intervalSeconds) / (PACK_CONFIG.nominalCapacityMah * 36.0);
    this.soc = Math.max(5.0, Math.min(100.0, this.soc - deltaSoc));

    // 2. Current noise
    const noise = Math.abs(this.currentMa) > 10 ? (Math.random() - 0.5) * 5.0 : (Math.random() - 0.5) * 0.8;
    const noisyCurrent = Math.round((this.currentMa + noise) * 10) / 10;

    // 3. OCV & Ohmic Voltage Sag
    const ocv = interpolateOcv(this.soc);
    const vSag = (noisyCurrent / 1000.0) * this.rIntOhm;
    const vNoise = (Math.random() - 0.5) * 0.03;
    let terminalVoltage = ocv - vSag + vNoise;
    terminalVoltage = Math.max(8.8, Math.min(12.65, terminalVoltage));

    // 4. Thermal evolution
    const targetTemp = this.isDegraded ? 39.5 : 25.0 + (Math.abs(noisyCurrent) / 600.0) * 8.0;
    this.temp = Math.round((0.95 * this.temp + 0.05 * targetTemp + (Math.random() - 0.5) * 0.2) * 10) / 10;

    const humidity = Math.round((60.0 + (Math.random() - 0.5) * 2.5) * 10) / 10;
    const pressure = Math.round((1013.2 + (Math.random() - 0.5) * 0.8) * 10) / 10;
    const lux = Math.round(450.0 + (Math.random() - 0.5) * 35.0);

    // 5. Construct exact ESP32 String
    const formattedPayload = `T:${this.temp.toFixed(1)}C H:${humidity.toFixed(1)}% P:${Math.round(pressure)}hPa Lux:${lux} Vbat:${terminalVoltage.toFixed(2)}V I:${noisyCurrent.toFixed(1)}mA SoC:${Math.round(this.soc)}%`;

    return parseTelemetryString(formattedPayload)!;
  }
}

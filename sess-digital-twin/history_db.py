"""
history_db.py - SQLite Persistent Telemetry Store & Offline Gap Analyzer
======================================================================
Persists every SESS telemetry frame to SQLite (`sess_history.db`), automatically
imports legacy CSV records on first run, supports arbitrary time-range queries
with gap-preserving downsampling, and calculates online/offline uptime windows.
"""

import os
import csv
import time
import sqlite3
import threading
from typing import Dict, Any, List, Optional, Tuple

from digital_twin.parser import TelemetryRecord


DEFAULT_GAP_THRESHOLD_MS = 30_000  # >30s without a packet counts as offline


class TelemetryHistoryDB:
    """Thread-safe SQLite repository for historical telemetry and outage tracking."""

    def __init__(self, db_path: str, legacy_csv_path: Optional[str] = None) -> None:
        self.db_path = db_path
        self.legacy_csv_path = legacy_csv_path
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()
        self._migrate_legacy_csv_if_empty()

    def _init_schema(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS telemetry_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    timestamp_ms INTEGER NOT NULL,
                    time_str TEXT NOT NULL,
                    temperature REAL,
                    battery_temp REAL,
                    humidity REAL,
                    pressure REAL,
                    lux REAL,
                    voltage REAL,
                    current_ma REAL,
                    soc REAL,
                    power_w REAL,
                    current_direction TEXT,
                    status_tags TEXT,
                    raw_payload TEXT
                )
                """
            )
            cur.execute(
                "CREATE INDEX IF NOT EXISTS idx_telemetry_ts ON telemetry_history(timestamp_ms)"
            )
            self._conn.commit()

    def _migrate_legacy_csv_if_empty(self) -> None:
        if not self.legacy_csv_path or not os.path.exists(self.legacy_csv_path):
            return
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("SELECT COUNT(*) FROM telemetry_history")
            if cur.fetchone()[0] > 0:
                return

            rows_to_insert: List[Tuple[Any, ...]] = []
            last_ts_ms = -1
            try:
                with open(self.legacy_csv_path, mode="r", encoding="utf-8") as f:
                    reader = csv.DictReader(f)
                    for row in reader:
                        try:
                            ts_ms = int(float(row["timestamp"]) * 1000)
                        except (KeyError, TypeError, ValueError):
                            continue
                        # Deduplicate rapid double-writes from shared CSV (<500ms apart)
                        if last_ts_ms >= 0 and abs(ts_ms - last_ts_ms) < 500:
                            continue
                        last_ts_ms = ts_ms
                        rows_to_insert.append(
                            (
                                ts_ms,
                                row.get("time_str", ""),
                                float(row["temperature_c"]) if row.get("temperature_c") else None,
                                float(row["battery_temp_c"]) if row.get("battery_temp_c") else None,
                                float(row["humidity_pct"]) if row.get("humidity_pct") else None,
                                float(row["pressure_hpa"]) if row.get("pressure_hpa") else None,
                                float(row["lux"]) if row.get("lux") else None,
                                float(row["voltage_v"]) if row.get("voltage_v") else None,
                                float(row["current_ma"]) if row.get("current_ma") else None,
                                float(row["soc_pct"]) if row.get("soc_pct") else None,
                                float(row["power_w"]) if row.get("power_w") else None,
                                row.get("current_direction", "Idle"),
                                "[LEGACY_CSV]",
                                "",
                            )
                        )
                if rows_to_insert:
                    cur.executemany(
                        """
                        INSERT INTO telemetry_history (
                            timestamp_ms, time_str, temperature, battery_temp,
                            humidity, pressure, lux, voltage, current_ma,
                            soc, power_w, current_direction, status_tags, raw_payload
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        rows_to_insert,
                    )
                    self._conn.commit()
            except Exception as exc:
                print(f"[HistoryDB] Legacy CSV migration warning: {exc}")

    def insert(self, rec: TelemetryRecord) -> None:
        ts_ms = int(rec.timestamp * 1000)
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                INSERT INTO telemetry_history (
                    timestamp_ms, time_str, temperature, battery_temp,
                    humidity, pressure, lux, voltage, current_ma,
                    soc, power_w, current_direction, status_tags, raw_payload
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    ts_ms,
                    rec.time_str,
                    rec.temperature,
                    rec.battery_temp,
                    rec.humidity,
                    rec.pressure,
                    rec.lux,
                    rec.voltage,
                    rec.current_ma,
                    rec.soc,
                    rec.power_w,
                    rec.current_direction,
                    rec.status_tags,
                    rec.raw_payload,
                ),
            )
            self._conn.commit()

    def get_recent_records(self, limit: int = 80) -> List[TelemetryRecord]:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                "SELECT * FROM telemetry_history ORDER BY timestamp_ms DESC LIMIT ?",
                (limit,),
            )
            rows = list(reversed(cur.fetchall()))
        records: List[TelemetryRecord] = []
        for r in rows:
            records.append(
                TelemetryRecord(
                    timestamp=r["timestamp_ms"] / 1000.0,
                    time_str=r["time_str"],
                    temperature=r["temperature"] if r["temperature"] is not None else 25.0,
                    battery_temp=r["battery_temp"],
                    humidity=r["humidity"] if r["humidity"] is not None else 50.0,
                    pressure=r["pressure"] if r["pressure"] is not None else 1013.0,
                    lux=r["lux"] if r["lux"] is not None else 0.0,
                    voltage=r["voltage"] if r["voltage"] is not None else 0.0,
                    current_ma=r["current_ma"] if r["current_ma"] is not None else 0.0,
                    soc=r["soc"] if r["soc"] is not None else 0.0,
                    power_w=r["power_w"] if r["power_w"] is not None else 0.0,
                    current_direction=r["current_direction"] or "Idle",
                    raw_payload=r["raw_payload"] or "",
                    status_tags=r["status_tags"] or "[ALL SENSORS LIVE]",
                    is_valid=True,
                )
            )
        return records

    @staticmethod
    def _row_to_dict(r: sqlite3.Row) -> Dict[str, Any]:
        ts_ms = r["timestamp_ms"]
        return {
            "id": str(r["id"]),
            "timestamp": ts_ms,
            "timeStr": r["time_str"],
            "dateStr": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(ts_ms / 1000.0)),
            "temperature": r["temperature"] if r["temperature"] is not None else 0.0,
            "batteryTemp": r["battery_temp"],
            "humidity": r["humidity"] if r["humidity"] is not None else 0.0,
            "pressure": r["pressure"] if r["pressure"] is not None else 0.0,
            "lux": r["lux"] if r["lux"] is not None else 0.0,
            "voltage": r["voltage"] if r["voltage"] is not None else 0.0,
            "currentMa": r["current_ma"] if r["current_ma"] is not None else 0.0,
            "soc": r["soc"] if r["soc"] is not None else 0.0,
            "powerW": r["power_w"] if r["power_w"] is not None else 0.0,
            "currentDirection": r["current_direction"] or "Idle",
            "statusTags": r["status_tags"] or "",
            "rawPayload": r["raw_payload"] or "",
            "isValid": True,
        }

    def get_bounds_ms(self) -> Tuple[Optional[int], Optional[int], int]:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("SELECT MIN(timestamp_ms), MAX(timestamp_ms), COUNT(*) FROM telemetry_history")
            row = cur.fetchone()
            return row[0], row[1], row[2]

    def query_range(
        self,
        start_ms: Optional[int] = None,
        end_ms: Optional[int] = None,
        gap_threshold_ms: int = DEFAULT_GAP_THRESHOLD_MS,
        max_chart_points: int = 350,
        table_limit: int = 500,
    ) -> Dict[str, Any]:
        now_ms = int(time.time() * 1000)
        min_db_ms, max_db_ms, total_db_count = self.get_bounds_ms()

        eff_end = end_ms if end_ms is not None else now_ms
        if start_ms is not None:
            eff_start = start_ms
        elif min_db_ms is not None:
            eff_start = min_db_ms
        else:
            eff_start = eff_end - 3600_000

        if eff_start >= eff_end:
            eff_start = eff_end - 60_000

        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                SELECT * FROM telemetry_history
                WHERE timestamp_ms >= ? AND timestamp_ms <= ?
                ORDER BY timestamp_ms ASC
                """,
                (eff_start, eff_end),
            )
            rows = cur.fetchall()

        dicts = [self._row_to_dict(r) for r in rows]
        total_window_ms = max(1, eff_end - eff_start)

        # Detect offline intervals (leading gap, inter-packet gaps, trailing gap)
        gaps: List[Dict[str, Any]] = []
        segments: List[List[Dict[str, Any]]] = []

        if not dicts:
            gaps.append(
                {
                    "startMs": eff_start,
                    "endMs": eff_end,
                    "durationMs": total_window_ms,
                    "startStr": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(eff_start / 1000.0)),
                    "endStr": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(eff_end / 1000.0)),
                }
            )
        else:
            first_ts = dicts[0]["timestamp"]
            if first_ts - eff_start > gap_threshold_ms:
                gaps.append(
                    {
                        "startMs": eff_start,
                        "endMs": first_ts,
                        "durationMs": first_ts - eff_start,
                        "startStr": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(eff_start / 1000.0)),
                        "endStr": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(first_ts / 1000.0)),
                    }
                )

            current_seg: List[Dict[str, Any]] = [dicts[0]]
            for item in dicts[1:]:
                prev_ts = current_seg[-1]["timestamp"]
                curr_ts = item["timestamp"]
                if curr_ts - prev_ts > gap_threshold_ms:
                    segments.append(current_seg)
                    current_seg = [item]
                    gaps.append(
                        {
                            "startMs": prev_ts,
                            "endMs": curr_ts,
                            "durationMs": curr_ts - prev_ts,
                            "startStr": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(prev_ts / 1000.0)),
                            "endStr": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(curr_ts / 1000.0)),
                        }
                    )
                else:
                    current_seg.append(item)
            segments.append(current_seg)

            last_ts = dicts[-1]["timestamp"]
            if eff_end - last_ts > gap_threshold_ms:
                gaps.append(
                    {
                        "startMs": last_ts,
                        "endMs": eff_end,
                        "durationMs": eff_end - last_ts,
                        "startStr": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(last_ts / 1000.0)),
                        "endStr": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(eff_end / 1000.0)),
                    }
                )

        offline_ms = sum(g["durationMs"] for g in gaps)
        online_ms = max(0, total_window_ms - offline_ms)
        uptime_pct = round((online_ms / total_window_ms) * 100.0, 1)

        # Gap-preserving downsampling for smooth charts across long time ranges
        if len(dicts) <= max_chart_points:
            chart_points = dicts
        else:
            chart_points = []
            total_pts = len(dicts)
            for seg in segments:
                if len(seg) <= 2:
                    chart_points.extend(seg)
                    continue
                seg_quota = max(2, round((len(seg) / total_pts) * max_chart_points))
                if len(seg) <= seg_quota:
                    chart_points.extend(seg)
                else:
                    step = (len(seg) - 1) / (seg_quota - 1)
                    chosen_idxs = sorted({round(i * step) for i in range(seg_quota)})
                    chart_points.extend(seg[idx] for idx in chosen_idxs)

        # Summary stats
        voltages = [d["voltage"] for d in dicts if d["voltage"] >= 0.5]
        amb_temps = [d["temperature"] for d in dicts]
        surf_temps = [d["batteryTemp"] for d in dicts if d["batteryTemp"] is not None]
        currents = [d["currentMa"] for d in dicts]

        summary = {
            "sampleCount": len(dicts),
            "totalStoredCount": total_db_count,
            "earliestStoredMs": min_db_ms,
            "latestStoredMs": max_db_ms,
            "onlineMs": online_ms,
            "offlineMs": offline_ms,
            "uptimePct": uptime_pct,
            "outageCount": len(gaps),
            "voltageMin": round(min(voltages), 2) if voltages else None,
            "voltageAvg": round(sum(voltages) / len(voltages), 2) if voltages else None,
            "voltageMax": round(max(voltages), 2) if voltages else None,
            "currentAvgMa": round(sum(currents) / len(currents), 1) if currents else None,
            "ambientTempMin": round(min(amb_temps), 1) if amb_temps else None,
            "ambientTempMax": round(max(amb_temps), 1) if amb_temps else None,
            "surfaceTempMin": round(min(surf_temps), 1) if surf_temps else None,
            "surfaceTempMax": round(max(surf_temps), 1) if surf_temps else None,
        }

        return {
            "startMs": eff_start,
            "endMs": eff_end,
            "gapThresholdMs": gap_threshold_ms,
            "summary": summary,
            "gaps": gaps,
            "chartPoints": chart_points,
            "tableRows": list(reversed(dicts[-table_limit:])),
        }

    def export_csv_rows(
        self, start_ms: Optional[int] = None, end_ms: Optional[int] = None
    ) -> List[Dict[str, Any]]:
        now_ms = int(time.time() * 1000)
        eff_end = end_ms if end_ms is not None else now_ms
        eff_start = start_ms if start_ms is not None else 0
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                SELECT * FROM telemetry_history
                WHERE timestamp_ms >= ? AND timestamp_ms <= ?
                ORDER BY timestamp_ms ASC
                """,
                (eff_start, eff_end),
            )
            return [self._row_to_dict(r) for r in cur.fetchall()]

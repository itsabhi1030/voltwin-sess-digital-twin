"""
api_server.py - Lightweight Starlette/Uvicorn API Bridge for SESS Digital Twin
============================================================================
Bridges the live Python MQTT ingestion engine (BESSMQTTSubscriber) and
Thevenin ECM / SoH model (BatteryHealthModel) to the React + Vite frontend.
"""

import os
import sys
import csv
import io
import time
import zipfile
import threading
from contextlib import asynccontextmanager
from typing import Dict, Any, List, Optional

from starlette.applications import Starlette
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

# Ensure local modules in sess-digital-twin/ are importable regardless of cwd
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

from digital_twin.data_store import RollingDataStore
from digital_twin.models import BatteryHealthModel, BATTERY_CONFIG_1S, BATTERY_CONFIG_3S
from digital_twin.parser import parse_sensor_payload_detailed, TelemetryRecord
from digital_twin.utils import calculate_runtime_hours, format_duration
from history_db import TelemetryHistoryDB
from mqtt_subscriber import BESSMQTTSubscriber
from report_exporter import build_excel_bytes, build_pdf_report_bytes


class PersistentRollingStore(RollingDataStore):
    """Rolling buffer that also persists every telemetry frame into SQLite."""

    def __init__(self, history_db: TelemetryHistoryDB, max_samples: int = 300) -> None:
        super().__init__(max_samples=max_samples, csv_log_path=None)
        self.history_db = history_db
        # Seed in-memory buffer with recent historical records without overwriting disk
        self.seed_from_db(limit=80)

    def seed_from_db(self, limit: int = 80) -> int:
        records = self.history_db.get_recent_records(limit=limit)
        super().clear()
        for rec in records:
            super().append(rec)
        return len(records)

    def append(self, record: TelemetryRecord) -> None:
        super().append(record)
        if record:
            self.history_db.insert(record)


class TwinServerState:
    """Thread-safe container holding live MQTT subscriber, store, and ECM model."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.topology: str = "1S"
        self.broker: str = "broker.hivemq.com"
        self.port: int = 1883
        self.topic: str = "sess/sensor/data"
        self.history_db = TelemetryHistoryDB(
            db_path=os.path.join(BASE_DIR, "sess_history.db"),
            legacy_csv_path=os.path.join(BASE_DIR, "sess_telemetry_log.csv"),
        )
        self.data_store = PersistentRollingStore(history_db=self.history_db, max_samples=300)
        self.health_model = BatteryHealthModel(BATTERY_CONFIG_1S)
        self.subscriber = BESSMQTTSubscriber(
            data_store=self.data_store,
            broker=self.broker,
            port=self.port,
            topic=self.topic,
            stale_timeout_sec=7.0,
        )

    def start_mqtt(self, broker: Optional[str] = None, port: Optional[int] = None, topic: Optional[str] = None) -> Dict[str, Any]:
        with self.lock:
            if broker:
                self.broker = broker.strip()
            if port is not None:
                self.port = int(port)
            if topic:
                self.topic = topic.strip()
            ok, msg = self.subscriber.start(broker=self.broker, port=self.port, topic=self.topic)
            return {"ok": ok, "message": msg}

    def stop_mqtt(self) -> None:
        with self.lock:
            self.subscriber.stop()

    def set_topology(self, topology: str) -> None:
        with self.lock:
            topo = "1S" if str(topology).upper().startswith("1") else "3S"
            self.topology = topo
            cfg = BATTERY_CONFIG_1S if topo == "1S" else BATTERY_CONFIG_3S
            self.health_model = BatteryHealthModel(cfg)

    def inject_simulation(self, profile: str) -> Dict[str, Any]:
        scale = 1.0 / 3.0 if self.topology == "1S" else 1.0
        samples = {
            "discharge_normal": (25.4, 26.8, 58.2, 1012, 420, 12.18 * scale, 120.0, 88),
            "discharge_heavy": (27.1, 31.2, 55.1, 1012, 420, 11.45 * scale, 650.0, 72),
            "charging": (25.0, 26.5, 57.0, 1012, 650, 12.52 * scale, -450.0, 95),
            "idle": (24.5, 24.8, 60.0, 1013, 380, 12.35 * scale, 0.0, 90),
            "degraded_cell": (28.0, 41.8, 50.0, 1011, 410, 10.20 * scale, 480.0, 60),
        }
        t_amb, t_bat, hum, pres, lux, vbat, curr, soc = samples.get(
            profile, samples["discharge_normal"]
        )
        payload = (
            f"T:{t_amb:.1f}C H:{hum:.1f}% P:{pres}hPa Lux:{lux} "
            f"Vbat:{vbat:.2f}V I:{curr:.1f}mA SoC:{soc}% Tbat:{t_bat:.1f}C [SIM: {profile.upper()}]"
        )
        rec, diag, _ = parse_sensor_payload_detailed(payload)
        if rec:
            with self.lock:
                self.data_store.append(rec)
                self.subscriber.frames_received += 1
                self.subscriber.last_payload = payload
                self.subscriber.last_payload_bytes = len(payload.encode("utf-8"))
                self.subscriber.last_payload_chars = len(payload)
                self.subscriber.last_message_time = time.time()
                self.subscriber.last_parse_status = diag
                self.subscriber.last_parse_success = True
            return {"ok": True, "payload": payload}
        return {"ok": False, "error": diag}

    def snapshot(self) -> Dict[str, Any]:
        # Drain queue so it never fills up; records are already appended by _on_message
        self.subscriber.drain_new_messages()
        recent = self.data_store.get_recent(80)
        latest_rec = recent[-1] if recent else None
        status = self.subscriber.get_status()

        def serialize(rec) -> Dict[str, Any]:
            return {
                "id": f"{rec.timestamp:.3f}",
                "timestamp": int(rec.timestamp * 1000),
                "timeStr": rec.time_str,
                "dateStr": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(rec.timestamp)),
                "temperature": rec.temperature,
                "batteryTemp": rec.battery_temp,
                "humidity": rec.humidity,
                "pressure": rec.pressure,
                "lux": rec.lux,
                "voltage": rec.voltage,
                "currentMa": rec.current_ma,
                "soc": rec.soc,
                "powerW": rec.power_w,
                "currentDirection": rec.current_direction,
                "rawPayload": rec.raw_payload,
                "statusTags": rec.status_tags,
                "isValid": rec.is_valid,
            }

        history_out: List[Dict[str, Any]] = [serialize(r) for r in recent]
        latest_out: Optional[Dict[str, Any]] = serialize(latest_rec) if latest_rec else None

        health_out = None
        if latest_rec and latest_rec.voltage >= 0.5:
            eff_temp = latest_rec.battery_temp if latest_rec.battery_temp is not None else latest_rec.temperature
            h = self.health_model.estimate_health(
                voltage=latest_rec.voltage,
                current_ma=latest_rec.current_ma,
                soc=latest_rec.soc,
                temperature=eff_temp,
            )
            rt_hours = calculate_runtime_hours(
                latest_rec.soc,
                latest_rec.current_ma,
                nominal_capacity_mah=self.health_model.config["nominal_capacity_mah"],
                soh_pct=h.soh_percent,
            )
            health_out = {
                "sohPercent": h.soh_percent,
                "statusLabel": h.status_label,
                "statusColor": h.status_color,
                "estimatedInternalResistanceMohm": h.estimated_internal_resistance_mohm,
                "voltageSagV": h.voltage_sag_v,
                "expectedOcvV": h.expected_ocv_v,
                "predictionMessage": h.prediction_message,
                "penalties": [
                    {
                        "factor": p["factor"],
                        "deduction": p["deduction"],
                        "reason": p["reason"],
                        "impactScore": 15,
                    }
                    for p in h.penalties
                ],
                "warnings": h.warnings,
                "runtimeLabel": format_duration(rt_hours),
            }

        return {
            "status": status,
            "topology": self.topology,
            "packConfig": {
                "cellsInSeries": self.health_model.config["cells_in_series"],
                "nominalVoltageV": self.health_model.config["nominal_voltage_v"],
                "maxVoltageV": self.health_model.config["max_voltage_v"],
                "cutoffVoltageV": self.health_model.config["cutoff_voltage_v"],
                "nominalCapacityMah": self.health_model.config["nominal_capacity_mah"],
                "healthyResistanceMohm": round(self.health_model.config["healthy_internal_resistance_ohm"] * 1000.0, 1),
            },
            "broker": self.broker,
            "port": self.port,
            "topic": self.topic,
            "clientId": self.subscriber.client_id,
            "framesReceived": self.subscriber.frames_received,
            "secondsSinceLastMessage": self.subscriber.get_seconds_since_last_message(),
            "lastPayload": self.subscriber.last_payload,
            "lastParseStatus": self.subscriber.last_parse_status,
            "lastErrorMessage": self.subscriber.last_error_message,
            "latest": latest_out,
            "health": health_out,
            "history": history_out,
        }


state = TwinServerState()


async def get_state(request: Request) -> JSONResponse:
    return JSONResponse(state.snapshot())


async def connect_mqtt(request: Request) -> JSONResponse:
    body = await request.json()
    res = state.start_mqtt(
        broker=body.get("broker"),
        port=body.get("port"),
        topic=body.get("topic"),
    )
    return JSONResponse(res)


async def disconnect_mqtt(request: Request) -> JSONResponse:
    state.stop_mqtt()
    return JSONResponse({"ok": True})


async def set_topology(request: Request) -> JSONResponse:
    body = await request.json()
    state.set_topology(body.get("topology", "3S"))
    return JSONResponse({"ok": True, "topology": state.topology})


async def run_simulation(request: Request) -> JSONResponse:
    body = await request.json()
    res = state.inject_simulation(body.get("profile", "discharge_normal"))
    return JSONResponse(res)


async def clear_history(request: Request) -> JSONResponse:
    state.data_store.clear()
    state.subscriber.frames_received = 0
    state.subscriber.last_payload = ""
    return JSONResponse({"ok": True})


async def restore_last_recorded(request: Request) -> JSONResponse:
    with state.lock:
        restored = state.data_store.seed_from_db(limit=80)
        if restored > 0 and state.subscriber.frames_received == 0:
            state.subscriber.frames_received = restored
    return JSONResponse({"ok": True, "restored": restored})


def _resolve_range_ms(request: Request) -> tuple[Optional[int], Optional[int]]:
    preset = request.query_params.get("preset", "1h")
    now_ms = int(time.time() * 1000)

    if preset == "custom":
        s_raw = request.query_params.get("start_ms")
        e_raw = request.query_params.get("end_ms")
        start_ms = int(s_raw) if s_raw else now_ms - 3600_000
        end_ms = int(e_raw) if e_raw else now_ms
        return start_ms, end_ms

    preset_durations = {
        "15m": 15 * 60 * 1000,
        "1h": 60 * 60 * 1000,
        "6h": 6 * 60 * 60 * 1000,
        "24h": 24 * 60 * 60 * 1000,
        "3d": 3 * 24 * 60 * 60 * 1000,
        "7d": 7 * 24 * 60 * 60 * 1000,
        "30d": 30 * 24 * 60 * 60 * 1000,
    }
    if preset in preset_durations:
        return now_ms - preset_durations[preset], now_ms
    if preset == "all":
        return None, now_ms
    # Custom hours/days fallback (e.g. hours=48)
    hours_raw = request.query_params.get("hours")
    if hours_raw:
        return now_ms - int(float(hours_raw) * 3600_000), now_ms
    return now_ms - 3600_000, now_ms


async def get_history(request: Request) -> JSONResponse:
    start_ms, end_ms = _resolve_range_ms(request)
    max_pts = int(request.query_params.get("max_points", "350"))
    table_limit = int(request.query_params.get("table_limit", "500"))
    data = state.history_db.query_range(
        start_ms=start_ms,
        end_ms=end_ms,
        max_chart_points=max_pts,
        table_limit=table_limit,
    )
    return JSONResponse(data)


def _build_csv_bytes(rows: List[Dict[str, Any]]) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "Date & Time",
            "Voltage (V)",
            "Current (mA)",
            "Charge SoC (%)",
            "Power (W)",
            "Ambient Temp (C)",
            "Probe Temp (C)",
            "Humidity (%)",
            "Pressure (hPa)",
            "Solar Light (Lux)",
            "State",
            "Sensor Status",
        ]
    )
    for r in rows:
        i_val = 0.0 if abs(float(r["currentMa"])) < 1.0 else float(r["currentMa"])
        writer.writerow(
            [
                r["dateStr"],
                f"{float(r['voltage']):.2f}",
                f"{i_val:.1f}",
                f"{float(r['soc']):.0f}",
                f"{float(r['powerW']):.3f}",
                f"{float(r['temperature']):.1f}",
                f"{float(r['batteryTemp']):.1f}" if r["batteryTemp"] is not None else "--",
                f"{float(r['humidity']):.1f}",
                f"{float(r['pressure']):.1f}",
                f"{round(float(r['lux']))}",
                r["currentDirection"],
                r["statusTags"] or "OK",
            ]
        )
    return buf.getvalue().encode("utf-8")


async def export_history_csv(request: Request) -> Response:
    start_ms, end_ms = _resolve_range_ms(request)
    rows = state.history_db.export_csv_rows(start_ms=start_ms, end_ms=end_ms)
    return Response(
        content=_build_csv_bytes(rows),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="sess_history_export.csv"'},
    )


async def export_history_excel(request: Request) -> Response:
    start_ms, end_ms = _resolve_range_ms(request)
    payload = state.history_db.query_range(
        start_ms=start_ms,
        end_ms=end_ms,
        max_chart_points=10,
        table_limit=1,
    )
    payload["exportRows"] = state.history_db.export_csv_rows(start_ms=start_ms, end_ms=end_ms)
    xlsx_bytes = build_excel_bytes(payload, topology=state.topology)
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="sess_telemetry_export.xlsx"'},
    )


async def export_history_pdf(request: Request) -> Response:
    start_ms, end_ms = _resolve_range_ms(request)
    payload = state.history_db.query_range(
        start_ms=start_ms,
        end_ms=end_ms,
        max_chart_points=400,
        table_limit=1,
    )
    payload["exportRows"] = state.history_db.export_csv_rows(start_ms=start_ms, end_ms=end_ms)
    pack_cfg = {
        "cutoffVoltageV": state.health_model.config["cutoff_voltage_v"],
        "maxVoltageV": state.health_model.config["max_voltage_v"],
    }
    pdf_bytes = build_pdf_report_bytes(payload, pack_config=pack_cfg, topology=state.topology)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="sess_telemetry_report.pdf"'},
    )


async def export_history_zip(request: Request) -> Response:
    start_ms, end_ms = _resolve_range_ms(request)
    raw_formats = request.query_params.get("formats", "xlsx,csv,pdf")
    selected = {f.strip().lower() for f in raw_formats.split(",") if f.strip()}
    if not selected:
        selected = {"xlsx", "pdf"}

    payload = state.history_db.query_range(
        start_ms=start_ms,
        end_ms=end_ms,
        max_chart_points=400 if "pdf" in selected else 10,
        table_limit=1,
    )
    export_rows = state.history_db.export_csv_rows(start_ms=start_ms, end_ms=end_ms)
    payload["exportRows"] = export_rows

    zip_buf = io.BytesIO()
    with zipfile.ZipFile(zip_buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        if "xlsx" in selected:
            zf.writestr("sess_telemetry_export.xlsx", build_excel_bytes(payload, topology=state.topology))
        if "csv" in selected:
            zf.writestr("sess_history_export.csv", _build_csv_bytes(export_rows))
        if "pdf" in selected:
            pack_cfg = {
                "cutoffVoltageV": state.health_model.config["cutoff_voltage_v"],
                "maxVoltageV": state.health_model.config["max_voltage_v"],
            }
            zf.writestr(
                "sess_telemetry_report.pdf",
                build_pdf_report_bytes(payload, pack_config=pack_cfg, topology=state.topology),
            )

    return Response(
        content=zip_buf.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="sess_telemetry_bundle.zip"'},
    )


@asynccontextmanager
async def lifespan(app: Starlette):
    state.start_mqtt()
    try:
        yield
    finally:
        state.stop_mqtt()


app = Starlette(
    routes=[
        Route("/api/state", get_state, methods=["GET"]),
        Route("/api/history", get_history, methods=["GET"]),
        Route("/api/history/export", export_history_csv, methods=["GET"]),
        Route("/api/history/export-xlsx", export_history_excel, methods=["GET"]),
        Route("/api/history/report", export_history_pdf, methods=["GET"]),
        Route("/api/history/export-zip", export_history_zip, methods=["GET"]),
        Route("/api/mqtt/connect", connect_mqtt, methods=["POST"]),
        Route("/api/mqtt/disconnect", disconnect_mqtt, methods=["POST"]),
        Route("/api/topology", set_topology, methods=["POST"]),
        Route("/api/simulate", run_simulation, methods=["POST"]),
        Route("/api/clear", clear_history, methods=["POST"]),
        Route("/api/restore", restore_last_recorded, methods=["POST"]),
    ],
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

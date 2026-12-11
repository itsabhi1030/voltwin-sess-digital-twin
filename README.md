# VolTwin - SESS (Solar Energy Storage System) IoT Digital Twin

Real-time IoT Digital Twin and telemetry dashboard for **1S** (`3.0V-4.2V`) and **3S** (`9.0V-12.6V`) Lithium-ion Solar Energy Storage Systems, built with an ESP32 sensor node, Python MQTT/SQLite analytics backend, and a React + Vite frontend.

---

## Actual Tech Stack Used

- **Hardware / Firmware ([sess-digital-twin/esp32_firmware/](sess-digital-twin/esp32_firmware/)):**
  - **ESP32** (`sess_mqtt_node.ino` Wi-Fi + MQTT + USB Serial sketch; `sess_sensor_node.ino` Bluetooth Classic SPP + USB Serial sketch)
  - **Sensors:** `INA219` (bus voltage & current), `BME280` (ambient temperature, humidity, barometric pressure), `BH1750` (solar/ambient lux), `DS18B20` (1-Wire battery surface probe)
- **Messaging:** MQTT over `broker.hivemq.com:1883` on topic `sess/sensor/data` (plus Web Serial USB option in Chrome/Edge)
- **Backend & Physics Engine ([sess-digital-twin/](sess-digital-twin/)):**
  - Python (`Starlette`, `Uvicorn`, `paho-mqtt`, `sqlite3`, `XlsxWriter`, `Matplotlib`, `ReportLab`, `Pandas`, `NumPy`)
  - Thevenin Equivalent Circuit Model (ECM) internal resistance & SoH estimation (`digital_twin/models.py`)
  - Persistent SQLite history store & offline outage interval analyzer (`history_db.py`)
  - Styled `.xlsx`, `.csv`, `.pdf`, and `.zip` report exporter (`report_exporter.py`)
- **Frontend Dashboard ([src/](src/)):**
  - `React 19`, `TypeScript`, `Vite`, `Tailwind CSS v4`, `Lucide Icons`

---

## Implemented Features

- **Live Telemetry & Thermal/Environment Panels:** Electrical gauges (Voltage, Current/Power, SoC, SoH, Est. Runtime & $R_{int}$) and Thermal/Environment cards (Ambient Temp, Surface Temp, Humidity, Pressure, Solar Light) with `1S`/`3S` topology toggle and Light/Dark themes.
- **Offline / Pause Detection & Recovery:** Automatically flags `SENSORS OFFLINE` after 7s without ESP32 frames, greys out stale values showing the last recorded timestamp, prioritizes critical alerts, and lets you clear or reload the last 80 recorded frames via `Last Recorded` (`/api/restore`).
- **Interactive & Enlarged Waveforms:** Interactive SVG plots (`Voltage`, `SoC`, `Thermal`, `Current`, `Lux`) with zoom in (`1s` min), zoom out (`16x` / `48h` max), drag-to-zoom, offline gap shading, and a translucent popup modal for multi-selecting waveforms side-by-side with synchronized crosshair cursors.
- **Persistent History & Exports:** Time-range presets (`15m`-`30d`, `All`, `Custom`) querying SQLite (`sess_history.db`), online/offline uptime metrics, detected outage intervals, recorded frame table, and ZIP/separate downloads in `.xlsx`, `.csv`, and `.pdf`.
- **Lab Simulator:** Built-in simulation profiles (`120mA`, `650mA`, `Solar -450mA`, `Idle`, `Degraded`) in the Controls drawer for testing without live hardware.

---

## Running Locally

### Terminal 1: Python Backend (`127.0.0.1:8000`)
```bash
cd sess-digital-twin
pip install -r requirements.txt
python -m uvicorn api_server:app --host 127.0.0.1 --port 8000
```

### Terminal 2: React + Vite Dashboard (`localhost:3000`)
```bash
npm install
npm run build
npm run preview
```
Open **http://localhost:3000/** (Vite proxies `/api/*` requests to `127.0.0.1:8000`).

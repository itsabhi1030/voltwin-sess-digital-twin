# VolTwin Backend & ESP32 Firmware (`sess-digital-twin`)

Python telemetry ingestion, battery physics engine, SQLite archive, report exporter, and ESP32 Arduino sketches for the **VolTwin - SESS IoT Digital Twin**.

---

## Directory Structure

```text
sess-digital-twin/
├── api_server.py               # Starlette/Uvicorn API server bridging MQTT, ECM model & SQLite to the Vite/React UI
├── mqtt_subscriber.py          # paho-mqtt v2 subscriber with client ID randomization & 7s offline timeout
├── history_db.py               # SQLite persistence (sess_history.db), CSV auto-import & offline gap detection
├── report_exporter.py          # XlsxWriter (.xlsx) & Matplotlib/ReportLab (.pdf) report generator
├── requirements.txt            # Python dependencies
├── esp32_firmware/
│   ├── sess_mqtt_node.ino      # ESP32 Wi-Fi + MQTT (sess/sensor/data) + USB Serial sketch
│   └── sess_sensor_node.ino    # ESP32 Bluetooth Classic SPP + USB Serial sketch
└── digital_twin/
    ├── __init__.py
    ├── parser.py               # Telemetry frame regex/token parser
    ├── models.py               # 1S & 3S OCV tables, Thevenin ECM voltage sag, R_int & SoH penalty rules
    ├── data_store.py           # Thread-safe rolling telemetry buffer
    └── utils.py                # Peukert runtime & formatting utilities
```

---

## Firmware Setup (`esp32_firmware/sess_mqtt_node.ino`)

1. Open `esp32_firmware/sess_mqtt_node.ino` in the Arduino IDE.
2. Install required libraries via Library Manager: `PubSubClient`, `Adafruit BME280`, `Adafruit INA219`, `Adafruit Unified Sensor`, and `BH1750`.
3. Update `WIFI_SSID` and `WIFI_PASSWORD` in `sess_mqtt_node.ino` and upload to **ESP32 Dev Module**.
4. The node reads `INA219`, `BME280`, `BH1750`, and `DS18B20` (GPIO 4) and publishes formatted telemetry frames over Wi-Fi MQTT (`broker.hivemq.com:1883`, topic `sess/sensor/data`) as well as USB Serial (`115200` baud).

---

## Battery Health (SoH) Model (`digital_twin/models.py`)

Uses deterministic, physics-based rules supporting both **1S** (`3.0V-4.2V`, `2200 mAh`) and **3S** (`9.0V-12.6V`, `2200 mAh`) Li-ion NMC configurations:
- **Thevenin Equivalent Circuit:** Computes expected OCV from SoC and voltage sag ($V_{sag} = V_{ocv} - V_{meas}$) to estimate internal resistance $R_{int}$.
- **Degradation Penalties:** Evaluates elevated $R_{int}$, excessive load voltage sag, SoC-to-OCV mismatch, and high temperature stress ($>45^\circ\text{C}$).

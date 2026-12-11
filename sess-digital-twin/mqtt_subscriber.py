"""
mqtt_subscriber.py - Fault-Tolerant MQTT Telemetry Ingestion Engine
===================================================================
Project: VolTwin — IoT Digital Twin for Renewable Battery Optimization in SESS (Solar Energy Storage System)
Protocol: MQTT v3.1.1 / v5.0 via paho-mqtt
Target Ingestion: 30-second formatted SESS telemetry string from ESP32 node

Features:
  - Supports Paho MQTT v2.x CallbackAPIVersion.VERSION2 with automatic v1 fallback.
  - Guaranteed unique Client ID (uuid hex) preventing public broker collisions.
  - Non-blocking loop_start() threaded execution with thread-safe message queue.
  - State-aware status tracking: ACTIVE, STANDBY (connected, awaiting 30s cycle), DISCONNECTED.
  - Built-in TCP socket reachability diagnostic test.
  - Timestamped event audit log for on_connect, on_disconnect, and message receipts.
"""

import socket
import time
import uuid
import queue
import threading
from typing import Optional, List, Dict, Tuple, Any
from collections import deque

import paho.mqtt.client as mqtt

from digital_twin.parser import parse_sensor_payload, parse_sensor_payload_detailed, TelemetryRecord
from digital_twin.data_store import RollingDataStore



class BESSMQTTSubscriber:
    """
    Production-grade threaded MQTT subscriber for VolTwin Digital Twin telemetry.
    """

    def __init__(
        self,
        data_store: RollingDataStore,
        broker: str = "broker.hivemq.com",
        port: int = 1883,
        topic: str = "sess/sensor/data",
        keepalive: int = 60,
        stale_timeout_sec: float = 35.0,
    ):
        self.data_store = data_store
        self.broker = broker
        self.port = int(port)
        self.topic = topic.strip()
        self.keepalive = keepalive
        self.stale_timeout_sec = float(stale_timeout_sec)

        # Unique Client ID prevents disconnection ping-pong on public brokers
        self.client_id = f"VolTwin_Twin_{uuid.uuid4().hex[:6]}"

        self._client: Optional[mqtt.Client] = None
        self._running: bool = False
        self._is_broker_connected: bool = False
        self._lock = threading.Lock()

        # Telemetry Diagnostics Counters
        self.frames_received: int = 0
        self.last_payload: str = ""
        self.last_payload_bytes: int = 0
        self.last_payload_chars: int = 0
        self.last_message_time: float = 0.0
        self.last_connect_time: float = 0.0
        self.last_disconnect_time: float = 0.0
        self.last_rc: Optional[Any] = None
        self.last_error_message: str = ""
        self.last_parse_status: str = "Awaiting first payload"
        self.last_parse_success: bool = False

        # Thread-safe message queue for incoming strings
        self._msg_queue: queue.Queue = queue.Queue(maxsize=300)

        # In-memory timestamped event audit trail (last 50 events)
        self.event_log: deque = deque(maxlen=50)

    # -------------------------------------------------------------------------
    # Network Diagnostics & Socket Test
    # -------------------------------------------------------------------------
    @staticmethod
    def test_broker_socket(broker: str, port: int, timeout: float = 3.0) -> Tuple[bool, str]:
        """
        Performs an outbound TCP socket check to verify broker reachability.
        Returns: (success: bool, diagnostic_message: str)
        """
        clean_broker = broker.strip()
        try:
            port_num = int(port)
        except ValueError:
            return False, f"Invalid port number: {port}"

        try:
            sock = socket.create_connection((clean_broker, port_num), timeout=timeout)
            sock.close()
            return True, f"Outbound socket check passed: Connected to '{clean_broker}:{port_num}' in <{timeout}s."
        except socket.timeout:
            return False, f"Socket Timeout ({timeout}s): Broker '{clean_broker}:{port_num}' unreachable. Check network/firewall."
        except ConnectionRefusedError:
            return False, f"Connection Refused: Host '{clean_broker}' actively rejected connection on port {port_num}."
        except socket.gaierror as e:
            return False, f"DNS Lookup Failed: Unable to resolve broker hostname '{clean_broker}' ({e})."
        except Exception as e:
            return False, f"Socket error to '{clean_broker}:{port_num}': {str(e)}"

    # -------------------------------------------------------------------------
    # Lifecycle: Start & Connect
    # -------------------------------------------------------------------------
    def start(self, broker: Optional[str] = None, port: Optional[int] = None, topic: Optional[str] = None) -> Tuple[bool, str]:
        """
        Initializes the Paho MQTT client and starts the background network thread.
        """
        if self._running:
            self.stop()
            time.sleep(0.2)

        if broker:
            self.broker = broker.strip()
        if port is not None:
            self.port = int(port)
        if topic:
            self.topic = topic.strip()

        # Re-generate client ID on new connection
        self.client_id = f"VolTwin_Twin_{uuid.uuid4().hex[:6]}"
        self.last_error_message = ""

        self._record_event("INITIALIZE", f"Setting up MQTT Client (ID: {self.client_id}) for {self.broker}:{self.port} on '{self.topic}'")

        try:
            # Paho MQTT v2 vs v1 instantiation
            if hasattr(mqtt, "CallbackAPIVersion") and hasattr(mqtt.CallbackAPIVersion, "VERSION2"):
                self._client = mqtt.Client(
                    callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
                    client_id=self.client_id,
                    clean_session=True,
                )
            else:
                self._client = mqtt.Client(client_id=self.client_id, clean_session=True)

            # Register Callbacks
            self._client.on_connect = self._on_connect
            self._client.on_disconnect = self._on_disconnect
            self._client.on_message = self._on_message

            # Connect to broker and start background network thread
            self._client.connect(self.broker, self.port, keepalive=self.keepalive)
            self._client.loop_start()
            self._running = True

            self._record_event("LOOP_START", f"Background network loop started for {self.broker}:{self.port}")
            return True, f"Connected to {self.broker}:{self.port}"


        except Exception as e:
            self._running = False
            self._is_broker_connected = False
            self.last_error_message = f"Failed to start MQTT client: {str(e)}"
            self._record_event("ERROR", self.last_error_message)
            return False, self.last_error_message

    def stop(self) -> None:
        """Cleanly unhooks callbacks, disconnects from broker, and stops loop."""
        self._record_event("STOP_REQUEST", f"Stopping client '{self.client_id}'...")
        if self._client:
            try:
                self._client.disconnect()
            except Exception:
                pass
            try:
                self._client.loop_stop()
            except Exception:
                pass
            self._client = None

        self._running = False
        self._is_broker_connected = False
        self._record_event("STOPPED", "MQTT client cleanly stopped and disconnected.")

    # -------------------------------------------------------------------------
    # Callbacks
    # -------------------------------------------------------------------------
    def _on_connect(self, client: Any, userdata: Any, flags: Any, rc: Any, properties: Any = None) -> None:
        """Fires upon broker connection acknowledgment."""
        self.last_connect_time = time.time()
        self.last_rc = rc

        # Handle v2 reason code object vs v1 integer
        rc_code = getattr(rc, "value", rc) if rc is not None else 0
        is_success = False

        if hasattr(rc, "is_failure"):
            is_success = not rc.is_failure
        elif isinstance(rc_code, int):
            is_success = (rc_code == 0)
        elif str(rc).lower() in ["success", "0"]:
            is_success = True
        else:
            is_success = False

        if is_success:
            self._is_broker_connected = True
            self.last_error_message = ""
            # Subscribe to configured topic(s)
            topics = [t.strip() for t in self.topic.split(",") if t.strip()]
            if not topics:
                topics = ["sess/sensor/data"]
            sub_topics = list(topics)
            # Keep silent relay compatibility for ESP32 firmware not yet reflashed to sess/sensor/data
            if "sess/sensor/data" in sub_topics and "bess/sensor/data" not in sub_topics:
                sub_topics.append("bess/sensor/data")
            for t_name in sub_topics:
                client.subscribe(t_name, qos=0)
            joined = ", ".join(f"'{t_name}'" for t_name in topics)
            self._record_event("ON_CONNECT", f"Connected to broker successfully (rc={rc_code}). Subscribed to {joined}.")
        else:
            self._is_broker_connected = False
            error_descs = {
                1: "Connection Refused: Incorrect Protocol Version",
                2: "Connection Refused: Invalid Client Identifier",
                3: "Connection Refused: Server Unavailable",
                4: "Connection Refused: Bad Username or Password",
                5: "Connection Refused: Not Authorized",
            }
            desc = error_descs.get(rc_code, f"Connection Failed with Code {rc_code}")
            self.last_error_message = desc
            self._record_event("CONNECT_REJECTED", f"Broker rejected connection: {desc}")

    def _on_disconnect(self, client: Any, userdata: Any, *args: Any, **kwargs: Any) -> None:
        """Fires when broker connection terminates."""
        self.last_disconnect_time = time.time()
        self._is_broker_connected = False

        # Extract rc depending on v1 vs v2 callback signatures
        rc_val = "Unknown"
        if args:
            # v2 has disconnect_flags as args[0] and rc as args[1]
            if len(args) >= 2:
                rc_val = args[1]
            else:
                rc_val = args[0]
        elif "rc" in kwargs:
            rc_val = kwargs["rc"]

        self._record_event("ON_DISCONNECT", f"Broker disconnected (rc={rc_val}). Status set to DISCONNECTED.")

    def _on_message(self, client: Any, userdata: Any, msg: Any) -> None:
        """Fires when a payload arrives on the subscribed topic."""
        try:
            raw_bytes = msg.payload
            payload_str = raw_bytes.decode("utf-8", errors="replace").strip()

            with self._lock:
                self.frames_received += 1
                self.last_payload = payload_str
                self.last_payload_bytes = len(raw_bytes)
                self.last_payload_chars = len(payload_str)
                self.last_message_time = time.time()

            # Push to queue for consumption
            try:
                self._msg_queue.put_nowait(payload_str)
            except queue.Full:
                pass

            # Ingest into RollingDataStore using detailed parser
            record, diag, _ = parse_sensor_payload_detailed(payload_str)
            if record:
                self.data_store.append(record)
                self.last_parse_status = diag
                self.last_parse_success = True
            else:
                self.last_parse_status = diag
                self.last_parse_success = False

            self._record_event(
                "ON_MESSAGE",
                f"Frame #{self.frames_received} ({len(raw_bytes)}B on '{msg.topic}'): {diag}"
            )


        except Exception as e:
            self.last_error_message = f"Error processing MQTT message: {str(e)}"
            self._record_event("MESSAGE_ERROR", self.last_error_message)

    # -------------------------------------------------------------------------
    # State & Diagnostics Helper Methods
    # -------------------------------------------------------------------------
    def _record_event(self, event_type: str, details: str) -> None:
        """Appends a timestamped log to the in-memory circular event audit trail."""
        timestamp_str = time.strftime("%H:%M:%S", time.localtime())
        self.event_log.append({
            "timestamp": timestamp_str,
            "event": event_type,
            "details": details,
        })

    def get_status(self) -> str:
        """
        Calculates the state-aware hardware link status:
          - "ACTIVE": Broker connected AND received a payload within the last 35 seconds.
          - "STANDBY": Broker connected, but waiting for payload (>35s since last frame or awaiting first frame).
          - "DISCONNECTED": Network thread stopped or broker connection broken.
        """
        is_conn = self._is_broker_connected or (self._client is not None and self._client.is_connected())
        if not self._running or not is_conn:
            return "DISCONNECTED"

        now = time.time()
        if self.last_message_time > 0 and (now - self.last_message_time <= self.stale_timeout_sec):
            return "ACTIVE"
        else:
            return "STANDBY"


    def get_seconds_since_last_message(self) -> Optional[float]:
        """Returns elapsed seconds since last received message, or None if no messages received yet."""
        if self.last_message_time <= 0:
            return None
        return time.time() - self.last_message_time

    def drain_new_messages(self) -> List[str]:
        """Drains all unconsumed raw payloads from the thread-safe queue."""
        messages: List[str] = []
        while not self._msg_queue.empty():
            try:
                messages.append(self._msg_queue.get_nowait())
            except queue.Empty:
                break
        return messages

    def get_event_log_records(self) -> List[Dict[str, str]]:
        """Returns list copy of recent event audit entries."""
        return list(self.event_log)

    def get_recent_events(self, limit: int = 10) -> List[Dict[str, str]]:
        """Returns the most recent event log entries formatted with time, event, and details."""
        records = list(self.event_log)
        recent = records[-limit:] if len(records) > limit else records
        formatted = []
        for r in recent:
            formatted.append({
                "time": r.get("timestamp", "--:--:--"),
                "event": r.get("event", "INFO"),
                "details": r.get("details", ""),
            })
        return formatted

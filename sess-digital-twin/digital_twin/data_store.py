"""
data_store.py - Thread-Safe Circular History & CSV Persistence
=============================================================
Manages in-memory rolling buffers of telemetry readings and provides
thread-safe access for the background receiver and API server.
"""

import os
import csv
import threading
from collections import deque
from typing import List, Dict, Optional, Any
import pandas as pd
from .parser import TelemetryRecord


class RollingDataStore:
    """
    Thread-safe circular queue holding the latest N readings.
    Supports continuous CSV append logging for lab audit and Viva demonstrations.
    """

    def __init__(self, max_samples: int = 500, csv_log_path: Optional[str] = "sess_telemetry_log.csv"):
        self.max_samples = max_samples
        self.csv_log_path = csv_log_path
        self._buffer: deque = deque(maxlen=max_samples)
        self._lock = threading.Lock()
        self._total_ingested = 0

        # Initialize CSV header if path is configured
        if self.csv_log_path and not os.path.exists(self.csv_log_path):
            self._init_csv()

    def _init_csv(self):
        """Creates CSV log file with column headers."""
        try:
            with open(self.csv_log_path, mode="w", newline="", encoding="utf-8") as f:
                writer = csv.writer(f)
                writer.writerow([
                    "timestamp", "time_str", "temperature_c", "humidity_pct",
                    "pressure_hpa", "lux", "voltage_v", "current_ma",
                    "soc_pct", "power_w", "current_direction"
                ])
        except Exception as e:
            print(f"[DataStore Warning] Unable to initialize CSV: {e}")

    def append(self, record: TelemetryRecord) -> None:
        """Appends a new record to the rolling buffer and optional CSV file."""
        if not record:
            return

        with self._lock:
            self._buffer.append(record)
            self._total_ingested += 1

        # Disk write outside buffer lock to prevent blocking reads
        if self.csv_log_path:
            try:
                with open(self.csv_log_path, mode="a", newline="", encoding="utf-8") as f:
                    writer = csv.writer(f)
                    writer.writerow([
                        record.timestamp,
                        record.time_str,
                        record.temperature,
                        record.humidity,
                        record.pressure,
                        record.lux,
                        record.voltage,
                        record.current_ma,
                        record.soc,
                        record.power_w,
                        record.current_direction,
                    ])
            except Exception as e:
                # Log non-fatal disk write error
                pass

    def get_latest(self) -> Optional[TelemetryRecord]:
        """Returns the most recent reading, or None if buffer is empty."""
        with self._lock:
            if not self._buffer:
                return None
            return self._buffer[-1]

    def get_recent(self, n: int = 20) -> List[TelemetryRecord]:
        """Returns the last n readings in chronological order."""
        with self._lock:
            n_clamped = min(n, len(self._buffer))
            return list(self._buffer)[-n_clamped:]

    def get_all(self) -> List[TelemetryRecord]:
        """Returns a snapshot copy of all items currently in the buffer."""
        with self._lock:
            return list(self._buffer)

    def to_dataframe(self) -> pd.DataFrame:
        """Converts buffer snapshot into a Pandas DataFrame."""
        with self._lock:
            records = [r.to_dict() for r in self._buffer]

        if not records:
            return pd.DataFrame()

        df = pd.DataFrame(records)
        df["datetime"] = pd.to_datetime(df["timestamp"], unit="s")
        return df

    def clear(self) -> None:
        """Empties the in-memory buffer."""
        with self._lock:
            self._buffer.clear()
            self._total_ingested = 0

    @property
    def total_count(self) -> int:
        """Total readings ingested since startup."""
        with self._lock:
            return self._total_ingested

    @property
    def buffer_size(self) -> int:
        """Current number of records in memory."""
        with self._lock:
            return len(self._buffer)

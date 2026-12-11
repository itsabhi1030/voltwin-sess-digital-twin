/*
  =============================================================================
  Project: VolTwin — IoT Digital Twin for Renewable Battery Optimization in SESS (Solar Energy Storage System)
  Hardware: ESP32 Development Board + I2C & 1-Wire Sensors
  Protocol: USB Serial + Bluetooth Classic Serial Port Profile (SPP)
  Device Name: SESS_Sensor_Node
  =============================================================================
*/

#include "BluetoothSerial.h"
#include <Adafruit_BME280.h>
#include <Adafruit_INA219.h>
#include <Adafruit_Sensor.h>
#include <BH1750.h>
#include <Wire.h>

#if !defined(CONFIG_BT_ENABLED) || !defined(CONFIG_BLUEDROID_ENABLED)
#error Bluetooth is not enabled! Please run make menuconfig to enable it
#endif

BluetoothSerial SerialBT;
Adafruit_BME280 bme;
BH1750 lightMeter;
Adafruit_INA219 ina219;

// Pin definitions
const int I2C_SDA = 21;
const int I2C_SCL = 22;
const int PIN_DS18B20 = 4; // 1-Wire temperature probes pin

// Battery Pack Specifications (3S NMC 18650)
const float VBAT_MAX = 12.60;
const float VBAT_MIN = 9.00;

bool inaOnline = false;
bool bmeOnline = false;
bool bhOnline = false;

unsigned long lastSendTime = 0;
const unsigned long SEND_INTERVAL_MS = 2000; // 2 seconds

// Check if DS18B20 probes are physically connected on GPIO 4
bool checkDS18B20Connected() {
  pinMode(PIN_DS18B20, OUTPUT);
  digitalWrite(PIN_DS18B20, LOW);
  delayMicroseconds(480);
  pinMode(PIN_DS18B20, INPUT_PULLUP);
  delayMicroseconds(70);
  bool present = (digitalRead(PIN_DS18B20) == LOW);
  delayMicroseconds(410);
  return present;
}

float calculateSoC(float vbat) {
  if (vbat < 0.50)
    return 0.0;
  if (vbat >= VBAT_MAX)
    return 100.0;
  if (vbat <= VBAT_MIN)
    return 0.0;
  float soc = ((vbat - VBAT_MIN) / (VBAT_MAX - VBAT_MIN)) * 100.0;
  return constrain(soc, 0.0, 100.0);
}

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("Initializing VolTwin Sensor Node...");

  // Initialize Bluetooth Classic SPP
  SerialBT.begin("SESS_Sensor_Node");
  Serial.println("Bluetooth device started as: SESS_Sensor_Node");

  // Initialize I2C Bus
  Wire.begin(I2C_SDA, I2C_SCL);

  if (ina219.begin())
    inaOnline = true;
  if (bme.begin(0x76, &Wire) || bme.begin(0x77, &Wire))
    bmeOnline = true;
  if (lightMeter.begin(BH1750::CONTINUOUS_HIGH_RES_MODE))
    bhOnline = true;
}

void loop() {
  unsigned long now = millis();
  if (now - lastSendTime >= SEND_INTERVAL_MS) {
    lastSendTime = now;

    // Re-check for sensors connected during runtime
    if (!inaOnline && ina219.begin())
      inaOnline = true;
    if (!bmeOnline && (bme.begin(0x76, &Wire) || bme.begin(0x77, &Wire)))
      bmeOnline = true;
    if (!bhOnline && lightMeter.begin(BH1750::CONTINUOUS_HIGH_RES_MODE))
      bhOnline = true;
    bool dsOnline = checkDS18B20Connected();

    // Default 0.00 fallback values when disconnected
    float temperature = 0.00;
    float humidity = 0.00;
    float pressure = 0.00;
    float lux = 0.00;
    float vbat = 0.00;
    float current_ma = 0.00;
    float soc = 0.00;

    String disconnectedList = "";

    // 1. Read INA219 (Voltage & Current)
    if (inaOnline) {
      vbat = ina219.getBusVoltage_V();
      current_ma = ina219.getCurrent_mA();
      if (isnan(vbat) || isnan(current_ma) || vbat < 0.10) {
        vbat = 0.00;
        current_ma = 0.00;
        inaOnline = false;
        disconnectedList += "INA219(disconnected) ";
      } else {
        soc = calculateSoC(vbat);
      }
    } else {
      disconnectedList += "INA219(disconnected) ";
    }

    // 2. Read BME280 (Temperature, Humidity, Pressure)
    if (bmeOnline) {
      temperature = bme.readTemperature();
      humidity = bme.readHumidity();
      pressure = bme.readPressure() / 100.0F;
      if (isnan(temperature) || isnan(humidity) || isnan(pressure)) {
        temperature = 0.00;
        humidity = 0.00;
        pressure = 0.00;
        bmeOnline = false;
        disconnectedList += "BME280(disconnected) ";
      }
    } else {
      disconnectedList += "BME280(disconnected) ";
    }

    // 3. Read BH1750 (Solar Lux)
    if (bhOnline) {
      lux = lightMeter.readLightLevel();
      if (isnan(lux) || lux < 0.0) {
        lux = 0.00;
        bhOnline = false;
        disconnectedList += "BH1750(disconnected) ";
      }
    } else {
      disconnectedList += "BH1750(disconnected) ";
    }

    // 4. Check DS18B20 Probes
    if (!dsOnline) {
      disconnectedList += "DS18B20(disconnected) ";
    }

    // Build Status Tag
    String statusTag = "";
    if (disconnectedList.length() > 0) {
      disconnectedList.trim();
      statusTag = "[" + disconnectedList + "]";
    } else {
      statusTag = "[ALL SENSORS LIVE]";
    }

    // Construct Telemetry Frame
    char buffer[200];
    snprintf(
        buffer, sizeof(buffer),
        "T:%.2fC H:%.2f%% P:%.0fhPa Lux:%.0f Vbat:%.2fV I:%.2fmA SoC:%.0f%% %s",
        temperature, humidity, pressure, lux, vbat, current_ma, soc,
        statusTag.c_str());

    // Transmit over Bluetooth Serial & USB Serial simultaneously
    SerialBT.println(buffer);
    Serial.println(buffer);
  }
}
/*
  =============================================================================
  Project: VolTwin — IoT Digital Twin for Renewable Battery Optimization in SESS (Solar Energy Storage System)
  Hardware: ESP32 Dev Board + INA219 + BME280 + BH1750 + DS18B20 Probes
  Protocol: Wi-Fi + MQTT Publisher (PubSubClient) + USB Serial Mirroring
  Broker: broker.hivemq.com (Port 1883)
  Topic: sess/sensor/data
  Transmit Interval: 30 Seconds
  =============================================================================
*/

#include <WiFi.h>
#include <PubSubClient.h>
#include <Wire.h>
#include <Adafruit_BME280.h>
#include <Adafruit_INA219.h>
#include <Adafruit_Sensor.h>
#include <BH1750.h>

// -----------------------------------------------------------------------------
// 1. Wi-Fi & MQTT Configuration (Update with your Wi-Fi credentials)
// -----------------------------------------------------------------------------
const char* WIFI_SSID = "YOUR_WIFI_NAME";          // Enter your Wi-Fi or Mobile Hotspot SSID
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";  // Enter your Wi-Fi Password

const char* MQTT_BROKER = "broker.hivemq.com";
const int MQTT_PORT = 1883;
const char* MQTT_TOPIC = "sess/sensor/data";

WiFiClient espClient;
PubSubClient mqttClient(espClient);

// -----------------------------------------------------------------------------
// 2. Sensors & Pin Definitions
// -----------------------------------------------------------------------------
const int I2C_SDA = 21;
const int I2C_SCL = 22;
const int PIN_DS18B20 = 4; // 1-Wire temperature probe pin

Adafruit_BME280 bme;
BH1750 lightMeter;
Adafruit_INA219 ina219;

// Battery Pack Specifications (3S NMC 18650)
const float VBAT_MAX = 12.60;
const float VBAT_MIN = 9.00;

bool inaOnline = false;
bool bmeOnline = false;
bool bhOnline = false;

unsigned long lastSendTime = 0;
const unsigned long SEND_INTERVAL_MS = 30000; // 30-second cycle

// Check if DS18B20 1-Wire probe is connected on GPIO 4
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
  if (vbat < 0.50) return 0.0;
  if (vbat >= VBAT_MAX) return 100.0;
  if (vbat <= VBAT_MIN) return 0.0;
  float soc = ((vbat - VBAT_MIN) / (VBAT_MAX - VBAT_MIN)) * 100.0;
  return constrain(soc, 0.0, 100.0);
}

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;
  Serial.print("Connecting to Wi-Fi: ");
  Serial.println(WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  int attempts = 0;
  while (WiFi.status() != WL_CONNECTED && attempts < 20) {
    delay(500);
    Serial.print(".");
    attempts++;
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\n[Wi-Fi] Connected! IP: " + WiFi.localIP().toString());
  } else {
    Serial.println("\n[Wi-Fi] Failed to connect. Check credentials / hotspot.");
  }
}

void connectMQTT() {
  while (!mqttClient.connected()) {
    if (WiFi.status() != WL_CONNECTED) connectWiFi();
    Serial.print("[MQTT] Connecting to broker: ");
    Serial.println(MQTT_BROKER);
    String clientId = "ESP32_SESS_" + String(random(0xffff), HEX);
    if (mqttClient.connect(clientId.c_str())) {
      Serial.println("[MQTT] Connected successfully as: " + clientId);
    } else {
      Serial.print("[MQTT] Failed, rc=");
      Serial.print(mqttClient.state());
      Serial.println(" (Retrying in 4 seconds...)");
      delay(4000);
    }
  }
}

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("\n=== VolTwin SESS IoT Node (MQTT + Wi-Fi) ===");

  Wire.begin(I2C_SDA, I2C_SCL);

  if (ina219.begin()) {
    inaOnline = true;
    Serial.println("[Sensor] INA219 Current/Voltage Shunt OK");
  } else {
    Serial.println("[Sensor] INA219 Not Detected");
  }

  if (bme.begin(0x76, &Wire) || bme.begin(0x77, &Wire)) {
    bmeOnline = true;
    Serial.println("[Sensor] BME280 Ambient Sensor OK");
  } else {
    Serial.println("[Sensor] BME280 Not Detected");
  }

  if (lightMeter.begin(BH1750::CONTINUOUS_HIGH_RES_MODE)) {
    bhOnline = true;
    Serial.println("[Sensor] BH1750 Lux Sensor OK");
  } else {
    Serial.println("[Sensor] BH1750 Not Detected");
  }

  connectWiFi();
  mqttClient.setServer(MQTT_BROKER, MQTT_PORT);
}

void loop() {
  if (WiFi.status() == WL_CONNECTED) {
    if (!mqttClient.connected()) {
      connectMQTT();
    }
    mqttClient.loop();
  }

  unsigned long now = millis();
  if (now - lastSendTime >= SEND_INTERVAL_MS || lastSendTime == 0) {
    lastSendTime = now;

    // Runtime sensor discovery check
    if (!inaOnline && ina219.begin()) inaOnline = true;
    if (!bmeOnline && (bme.begin(0x76, &Wire) || bme.begin(0x77, &Wire))) bmeOnline = true;
    if (!bhOnline && lightMeter.begin(BH1750::CONTINUOUS_HIGH_RES_MODE)) bhOnline = true;
    bool dsOnline = checkDS18B20Connected();

    float temperature = 0.00;
    float humidity = 0.00;
    float pressure = 0.00;
    float lux = 0.00;
    float vbat = 0.00;
    float current_ma = 0.00;
    float soc = 0.00;
    String disconnectedList = "";

    // 1. INA219 Read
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

    // 2. BME280 Read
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

    // 3. BH1750 Lux Read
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

    // 4. DS18B20 Probes
    if (!dsOnline) {
      disconnectedList += "DS18B20(disconnected) ";
    }

    String statusTag = "";
    if (disconnectedList.length() > 0) {
      disconnectedList.trim();
      statusTag = "[" + disconnectedList + "]";
    } else {
      statusTag = "[ALL SENSORS LIVE]";
    }

    char buffer[220];
    snprintf(
      buffer, sizeof(buffer),
      "T:%.2fC H:%.2f%% P:%.0fhPa Lux:%.0f Vbat:%.2fV I:%.2fmA SoC:%.0f%% %s",
      temperature, humidity, pressure, lux, vbat, current_ma, soc,
      statusTag.c_str()
    );

    // Always output to USB Serial
    Serial.println(buffer);

    // Publish to MQTT if connected
    if (mqttClient.connected()) {
      bool published = mqttClient.publish(MQTT_TOPIC, buffer);
      if (published) {
        Serial.println("[MQTT -> " + String(MQTT_TOPIC) + "] Published successfully!");
      } else {
        Serial.println("[MQTT Error] Publish failed.");
      }
    }
  }
}

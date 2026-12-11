// Filament-wiel — losse RFID/NFC-lezer met een ESP32 en een PN532.
//
// Leest het ID (UID) van elke 13,56 MHz-tag (NTAG-stickers, MIFARE Classic zoals de tags in
// Bambu-spools) en stuurt het naar Filament-wiel: POST /api/scan {"uid": "...", "source": "..."}.
// Elke open browser met Filament-wiel springt dan naar het filament en draait het wiel ernaartoe.
//
// Benodigd
//   • ESP32-devboard (bv. ESP32-DevKitC / WROOM-32)
//   • PN532-module (bv. "PN532 NFC RFID V3", rood), DIP-schakelaars op I2C: SW1 = ON, SW2 = OFF
//   • Arduino IDE met ESP32-boardpakket, en bibliotheek "Adafruit PN532" (Bibliotheekbeheer)
//
// Bedrading (PN532 → ESP32)
//   VCC → 3V3   GND → GND   SDA → GPIO21   SCL → GPIO22   IRQ → GPIO4   RSTO → GPIO5
//
// LED op het board: 1× kort knipperen = bekende tag, 3× = onbekende tag (koppel hem in de app),
// lang aan = server niet bereikbaar.
//
// Let op: dit voorbeeld is niet op echte hardware getest. Pas de instellingen hieronder aan.

#include <WiFi.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <Adafruit_PN532.h>

// ---------- instellingen ----------
const char* WIFI_SSID     = "mijn-wifi";
const char* WIFI_PASSWORD = "wifi-wachtwoord";
// Adres van Filament-wiel in je thuisnetwerk (geen login nodig vanuit het thuisnetwerk).
const char* SCAN_URL      = "http://192.168.1.10:8090/api/scan";
// Alleen nodig als de lezer via internet (cloudflared) stuurt: zelfde waarde als SCANNER_TOKEN.
const char* SCANNER_TOKEN = "";
const char* SCANNER_NAME  = "werkbank";   // verschijnt als bron in de app
const unsigned long SAME_TAG_PAUSE_MS = 2500;  // zelfde tag niet herhaald sturen
// -----------------------------------

#define PN532_IRQ   4
#define PN532_RESET 5
#ifndef LED_BUILTIN
#define LED_BUILTIN 2
#endif

Adafruit_PN532 nfc(PN532_IRQ, PN532_RESET);
String lastUid;
unsigned long lastSeen = 0;

void blink(int times, int ms = 80) {
  for (int i = 0; i < times; i++) {
    digitalWrite(LED_BUILTIN, HIGH); delay(ms);
    digitalWrite(LED_BUILTIN, LOW);  delay(ms);
  }
}

void connectWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("WiFi verbinden");
  for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) { delay(250); Serial.print("."); }
  Serial.println(WiFi.status() == WL_CONNECTED ? " ok: " + WiFi.localIP().toString() : " mislukt");
}

// 0 = onbekende tag, 1 = bekende tag, -1 = fout
int sendScan(const String& uid) {
  connectWifi();
  if (WiFi.status() != WL_CONNECTED) return -1;
  HTTPClient http;
  http.setTimeout(4000);
  if (!http.begin(SCAN_URL)) return -1;
  http.addHeader("Content-Type", "application/json");
  if (strlen(SCANNER_TOKEN)) http.addHeader("X-Scanner-Token", SCANNER_TOKEN);
  String body = String("{\"uid\":\"") + uid + "\",\"source\":\"" + SCANNER_NAME + "\"}";
  int code = http.POST(body);
  String reply = code > 0 ? http.getString() : "";
  http.end();
  Serial.printf("POST %s → %d %s\n", uid.c_str(), code, reply.c_str());
  if (code != 200) return -1;
  return reply.indexOf("\"known\":true") >= 0 ? 1 : 0;
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);
  connectWifi();
  nfc.begin();
  uint32_t version = nfc.getFirmwareVersion();
  if (!version) {
    Serial.println("Geen PN532 gevonden: controleer bedrading en DIP-schakelaars (I2C).");
    while (true) blink(1, 500);
  }
  Serial.printf("PN532 firmware %d.%d\n", (version >> 16) & 0xFF, (version >> 8) & 0xFF);
  nfc.SAMConfig();
  Serial.println("Klaar: houd een tag tegen de lezer.");
}

void loop() {
  uint8_t uid[10];
  uint8_t len = 0;
  if (!nfc.readPassiveTargetID(PN532_MIFARE_ISO14443A, uid, &len, 200)) return;

  String hex;
  for (uint8_t i = 0; i < len; i++) {
    if (uid[i] < 0x10) hex += "0";
    hex += String(uid[i], HEX);
  }
  hex.toUpperCase();

  unsigned long now = millis();
  if (hex == lastUid && now - lastSeen < SAME_TAG_PAUSE_MS) { lastSeen = now; return; }
  lastUid = hex;
  lastSeen = now;

  int result = sendScan(hex);
  if (result == 1) blink(1, 120);
  else if (result == 0) blink(3);
  else { digitalWrite(LED_BUILTIN, HIGH); delay(1000); digitalWrite(LED_BUILTIN, LOW); }
}

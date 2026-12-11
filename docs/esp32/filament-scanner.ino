// Filament-wiel — losse RFID/NFC-lezer met een ESP32 en een PN532.
//
// Leest het ID (UID) van elke 13,56 MHz-tag (NTAG-stickers, MIFARE Classic zoals de tags in
// Bambu-spools) en stuurt het naar Filament-wiel: POST /api/scan {"uid": "...", "source": "..."}.
// Elke open browser met Filament-wiel springt dan naar het filament en draait het wiel ernaartoe.
//
// Bambu Lab-spools (READ_BAMBU = true): de lezer leidt de sectorsleutels af uit de UID (HKDF-SHA256,
// zoals gedocumenteerd door de Bambu Research Group, github.com/Bambu-Research-Group/RFID-Tag-Guide),
// leest sectoren 0–4 en stuurt de blokken mee: {"uid": "...", "blocks": {"1": "32 hex", ...}}.
// De app toont dan materiaal, kleur, gewicht en temperaturen en kan er een filament van maken.
// Alleen lezen: de tags zijn ondertekend en worden niet beschreven.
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
#include "mbedtls/md.h"

// ---------- instellingen ----------
const char* WIFI_SSID     = "mijn-wifi";
const char* WIFI_PASSWORD = "wifi-wachtwoord";
// Adres van Filament-wiel in je thuisnetwerk (geen login nodig vanuit het thuisnetwerk).
const char* SCAN_URL      = "http://192.168.1.10:8090/api/scan";
// Alleen nodig als de lezer via internet (cloudflared) stuurt: zelfde waarde als SCANNER_TOKEN.
const char* SCANNER_TOKEN = "";
const char* SCANNER_NAME  = "werkbank";   // verschijnt als bron in de app
const unsigned long SAME_TAG_PAUSE_MS = 2500;  // zelfde tag niet herhaald sturen
const bool READ_BAMBU = true;              // Bambu-spooltags uitlezen (alleen MIFARE Classic, 4-byte UID)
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

// ---------- Bambu-tags ----------
// HKDF-SHA256 (RFC 5869): ikm = UID, salt = master, info = "RFID-A\0", 16 × 6 bytes sleutel A.
static const uint8_t BAMBU_MASTER[16] = {0x9a,0x75,0x9c,0xf2,0xc4,0xf7,0xca,0xff,0x22,0x2c,0xb9,0x76,0x9b,0x41,0xbc,0x96};
static const uint8_t BAMBU_INFO[7] = {'R','F','I','D','-','A',0};
static const uint8_t BAMBU_BLOCKS[] = {1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14, 16, 17};

void bambuKeys(const uint8_t* uid, uint8_t len, uint8_t keys[16][6]) {
  const mbedtls_md_info_t* sha = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  uint8_t prk[32], t[32], okm[96], msg[32 + sizeof(BAMBU_INFO) + 1];
  mbedtls_md_hmac(sha, BAMBU_MASTER, sizeof(BAMBU_MASTER), uid, len, prk);
  size_t tlen = 0, got = 0;
  for (uint8_t i = 1; got < sizeof(okm); i++) {
    size_t m = 0;
    memcpy(msg, t, tlen); m += tlen;
    memcpy(msg + m, BAMBU_INFO, sizeof(BAMBU_INFO)); m += sizeof(BAMBU_INFO);
    msg[m++] = i;
    mbedtls_md_hmac(sha, prk, sizeof(prk), msg, m, t);
    tlen = 32;
    size_t n = min((size_t)32, sizeof(okm) - got);
    memcpy(okm + got, t, n); got += n;
  }
  for (int k = 0; k < 16; k++) memcpy(keys[k], okm + k * 6, 6);
}

// Leest de Bambu-blokken; geeft JSON ',"blocks":{...}' terug, of "" als het geen Bambu-tag is.
String readBambu(uint8_t* uid, uint8_t len) {
  if (!READ_BAMBU || len != 4) return "";
  uint8_t keys[16][6];
  bambuKeys(uid, len, keys);
  String json = ",\"blocks\":{";
  int lastSector = -1, n = 0;
  for (uint8_t b : BAMBU_BLOCKS) {
    int sector = b / 4;
    if (sector != lastSector) {
      if (!nfc.mifareclassic_AuthenticateBlock(uid, len, b, 0, keys[sector])) {
        // Geen Bambu-sleutel (gewone MIFARE-tag): stoppen. Na een mislukte login moet de tag opnieuw
        // geselecteerd worden; de volgende loop() doet dat vanzelf.
        return n ? json + "}" : "";
      }
      lastSector = sector;
    }
    uint8_t data[16];
    if (!nfc.mifareclassic_ReadDataBlock(b, data)) continue;
    char hex[33];
    for (int i = 0; i < 16; i++) sprintf(hex + i * 2, "%02x", data[i]);
    json += String(n++ ? "," : "") + "\"" + b + "\":\"" + hex + "\"";
  }
  return n ? json + "}" : "";
}

// 0 = onbekende tag, 1 = bekende tag, -1 = fout
int sendScan(const String& uid, const String& extra = "") {
  connectWifi();
  if (WiFi.status() != WL_CONNECTED) return -1;
  HTTPClient http;
  http.setTimeout(4000);
  if (!http.begin(SCAN_URL)) return -1;
  http.addHeader("Content-Type", "application/json");
  if (strlen(SCANNER_TOKEN)) http.addHeader("X-Scanner-Token", SCANNER_TOKEN);
  String body = String("{\"uid\":\"") + uid + "\",\"source\":\"" + SCANNER_NAME + "\"" + extra + "}";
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

  String extra = readBambu(uid, len);
  if (extra.length()) Serial.println("Bambu-tag gelezen");
  int result = sendScan(hex, extra);
  if (result == 1) blink(1, 120);
  else if (result == 0) blink(3);
  else { digitalWrite(LED_BUILTIN, HIGH); delay(1000); digitalWrite(LED_BUILTIN, LOW); }
}

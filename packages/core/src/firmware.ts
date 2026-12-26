import type { Finding, Project } from './types.ts'
import type { Op } from './ops.ts'
import { mcuInfo, type McuInfo } from './mcu.ts'
import { isGround, isRail } from './erc.ts'

export interface PinUse { signal: string; macro: string; label: string; pin: string; code: string; peers: string[]; caution?: string }
export interface McuPins { ref: string; componentId: string; info: McuInfo; pins: PinUse[] }

const macro = (n: string) => 'PIN_' + n.toUpperCase().replace(/\+/g, 'P').replace(/-/g, 'N').replace(/[^A-Z0-9]+/g, '_')
const SYSTEM = /^(EN|BOOT|RESET|RUN|XTAL|XIN|XOUT|AREF|STRAP_|USB_|QSPI|SWCLK|SWDIO|\+1V1|MISO$|MOSI$|SCK$)/

/** What the board really wires to the controller, read from the netlist. */
export function mcuPins(p: Project): McuPins | undefined {
  const c = Object.values(p.components).find(x => p.parts[x.part] && mcuInfo(p.parts[x.part])); if (!c) return undefined
  const d = p.parts[c.part], info = mcuInfo(d)!, pins: PinUse[] = []
  for (const n of Object.values(p.nets)) {
    if (isGround(n) || isRail(n) || SYSTEM.test(n.name)) continue
    const q = n.pins.find(x => x[0] === c.id), pin = q && d.pins.find(x => x.num === q[1]), code = pin && info.code(pin)
    if (!pin || code === undefined) continue
    pins.push({ signal: n.name, macro: macro(n.name), label: pin.name, pin: pin.num, code, peers: [...new Set(n.pins.filter(x => x[0] !== c.id).map(x => p.components[x[0]].ref))], caution: info.caution(pin)?.text })
  }
  return { ref: c.ref, componentId: c.id, info, pins: pins.sort((a, b) => a.signal.localeCompare(b.signal)) }
}
export const pinTable = (m: McuPins) => Object.fromEntries(m.pins.map(q => [q.macro, q.code]))

function pinsHeader(p: Project, m: McuPins) {
  const w = Math.max(...m.pins.map(q => q.macro.length), 8)
  return `// Generated from the ${p.name} schematic. Edit the schematic, not this file.\n#pragma once\n\n${m.pins.map(q => `#define ${q.macro.padEnd(w)} ${q.code.padEnd(3)} // ${q.label} to ${q.peers.join(', ') || 'nothing yet'}`).join('\n')}\n`
}

/** Writes a complete starting project for exactly the parts on this board. */
export function generateFirmware(p: Project): Op[] {
  const m = mcuPins(p); if (!m) return []
  const on = (re: RegExp) => Object.values(p.components).find(c => re.test(c.part) || re.test(c.value)), sig = new Set(m.pins.map(q => q.signal)), esp = /^esp32/.test(m.info.family), avr = m.info.family === 'atmega328p'
  const sht = on(/SHT4x/), scd = on(/SCD4[01]/), bme = on(/BME280/), imu = on(/LSM6DS/), oled = on(/OLED/), ina = on(/INA219/), rgb = on(/WS2812/), i2c = sig.has('I2C_SDA')
  const inc: string[] = ['#include <Arduino.h>'], glob: string[] = [], setup: string[] = [], loop: string[] = [], deps: string[] = [], fields: [string, string, number][] = []
  if (i2c) inc.push('#include <Wire.h>')
  if (sht || scd) inc.push('#include "sensirion.h"')
  inc.push('#include "pins.h"')
  setup.push('Serial.begin(115200);')
  if (i2c) setup.push(avr ? 'Wire.begin();' : m.info.family === 'rp2040' ? 'Wire.setSDA(PIN_I2C_SDA);\n  Wire.setSCL(PIN_I2C_SCL);\n  Wire.begin();' : 'Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);')
  if (sht) { glob.push('float temperatureC = NAN, humidityPct = NAN;'); loop.push('sht4xRead(temperatureC, humidityPct);'); fields.push(['temperature_c', 'temperatureC', 2], ['humidity_pct', 'humidityPct', 1]) }
  if (scd) { glob.push(`uint16_t co2Ppm = 0;${sht ? '' : '\nfloat temperatureC = NAN, humidityPct = NAN;'}`); setup.push('scd4xStart();'); loop.push(sht ? 'float unusedT, unusedRh;\n  scd4xRead(co2Ppm, unusedT, unusedRh);' : 'scd4xRead(co2Ppm, temperatureC, humidityPct);'); fields.push(['co2_ppm', 'co2Ppm', 0]); if (!sht) fields.push(['temperature_c', 'temperatureC', 2], ['humidity_pct', 'humidityPct', 1]) }
  if (bme) { inc.splice(1, 0, '#include <Adafruit_BME280.h>'); deps.push('adafruit/Adafruit BME280 Library'); glob.push('Adafruit_BME280 bme;\nbool bmeReady = false;\nfloat pressureHpa = NAN;'); setup.push('bmeReady = bme.begin(0x76);\n  if (!bmeReady) Serial.println(F("BME280 did not answer at 0x76"));'); loop.push('if (bmeReady) pressureHpa = bme.readPressure() / 100.0F;'); fields.push(['pressure_hpa', 'pressureHpa', 1]) }
  if (imu) { glob.push(`// LSM6DS3TR-C registers: CTRL1_XL 0x10, OUTX_L_XL 0x28.
static const uint8_t IMU_ADDR = 0x6A;
float accelG[3] = {NAN, NAN, NAN};

static void imuWrite(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(IMU_ADDR);
  Wire.write(reg);
  Wire.write(value);
  Wire.endTransmission();
}

static void imuRead() {
  Wire.beginTransmission(IMU_ADDR);
  Wire.write((uint8_t)0x28);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(IMU_ADDR, (uint8_t)6) != 6) return;
  for (int i = 0; i < 3; i++) {
    uint8_t lo = Wire.read();
    uint8_t hi = Wire.read();
    accelG[i] = (int16_t)((hi << 8) | lo) * 0.000061F;  // 2 g range, 0.061 mg per count
  }
}`); setup.push('imuWrite(0x10, 0x40);  // accelerometer on, 104 Hz, 2 g'); loop.push('imuRead();'); fields.push(['accel_x_g', 'accelG[0]', 3], ['accel_y_g', 'accelG[1]', 3], ['accel_z_g', 'accelG[2]', 3]) }
  if (ina) { glob.push(`static const uint8_t INA_ADDR = 0x40;
float busVolts = NAN, loadMilliamps = NAN;

static bool inaRead(uint8_t reg, int16_t &out) {
  Wire.beginTransmission(INA_ADDR);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0 || Wire.requestFrom(INA_ADDR, (uint8_t)2) != 2) return false;
  uint8_t hi = Wire.read();
  uint8_t lo = Wire.read();
  out = (int16_t)((hi << 8) | lo);
  return true;
}`); loop.push('int16_t raw;\n  if (inaRead(0x01, raw)) loadMilliamps = raw * 0.01F / 0.1F;  // 10 uV per count across 0.1 ohm\n  if (inaRead(0x02, raw)) busVolts = ((uint16_t)raw >> 3) * 0.004F;'); fields.push(['bus_v', 'busVolts', 2], ['load_ma', 'loadMilliamps', 1]) }
  if (sig.has('VBAT_SENSE')) { glob.push('float batteryVolts = NAN;'); loop.push(esp ? 'batteryVolts = analogReadMilliVolts(PIN_VBAT_SENSE) * 2 / 1000.0F;  // equal 1M divider' : `batteryVolts = analogRead(PIN_VBAT_SENSE) * 3.3F * 2 / 1023;`); fields.push(['battery_v', 'batteryVolts', 2]) }
  for (const q of m.pins) if (/^ANALOG/.test(q.signal)) { const v = q.signal.toLowerCase() + 'Raw'; glob.push(`int ${v} = 0;`); loop.push(`${v} = analogRead(${q.macro});`); fields.push([q.signal.toLowerCase(), v, 0]) }
  for (const q of m.pins) if (/^(USER|BUTTON)\d*$/.test(q.signal)) { setup.push(`pinMode(${q.macro}, INPUT_PULLUP);`); fields.push([q.signal.toLowerCase() + '_pressed', `(digitalRead(${q.macro}) == LOW ? 1 : 0)`, 0]) }
  for (const q of m.pins) if (/^LOAD\d*$/.test(q.signal)) setup.push(`pinMode(${q.macro}, OUTPUT);\n  digitalWrite(${q.macro}, LOW);  // load off until told otherwise`)
  if (rgb) { inc.splice(1, 0, '#include <Adafruit_NeoPixel.h>'); deps.push('adafruit/Adafruit NeoPixel'); glob.push('Adafruit_NeoPixel pixel(1, PIN_RGB_DATA, NEO_GRB + NEO_KHZ800);'); setup.push('pixel.begin();\n  pixel.setPixelColor(0, pixel.Color(0, 12, 4));\n  pixel.show();') }
  if (sig.has('BUZZER')) setup.push('tone(PIN_BUZZER, 2700, 60);  // one short beep says the board started')
  if (sig.has('MOTOR_AIN1')) { glob.push(`/// Runs one motor from -255 (full reverse) to 255 (full forward).
void drive(uint8_t in1, uint8_t in2, int speed) {
  speed = constrain(speed, -255, 255);
  analogWrite(in1, speed > 0 ? speed : 0);
  analogWrite(in2, speed < 0 ? -speed : 0);
}`); setup.push('const uint8_t motorPins[] = {PIN_MOTOR_AIN1, PIN_MOTOR_AIN2, PIN_MOTOR_BIN1, PIN_MOTOR_BIN2, PIN_MOTOR_SLEEP};\n  for (uint8_t pin : motorPins) pinMode(pin, OUTPUT);\n  pinMode(PIN_MOTOR_FAULT, INPUT_PULLUP);\n  drive(PIN_MOTOR_AIN1, PIN_MOTOR_AIN2, 0);\n  drive(PIN_MOTOR_BIN1, PIN_MOTOR_BIN2, 0);\n  digitalWrite(PIN_MOTOR_SLEEP, HIGH);  // wake the driver with both motors stopped'); fields.push(['motor_fault', '(digitalRead(PIN_MOTOR_FAULT) == LOW ? 1 : 0)', 0]) }
  if (sig.has('STATUS')) { setup.push('pinMode(PIN_STATUS, OUTPUT);'); loop.push('digitalWrite(PIN_STATUS, !digitalRead(PIN_STATUS));') }
  if (oled) { inc.splice(1, 0, '#include <U8g2lib.h>'); deps.push('olikraus/U8g2'); glob.push(`U8G2_SSD1306_128X64_NONAME_1_HW_I2C screen(U8G2_R0, U8X8_PIN_NONE);`); setup.push('screen.begin();'); loop.push(`screen.firstPage();
  do {
    screen.setFont(u8g2_font_6x12_tr);
${fields.slice(0, 5).map(([k, v, d], i) => `    screen.setCursor(0, ${11 + i * 12});\n    screen.print(F("${k.replace(/_/g, ' ')} "));\n    screen.print(${v}${d ? `, ${d}` : ''});`).join('\n')}
  } while (screen.nextPage());`) }
  const report = `static void report(Print &out) {\n  out.print('{');\n${fields.map(([k, v, d], i) => `  out.print(F("${i ? ',' : ''}\\"${k}\\":"));\n  ${d ? `if (isnan(${v})) out.print(F("null")); else out.print(${v}, ${d});` : `out.print(${v});`}`).join('\n')}\n  out.println('}');\n}`
  if (esp) { inc.splice(1, 0, '#include <WiFi.h>', '#include <WebServer.h>', '#include <StreamString.h>', '#if __has_include("secrets.h")', '#include "secrets.h"', '#endif'); glob.push('WebServer server(80);'); setup.push(`#ifdef WIFI_SSID
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  server.on("/", [] { StreamString body; report(body); server.send(200, "application/json", body); });
  server.begin();
#else
  Serial.println(F("Wi-Fi is off. Copy secrets.example.h to secrets.h to turn it on."));
#endif`) }
  const main = `// ${p.name}\n${inc.join('\n')}\n\nstatic const uint32_t REPORT_EVERY_MS = ${scd ? 5000 : 2000};\n${glob.join('\n\n')}\n\n${report}\n\nstatic void sample() {\n  ${loop.join('\n  ')}\n  report(Serial);\n}\n\nvoid setup() {\n  ${setup.join('\n  ')}\n}\n\nvoid loop() {\n${esp ? '#ifdef WIFI_SSID\n  server.handleClient();\n#endif\n' : ''}  static uint32_t last = 0;\n  if (millis() - last >= REPORT_EVERY_MS) {\n    last = millis();\n    sample();\n  }\n}\n`
  const files: Record<string, string> = { 'src/pins.h': pinsHeader(p, m), 'src/main.cpp': main }
  if (sht || scd) files['src/sensirion.h'] = SENSIRION(!!sht, !!scd)
  if (esp) files['src/secrets.example.h'] = '#pragma once\n#define WIFI_SSID "your-network"\n#define WIFI_PASSWORD "your-password"\n'
  files['platformio.ini'] = `[env:${m.info.family}]\nplatform = ${m.info.pio.platform}\nboard = ${m.info.pio.board}\nframework = arduino\nmonitor_speed = 115200\n${m.info.family === 'esp32s3' ? 'build_flags = -DARDUINO_USB_MODE=1 -DARDUINO_USB_CDC_ON_BOOT=1\n' : ''}${deps.length ? `lib_deps =\n${deps.map(d => '  ' + d).join('\n')}\n` : ''}`
  return [...Object.entries(files).map(([path, content]): Op => ({ op: 'set_file', path, content })), { op: 'set_firmware', patch: { framework: 'arduino', target: m.info.family, syncedPins: pinTable(m) } }]
}

const SENSIRION = (sht: boolean, scd: boolean) => `// Small drivers for the Sensirion parts on this board. Every word on the bus carries a CRC-8.
#pragma once
#include <Arduino.h>
#include <Wire.h>

static uint8_t sensirionCrc(const uint8_t *data) {
  uint8_t crc = 0xFF;
  for (int i = 0; i < 2; i++) {
    crc ^= data[i];
    for (int bit = 0; bit < 8; bit++) crc = crc & 0x80 ? (crc << 1) ^ 0x31 : crc << 1;
  }
  return crc;
}

static bool sensirionWords(uint8_t address, uint16_t *words, uint8_t count) {
  const uint8_t want = count * 3;
  if (Wire.requestFrom(address, want) != want) return false;
  for (uint8_t i = 0; i < count; i++) {
    uint8_t data[2];
    data[0] = Wire.read();
    data[1] = Wire.read();
    if ((uint8_t)Wire.read() != sensirionCrc(data)) return false;
    words[i] = ((uint16_t)data[0] << 8) | data[1];
  }
  return true;
}
${sht ? `
/// Reads the SHT4x at 0x44 with its high-precision command. Leaves the values alone if the read fails.
static bool sht4xRead(float &celsius, float &humidity) {
  Wire.beginTransmission(0x44);
  Wire.write((uint8_t)0xFD);
  if (Wire.endTransmission() != 0) return false;
  delay(10);
  uint16_t raw[2];
  if (!sensirionWords(0x44, raw, 2)) return false;
  celsius = -45.0F + 175.0F * raw[0] / 65535.0F;
  humidity = constrain(-6.0F + 125.0F * raw[1] / 65535.0F, 0.0F, 100.0F);
  return true;
}
` : ''}${scd ? `
static bool scd4xCommand(uint16_t command) {
  Wire.beginTransmission(0x62);
  Wire.write((uint8_t)(command >> 8));
  Wire.write((uint8_t)(command & 0xFF));
  return Wire.endTransmission() == 0;
}

/// Starts periodic measurement. A new value is ready every 5 seconds.
static bool scd4xStart() { return scd4xCommand(0x21B1); }

/// Reads the SCD4x at 0x62 when it has a new value.
static bool scd4xRead(uint16_t &ppm, float &celsius, float &humidity) {
  uint16_t ready, raw[3];
  if (!scd4xCommand(0xE4B8)) return false;
  delay(1);
  if (!sensirionWords(0x62, &ready, 1) || (ready & 0x07FF) == 0) return false;
  if (!scd4xCommand(0xEC05)) return false;
  delay(1);
  if (!sensirionWords(0x62, raw, 3)) return false;
  ppm = raw[0];
  celsius = -45.0F + 175.0F * raw[1] / 65535.0F;
  humidity = 100.0F * raw[2] / 65535.0F;
  return true;
}
` : ''}`

export interface Drift { macro: string; was?: string; now?: string; label?: string; uses: { file: string; line: number; text: string }[] }

/** Compares the wiring with what the code was last generated for, and finds every affected line. */
export function firmwareDrift(p: Project): { drift: Drift[]; findings: Finding[] } {
  const m = mcuPins(p); if (!m || !Object.keys(p.firmware.files).length) return { drift: [], findings: [] }
  const now = pinTable(m), was = p.firmware.syncedPins, drift: Drift[] = [], findings: Finding[] = []
  const lines = Object.entries(p.firmware.files).filter(([f]) => /\.(c|cc|cpp|h|hpp|ino|rs)$/.test(f) && !/pins\.h$/.test(f)).flatMap(([file, s]) => s.split('\n').map((text, i) => ({ file, line: i + 1, text })))
  const uses = (k: string) => lines.filter(l => new RegExp(`\\b${k}\\b`).test(l.text)).map(l => ({ ...l, text: l.text.trim() }))
  for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) if (was[k] !== now[k]) drift.push({ macro: k, was: was[k], now: now[k], label: m.pins.find(q => q.macro === k)?.label, uses: uses(k) })
  for (const d of drift) findings.push({ id: 'pin-drift:' + d.macro, rule: 'pin-drift', severity: d.now === undefined && d.uses.length ? 'error' : 'warning', title: d.now === undefined ? `${d.macro} is no longer wired` : d.was === undefined ? `${d.macro} is new in the schematic` : `${d.macro} moved from ${d.was} to ${d.now}`, detail: d.uses.length ? `Used in ${d.uses.map(u => `${u.file}:${u.line}`).join(', ')}.` : 'No code uses it yet.', fix: 'Update pins.h from the schematic.' })
  const codes = new Map(m.pins.map(q => [q.code, q]))
  for (const l of lines) for (const c of l.text.matchAll(/\b(pinMode|digitalWrite|digitalRead|analogRead|analogWrite|attachInterrupt)\s*\(\s*(\d+|A\d)\b/g)) { const q = codes.get(c[2]); findings.push({ id: `raw-pin:${l.file}:${l.line}:${c[2]}`, rule: 'raw-pin', severity: q ? 'info' : 'warning', title: q ? `${l.file}:${l.line} uses pin ${c[2]} directly` : `${l.file}:${l.line} uses pin ${c[2]}, which is not wired`, detail: q ? `Use ${q.macro} so the code follows the schematic.` : 'Nothing on this board connects to that pin.' }) }
  return { drift, findings }
}
export function syncPins(p: Project): Op[] { const m = mcuPins(p); return m ? [{ op: 'set_file', path: 'src/pins.h', content: pinsHeader(p, m) }, { op: 'set_firmware', patch: { syncedPins: pinTable(m) } }] : [] }

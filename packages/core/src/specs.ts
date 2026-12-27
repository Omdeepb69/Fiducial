import type { PartDef, Spec, SpecKey, SpiceModel } from './types.ts'

/**
 * Ratings read from manufacturer datasheets. Each row carries the page and the line it came from.
 * A part that is missing here has no rating on file, and the checks say so instead of assuming one.
 */
type Row = Partial<Omit<Spec, 'confidence' | 'source' | 'url'>> & { page: number; quote: string; unit: string }
interface Sheet { match: RegExp; source: string; url: string; specs: Partial<Record<SpecKey, Row>>; i2c?: { addresses: number[]; selectable: boolean; page: number; quote: string }; spice?: SpiceModel; manufacturer?: string }

export const SHEETS: Sheet[] = [
  { match: /^RF_Module:ESP32-S3-WROOM-1U?$/, manufacturer: 'Espressif', source: 'ESP32-S3-WROOM-1 datasheet', url: 'https://www.espressif.com/sites/default/files/documentation/esp32-s3-wroom-1_wroom-1u_datasheet_en.pdf', specs: {
    vcc: { min: 3.0, typ: 3.3, max: 3.6, unit: 'V', page: 27, quote: 'VDD33 Power supply voltage 3.0 3.3 3.6 V' },
    vcc_abs: { min: -0.3, max: 3.6, unit: 'V', page: 27, quote: 'VDD33 Power supply voltage –0.3 3.6 V' },
    icc_active: { typ: 0.095, unit: 'A', page: 28, quote: 'RX 802.11b/g/n, HT20 95' },
    icc_peak: { max: 0.355, unit: 'A', page: 28, quote: '802.11b, 1 Mbps, @20.5 dBm 355' },
    vio_max: { max: 3.6, unit: 'V', page: 28, quote: 'VIH_nRST 0.75 × VDD — VDD + 0.3 V' } } },
  { match: /^RF_Module:ESP32-C3-WROOM-02U?$/, manufacturer: 'Espressif', source: 'ESP32-C3-WROOM-02 datasheet', url: 'https://www.espressif.com/sites/default/files/documentation/esp32-c3-wroom-02_datasheet_en.pdf', specs: {
    vcc: { min: 3.0, typ: 3.3, max: 3.6, unit: 'V', page: 21, quote: 'VDD33 Power supply voltage 3.0 3.3 3.6 V' },
    vcc_abs: { min: -0.3, max: 3.6, unit: 'V', page: 21, quote: 'VDD33 Power supply voltage –0.3 3.6 V' },
    icc_peak: { max: 0.345, unit: 'A', page: 22, quote: '802.11b, 1 Mbps, @20.5 dBm 345' } } },
  { match: /^MCU_Microchip_ATmega:ATmega328P-/, manufacturer: 'Microchip', source: 'ATmega328P datasheet (7810, automotive grade)', url: 'https://ww1.microchip.com/downloads/en/DeviceDoc/Atmel-7810-Automotive-Microcontrollers-ATmega328P_Datasheet.pdf', specs: {
    vcc: { min: 2.7, max: 5.5, unit: 'V', page: 258, quote: 'VCC = 2.7V to 5.5V' },
    vcc_abs: { max: 6.0, unit: 'V', page: 258, quote: 'Maximum operating voltage 6.0 V' },
    i_gpio_max: { max: 0.04, unit: 'A', page: 258, quote: 'DC current per I/O pin 40.0 mA' },
    icc_active: { typ: 0.0092, max: 0.014, unit: 'A', page: 260, quote: 'Active 16MHz, VCC = 5V 9.2 14 mA' } } },
  { match: /^MCU_RaspberryPi:RP2040$/, manufacturer: 'Raspberry Pi', source: 'RP2040 datasheet', url: 'https://datasheets.raspberrypi.com/rp2040/rp2040-datasheet.pdf', specs: {
    vcc: { min: 1.8, max: 3.3, unit: 'V', page: 150, quote: 'should be powered at a nominal voltage between 1.8 V and 3.3 V' } } },
  { match: /^LED:WS2812B$/, manufacturer: 'Worldsemi', source: 'WS2812B datasheet', url: 'https://cdn-shop.adafruit.com/datasheets/WS2812B.pdf', specs: {
    vcc: { min: 3.5, max: 5.3, unit: 'V', page: 2, quote: 'Power supply voltage VDD +3.5~+5.3 V' } } },
  { match: /^Sensor_Humidity:SHT4x$/, manufacturer: 'Sensirion', source: 'SHT4x datasheet', url: 'https://cdn-learn.adafruit.com/assets/assets/000/099/223/original/Sensirion_Humidity_Sensors_SHT4x_Datasheet.pdf', specs: {
    vcc: { min: 1.08, typ: 3.3, max: 3.6, unit: 'V', page: 7, quote: 'Supply voltage VDD 1.08 3.3 3.6 V' },
    icc_active: { typ: 0.00035, unit: 'A', page: 7, quote: 'Measurement - 350 - µA' } },
    i2c: { addresses: [0x44], selectable: false, page: 1, quote: 'SHT40-AD1B base RH&T accur., 0x44 I2C addr.' } },
  { match: /^Sensor_Gas:SCD4[01]-D-R2$/, manufacturer: 'Sensirion', source: 'SCD40/SCD41 datasheet D1', url: 'https://sensirion.com/media/documents/E0F04247/631EF271/CD_DS_SCD40_SCD41_Datasheet_D1.pdf', specs: {
    vcc: { min: 2.4, typ: 3.3, max: 5.5, unit: 'V', page: 4, quote: 'Supply voltage DC VDD 2.4 3.3 or 5.0 5.5 V' },
    vcc_abs: { min: -0.3, max: 6.0, unit: 'V', page: 4, quote: 'DC supply voltage - 0.3 V – 6.0 V' },
    icc_active: { typ: 0.015, max: 0.018, unit: 'A', page: 4, quote: 'Average supply current for periodic VDD = 3.3 V 15 18 mA' },
    icc_peak: { typ: 0.175, max: 0.205, unit: 'A', page: 4, quote: 'Peak supply current VDD = 3.3 V 175 205 mA' } },
    i2c: { addresses: [0x62], selectable: false, page: 7, quote: 'I2C address 0x62' } },
  { match: /^Sensor:BME280$/, manufacturer: 'Bosch Sensortec', source: 'BME280 datasheet', url: 'https://www.bosch-sensortec.com/media/boschsensortec/downloads/datasheets/bst-bme280-ds002.pdf', specs: {
    vcc: { min: 1.71, typ: 1.8, max: 3.6, unit: 'V', page: 8, quote: 'Supply Voltage VDD ripple max. 50 mVpp 1.71 1.8 3.6 V' },
    vcc_abs: { min: -0.3, max: 4.25, unit: 'V', page: 13, quote: 'Voltage at any supply pin VDD and VDDIO pin -0.3 4.25 V' },
    icc_active: { max: 0.000714, unit: 'A', page: 8, quote: 'Current during pressure measurement IDDP Max value at -40 °C 714 µA' } },
    i2c: { addresses: [0x76, 0x77], selectable: true, page: 32, quote: '1110110 (0x76); connection it to VDDIO results in slave address 1110111 (0x77)' } },
  { match: /^Battery_Management:MCP73831-2-OT$/, manufacturer: 'Microchip', source: 'MCP73831/2 datasheet', url: 'http://ww1.microchip.com/downloads/en/DeviceDoc/20001984g.pdf', specs: {
    vcc: { min: 3.75, max: 6, unit: 'V', page: 3, quote: 'Supply Voltage VDD 3.75 — 6 V' },
    vout: { min: 4.168, typ: 4.2, max: 4.232, unit: 'V', page: 3, quote: 'Regulated Output Voltage VREG 4.168 4.20 4.232 V MCP7383X-2' } } },
  { match: /^Regulator_Linear:AP2112K-3\.3$/, manufacturer: 'Diodes Incorporated', source: 'AP2112 datasheet', url: 'https://www.diodes.com/assets/Datasheets/AP2112.pdf', specs: {
    vcc: { min: 2.5, max: 6.0, unit: 'V', page: 3, quote: 'VIN Supply Voltage 2.5 6.0 V' },
    vcc_abs: { max: 6.5, unit: 'V', page: 3, quote: 'VCC Power Supply Voltage 6.5 V' },
    iout_max: { min: 0.6, unit: 'A', page: 1, quote: 'Output Current: 600mA (Min.)' },
    vin_dropout: { typ: 0.25, max: 0.4, unit: 'V', page: 6, quote: 'Dropout Voltage IOUT = 600mA — 250 400' } },
    spice: { kind: 'LDO', vin: '1', gnd: '2', vout: '5', en: '3', volts: 3.3, dropout: 0.25 } },
  { match: /^Regulator_Linear:TLV75533PDBV$/, manufacturer: 'Texas Instruments', source: 'TLV755P datasheet', url: 'https://www.ti.com/lit/ds/symlink/tlv755p.pdf', specs: {
    vcc: { min: 1.45, max: 5.5, unit: 'V', page: 4, quote: 'VIN Input voltage 1.45 5.5 V' },
    vcc_abs: { min: -0.3, max: 6.0, unit: 'V', page: 4, quote: 'Supply voltage, VIN −0.3 6.0 V' },
    iout_max: { max: 0.5, unit: 'A', page: 4, quote: 'IOUT Output current 0 500 mA' } },
    spice: { kind: 'LDO', vin: '1', gnd: '2', vout: '5', en: '3', volts: 3.3, dropout: 0.2 } },
  { match: /^Regulator_Linear:AMS1117-3\.3$/, manufacturer: 'Advanced Monolithic Systems', source: 'AMS1117 datasheet', url: 'http://www.advanced-monolithic.com/pdf/ds1117.pdf', specs: {
    vcc_abs: { max: 15, unit: 'V', page: 2, quote: 'Input Voltage 15V' },
    iout_max: { min: 0.9, typ: 1.1, max: 0.9, unit: 'A', page: 3, quote: 'Current Limit (VIN - VOUT) = 1.5V 900 1,100 1,500 mA' },
    vin_dropout: { typ: 1.1, max: 1.3, unit: 'V', page: 3, quote: 'Dropout Voltage IOUT = 0.8A 1.1 1.3 V' } },
    spice: { kind: 'LDO', vin: '3', gnd: '1', vout: '2', volts: 3.3, dropout: 1.1 } },
  { match: /^Driver_Motor:DRV8833/, manufacturer: 'Texas Instruments', source: 'DRV8833 datasheet', url: 'https://www.ti.com/lit/ds/symlink/drv8833.pdf', specs: {
    vcc: { min: 2.7, max: 10.8, unit: 'V', page: 5, quote: 'VM Motor power supply voltage range 2.7 10.8 V' },
    vcc_abs: { min: -0.3, max: 11.8, unit: 'V', page: 5, quote: 'VM Power supply voltage –0.3 11.8 V' },
    vio_max: { max: 5.75, unit: 'V', page: 5, quote: 'VDIGIN Digital input pin voltage range –0.3 5.75 V' },
    icc_active: { typ: 0.0017, max: 0.003, unit: 'A', page: 6, quote: 'IVM VM operating supply current VM = 5 V 1.7 3 mA' } } },
  { match: /^Interface_CAN_LIN:SN65HVD230$/, manufacturer: 'Texas Instruments', source: 'SN65HVD230 datasheet', url: 'https://www.ti.com/lit/ds/symlink/sn65hvd230.pdf', specs: {
    vcc: { min: 3.0, max: 3.6, unit: 'V', page: 6, quote: 'Supply voltage, VCC 3 3.6 V' },
    vcc_abs: { min: -0.3, max: 6, unit: 'V', page: 5, quote: 'Supply voltage, VCC –0.3 6 V' },
    icc_active: { typ: 0.01, max: 0.017, unit: 'A', page: 7, quote: 'Dominant VI = 0 V, No load 10 17 mA' } } },
  { match: /^Sensor_Motion:LSM6DS3$/, manufacturer: 'STMicroelectronics', source: 'LSM6DS3TR-C datasheet', url: 'https://www.st.com/resource/en/datasheet/lsm6ds3tr-c.pdf', specs: {
    vcc: { min: 1.71, typ: 1.8, max: 3.6, unit: 'V', page: 24, quote: 'Vdd Supply voltage 1.71 1.8 3.6 V' },
    vcc_abs: { min: -0.3, max: 4.8, unit: 'V', page: 29, quote: 'Vdd Supply voltage -0.3 to 4.8 V' },
    icc_active: { typ: 0.00045, unit: 'A', page: 24, quote: 'IddNM current consumption ODR = 208 Hz 0.45 mA' } },
    i2c: { addresses: [0x6a, 0x6b], selectable: true, page: 39, quote: 'The Slave ADdress (SAD) associated to the LSM6DS3TR-C is 110101xb' } },
  { match: /^Sensor_Energy:INA219/, manufacturer: 'Texas Instruments', source: 'INA219 datasheet', url: 'https://www.ti.com/lit/ds/symlink/ina219.pdf', specs: {
    vcc: { min: 3, max: 5.5, unit: 'V', page: 3, quote: 'Analog Power supply, 3 to 5.5 V' },
    vcc_abs: { max: 6, unit: 'V', page: 4, quote: 'VS Supply voltage 6 V' },
    icc_active: { typ: 0.0007, max: 0.001, unit: 'A', page: 6, quote: 'Quiescent current 0.7 1 mA' } },
    i2c: { addresses: [0x40, 0x41, 0x44, 0x45], selectable: true, page: 14, quote: 'GND GND 1000000' } },
  { match: /^Memory_Flash:W25Q128JV/, manufacturer: 'Winbond', source: 'W25Q128JV datasheet', url: 'https://www.winbond.com/resource-files/w25q128jv_dtr%20revc%2003272018%20plus.pdf', specs: {
    vcc: { min: 2.7, max: 3.6, unit: 'V', page: 86, quote: 'FR = 104MHz 2.7 3.0 V; FR = 133MHz 3.0 3.6 V' },
    vcc_abs: { min: -0.6, max: 4.6, unit: 'V', page: 86, quote: 'Supply Voltage VCC –0.6 to 4.6 V' } } },
  { match: /^Transistor_FET:AO3401A$/, manufacturer: 'Alpha & Omega Semiconductor', source: 'AO3401A datasheet', url: 'http://www.aosmd.com/pdfs/datasheet/AO3401A.pdf', specs: {}, spice: { kind: 'PMOS', pins: ['3', '1', '2'], model: 'PMOS(VTO=-0.9 KP=12 RD=0.02 RS=0.02)' } },
  { match: /^Transistor_FET:AO3400A$/, manufacturer: 'Alpha & Omega Semiconductor', source: 'AO3400A datasheet', url: 'http://www.aosmd.com/pdfs/datasheet/AO3400A.pdf', specs: {}, spice: { kind: 'NMOS', pins: ['3', '1', '2'], model: 'NMOS(VTO=1.05 KP=25 RD=0.01 RS=0.01)' } },
  { match: /^Amplifier_Operational:(MCP600[12]|LM358)/, source: '', url: '', specs: {}, spice: { kind: 'OPAMP', pins: [{ inp: '3', inn: '2', out: '1', vp: '8', vn: '4' }, { inp: '5', inn: '6', out: '7', vp: '8', vn: '4' }] } },
]

const GENERIC: [RegExp, SpiceModel][] = [
  [/^Device:(R|R_Small|R_US)$/, { kind: 'R', pins: ['1', '2'] }], [/^Device:(C|C_Small|C_Polarized)$/, { kind: 'C', pins: ['1', '2'] }],
  [/^Device:(L|L_Small|FerriteBead)$/, { kind: 'L', pins: ['1', '2'] }], [/^Device:LED$/, { kind: 'D', pins: ['2', '1'], model: 'D(IS=1e-18 N=1.8 RS=3)' }],
  [/^(Device:D_Schottky|Diode:(SS14|BAT54W|B5819W|1N5819))$/, { kind: 'D', pins: ['2', '1'], model: 'D(IS=1e-6 N=1.05 RS=0.05 CJO=100p)' }],
  [/^(Device:D|Diode:1N4148.*)$/, { kind: 'D', pins: ['2', '1'], model: 'D(IS=2.5e-9 N=1.75 RS=0.6 CJO=4p TT=4n)' }],
  [/^Device:Q_NMOS$/, { kind: 'NMOS', pins: ['D', 'G', 'S'] }], [/^Device:Q_PMOS$/, { kind: 'PMOS', pins: ['D', 'G', 'S'] }],
  [/^Device:Q_NPN$/, { kind: 'NPN', pins: ['C', 'B', 'E'] }], [/^Device:Q_PNP$/, { kind: 'PNP', pins: ['C', 'B', 'E'] }],
  [/^Simulation_SPICE:V(DC|SIN|PULSE)$/, { kind: 'V', pins: ['1', '2'] }], [/^Simulation_SPICE:I(DC|SIN|PULSE)$/, { kind: 'I', pins: ['1', '2'] }],
]

/** Adds sourced ratings and simulation bindings to a library part. */
export function enrich(part: PartDef): PartDef {
  const s = SHEETS.find(x => x.match.test(part.id))
  const out: PartDef = { ...part }
  if (s) {
    if (s.manufacturer) out.manufacturer = s.manufacturer
    const base = { confidence: 'datasheet' as const, source: s.source, url: s.url }
    if (Object.keys(s.specs).length) out.specs = Object.fromEntries(Object.entries(s.specs).map(([k, v]) => [k, { ...base, ...v }])) as PartDef['specs']
    if (s.i2c) { const { addresses, selectable, page, quote } = s.i2c; out.i2c = { addresses, selectable, provenance: { ...base, page, quote } } }
    if (s.spice) out.spice = s.spice
  }
  const g = GENERIC.find(([r]) => r.test(part.id))
  if (!out.spice && g) out.spice = g[1]
  return out
}

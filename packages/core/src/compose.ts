import type { Component, Footprint, PartDef, PinRef, Project, Requirement } from './types.ts'
import { applyOps, defaultBoard, newProject, STACK_4L, uid, type Op } from './ops.ts'
import { mcuInfo } from './mcu.ts'
import { layoutSchematic } from './schematic.ts'

export interface Library { part(id: string): PartDef | undefined; footprint(id: string): Footprint | undefined }

export type McuChoice = 'esp32s3' | 'esp32c3' | 'atmega328p' | 'rp2040'
export type Feature =
  | { kind: 'temp_humidity' } | { kind: 'co2' } | { kind: 'pressure' } | { kind: 'imu' } | { kind: 'oled' } | { kind: 'buzzer' }
  | { kind: 'led'; name?: string } | { kind: 'button'; name?: string } | { kind: 'motor' } | { kind: 'can' } | { kind: 'rgb' }
  | { kind: 'current_sense' } | { kind: 'load_switch'; name?: string } | { kind: 'analog_in'; name?: string } | { kind: 'uart_header' } | { kind: 'i2c_header' }

export const FEATURE_KINDS = ['temp_humidity', 'co2', 'pressure', 'imu', 'oled', 'buzzer', 'led', 'button', 'motor', 'can', 'rgb', 'current_sense', 'load_switch', 'analog_in', 'uart_header', 'i2c_header'] as const

export interface DesignSpec { name: string; mcu: McuChoice; power: 'usb' | 'usb_lipo'; features: Feature[]; layers?: 2 | 4 }
export interface Decision { block: string; choice: string; why: string; source?: string; alternatives?: string[] }

const MCU_PART: Record<McuChoice, string> = {
  esp32s3: 'RF_Module:ESP32-S3-WROOM-1', esp32c3: 'RF_Module:ESP32-C3-WROOM-02', atmega328p: 'MCU_Microchip_ATmega:ATmega328P-A', rp2040: 'MCU_RaspberryPi:RP2040',
}
const FP = {
  R: 'Resistor_SMD:R_0603_1608Metric', C: 'Capacitor_SMD:C_0603_1608Metric', C10: 'Capacitor_SMD:C_0805_2012Metric', LED: 'LED_SMD:LED_0603_1608Metric',
  USB: 'Connector_USB:USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal', BAT: 'Connector_JST:JST_PH_S2B-PH-SM4-TB_1x02-1MP_P2.00mm_Horizontal',
  SW: 'Button_Switch_SMD:SW_SPST_B3U-1000P', D: 'Diode_SMD:D_SOD-123', XTAL: 'Crystal:Crystal_SMD_3225-4Pin_3.2x2.5mm', BZ: 'Buzzer_Beeper:Buzzer_12x9.5RM7.6',
  HDR: (n: number) => `Connector_PinHeader_2.54mm:PinHeader_1x0${n}_P2.54mm_Vertical`, TERM: 'TerminalBlock_Phoenix:TerminalBlock_Phoenix_MKDS-3-2-5.08_1x02_P5.08mm_Horizontal',
}

class Builder {
  ops: Op[] = []
  decisions: Decision[] = []
  private parts = new Map<string, PartDef>()
  private refs = new Map<string, number>()
  private nets = new Map<string, { pins: PinRef[]; volts?: number; cls?: string }>()
  private comps = new Map<string, PartDef>()
  private lib: Library
  constructor(lib: Library) { this.lib = lib }

  part(id: string) { let p = this.parts.get(id); if (!p) { p = this.lib.part(id); if (!p) throw new Error(`Part ${id} is not in the library`); this.parts.set(id, p) } return p }

  add(block: string, partId: string, value: string, footprint: string, extra: Partial<Component> = {}): string {
    const part = this.part(partId), fpId = footprint || part.footprint, fp = this.lib.footprint(fpId)
    if (!fp) throw new Error(`Footprint ${fpId} is not in the library`)
    const n = (this.refs.get(part.prefix) ?? 0) + 1; this.refs.set(part.prefix, n)
    const id = uid('c')
    this.ops.push({ op: 'add_component', part, footprint: fp, component: { id, ref: part.prefix + n, part: partId, value, footprint: fpId, x: 0, y: 0, rot: 0, sheet: 'main', block, ...extra } })
    this.comps.set(id, part)
    return id
  }
  /** Pins are given by number or by name; a name shared by several pins connects them all. */
  net(name: string, ...pins: [string, string][]) { return this.netv(name, {}, ...pins) }
  netv(name: string, o: { volts?: number; cls?: string }, ...pins: [string, string][]) {
    const n = this.nets.get(name) ?? { pins: [] }
    this.nets.set(name, n)
    if (o.volts !== undefined) n.volts = o.volts
    if (o.cls) n.cls = o.cls
    for (const [c, key] of pins) {
      const part = this.comps.get(c)!
      const hit = part.pins.filter(p => p.name === key), use = hit.length ? hit : part.pins.filter(p => p.num === key)
      if (!use.length) throw new Error(`${part.id} has no pin ${key}`)
      for (const p of use) n.pins.push([c, p.num])
    }
    return name
  }
  R(b: string, v: string, a: string, z: string, x: Partial<Component> = {}) { const c = this.add(b, 'Device:R', v, FP.R, { tolerance: 1, ...x }); this.net(a, [c, '1']); this.net(z, [c, '2']); return c }
  C(b: string, v: string, a: string, z = 'GND') { const c = this.add(b, 'Device:C', v, /^(4\.7|10|22)u/.test(v) ? FP.C10 : FP.C, { tolerance: 10 }); this.net(a, [c, '1']); this.net(z, [c, '2']); return c }
  finish(): Op[] { for (const [name, n] of this.nets) this.ops.push({ op: 'connect', net: name, pins: n.pins, ...(n.volts !== undefined ? { volts: n.volts } : {}), ...(n.cls ? { cls: n.cls } : {}) }); return this.ops }
}

export interface Composition { project: Project; decisions: Decision[]; pinmap: Record<string, string> }

export function compose(spec: DesignSpec, lib: Library): Composition {
  const b = new Builder(lib)
  const has = (k: Feature['kind']) => spec.features.some(f => f.kind === k)
  const info = mcuInfo(b.part(MCU_PART[spec.mcu]))!
  const pinmap: Record<string, string> = {}

  // Power
  const usb = b.add('USB-C input', 'Connector:USB_C_Receptacle_USB2.0_16P', 'USB-C', FP.USB)
  b.netv('GND', { cls: 'Power' }, [usb, 'GND'], [usb, 'SHIELD']); b.netv('VBUS', { volts: 5, cls: 'Power' }, [usb, 'VBUS'])
  b.net('CC1', [usb, 'CC1']); b.net('CC2', [usb, 'CC2']); b.R('USB-C input', '5.1k', 'CC1', 'GND'); b.R('USB-C input', '5.1k', 'CC2', 'GND')
  b.C('USB-C input', '4.7u', 'VBUS')
  b.decisions.push({ block: 'USB-C input', choice: 'USB-C receptacle with two 5.1 kΩ pull-downs', why: 'Each CC pin needs its own resistor so a USB-C source recognises a 5 V sink in either plug orientation.' })
  if (info.usb) {
    const esd = b.add('USB-C input', 'Power_Protection:USBLC6-2SC6', 'USBLC6-2SC6', '')
    b.netv('USB_D+', { cls: 'USB' }, [usb, 'D+'], [esd, 'I/O1']); b.netv('USB_D-', { cls: 'USB' }, [usb, 'D-'], [esd, 'I/O2']); b.net('VBUS', [esd, 'VBUS']); b.net('GND', [esd, 'GND'])
  }
  let sys = 'VBUS'
  if (spec.power === 'usb_lipo') {
    sys = 'VSYS'
    const chg = b.add('Battery charger', 'Battery_Management:MCP73831-2-OT', 'MCP73831-2', ''), bat = b.add('Battery charger', 'Connector_Generic:Conn_01x02', 'LiPo 1S', FP.BAT)
    b.net('VBUS', [chg, 'V_{DD}']); b.net('GND', [chg, 'V_{SS}'], [bat, '2']); b.netv('VBAT', { volts: 3.7, cls: 'Power' }, [chg, 'V_{BAT}'], [bat, '1'])
    b.net('CHG_PROG', [chg, 'PROG']); b.R('Battery charger', '4.7k', 'CHG_PROG', 'GND'); b.C('Battery charger', '4.7u', 'VBUS'); b.C('Battery charger', '4.7u', 'VBAT')
    const led = b.add('Battery charger', 'Device:LED', 'CHG red', FP.LED); b.net('VBUS', [led, 'A']); b.net('CHG_LED', [led, 'K']); b.net('CHG_STAT', [chg, 'STAT']); b.R('Battery charger', '1k', 'CHG_LED', 'CHG_STAT')
    b.decisions.push({ block: 'Battery charger', choice: 'MCP73831-2, 213 mA', why: 'Single-cell 4.20 V charger. The 4.7 kΩ PROG resistor sets 1000 V / 4.7 kΩ = 213 mA. The package is rated 230 °C/W, so the full 500 mA would drive it into thermal limiting.', source: 'MCP73831/2 datasheet p. 3 and 5', alternatives: ['PROG 10 kΩ for 100 mA with cells under 200 mAh', 'A DFN-8 MCP73831 (76 °C/W) for faster charging'] })
    const q = b.add('Power path', 'Transistor_FET:AO3401A', 'AO3401A', ''), d = b.add('Power path', 'Device:D_Schottky', 'B5819W', FP.D)
    b.netv('VSYS', { volts: 3.7, cls: 'Power' }, [q, 'S'], [d, 'K']); b.net('VBAT', [q, 'D']); b.net('VBUS', [q, 'G'], [d, 'A']); b.R('Power path', '100k', 'VBUS', 'GND'); b.C('Power path', '10u', 'VSYS')
    b.decisions.push({ block: 'Power path', choice: 'P-MOSFET and Schottky switchover', why: 'USB runs the board and charges the cell at the same time. With USB unplugged the 100 kΩ resistor pulls the gate low and the battery takes over.', source: 'AO3401A datasheet p. 1' })
  }
  const ldo = b.add('3.3 V regulator', 'Regulator_Linear:AP2112K-3.3', 'AP2112K-3.3', '')
  b.net(sys, [ldo, 'VIN'], [ldo, 'EN']); b.net('GND', [ldo, 'GND']); b.netv('+3V3', { volts: 3.3, cls: 'Power' }, [ldo, 'VOUT']); b.C('3.3 V regulator', '10u', sys); b.C('3.3 V regulator', '10u', '+3V3'); b.C('3.3 V regulator', '100n', '+3V3')
  b.decisions.push({ block: '3.3 V regulator', choice: 'AP2112K-3.3', why: 'At least 600 mA with 0.4 V worst-case dropout at full load.' + (spec.power === 'usb_lipo' ? ' Below about 3.7 V of battery, heavy load will pull the rail under 3.3 V.' : ''), source: 'AP2112 datasheet p. 6', alternatives: spec.power === 'usb_lipo' ? ['TPS63001 buck-boost holds 3.3 V until the cell is empty, at higher cost and layout effort'] : [] })

  // Controller
  const M = info.label, u = b.add(M, MCU_PART[spec.mcu], b.part(MCU_PART[spec.mcu]).name, '')
  const label = (l: string): [string, string] => [u, l]
  const taken = new Set<string>()
  const assign = (signal: string, pool: string[] = info.free): string => {
    const l = pool.find(x => !taken.has(x))
    if (!l) throw new Error(`${info.label} has no free pin left for ${signal}`)
    taken.add(l); pinmap[signal] = l; b.net(signal, label(l)); return signal
  }
  const fixed = (signal: string, l: string) => { taken.add(l); pinmap[signal] = l; b.net(signal, label(l)); return signal }
  if (spec.mcu === 'esp32s3' || spec.mcu === 'esp32c3') {
    b.net('+3V3', label('3V3')); b.net('GND', label('GND')); b.C(M, '10u', '+3V3'); b.C(M, '100n', '+3V3')
    b.net('EN', label('EN')); b.R(M, '10k', '+3V3', 'EN'); b.C(M, '1u', 'EN')
    const boot = spec.mcu === 'esp32s3' ? 'IO0' : 'IO9'
    b.net('BOOT', label(boot)); b.R(M, '10k', '+3V3', 'BOOT')
    const s1 = b.add(M, 'Switch:SW_Push', 'BOOT', FP.SW); b.net('BOOT', [s1, '1']); b.net('GND', [s1, '2'])
    const s2 = b.add(M, 'Switch:SW_Push', 'RESET', FP.SW); b.net('EN', [s2, '1']); b.net('GND', [s2, '2'])
    if (spec.mcu === 'esp32c3') { b.R(M, '10k', '+3V3', 'STRAP_IO8'); b.net('STRAP_IO8', label('IO8')); b.R(M, '10k', '+3V3', 'STRAP_IO2'); b.net('STRAP_IO2', label('IO2')) }
    b.net('USB_D+', label(info.usb!.dp)); b.net('USB_D-', label(info.usb!.dm))
    b.decisions.push({ block: M, choice: b.part(MCU_PART[spec.mcu]).name, why: 'Wi-Fi and Bluetooth LE in a module with its own antenna and flash. It is programmed over its native USB, so no USB-serial chip is needed.', source: `${info.label} module datasheet`, alternatives: spec.mcu === 'esp32s3' ? ['ESP32-C3-WROOM-02: cheaper and smaller, with fewer pins'] : ['ESP32-S3-WROOM-1: more pins and memory'] })
  } else if (spec.mcu === 'atmega328p') {
    b.net('+3V3', label('VCC'), label('AVCC')); b.net('GND', label('GND')); b.C(M, '100n', '+3V3'); b.C(M, '100n', '+3V3'); b.net('AREF', label('AREF')); b.C(M, '100n', 'AREF')
    b.net('RESET', label('~{RESET}/PC6')); b.R(M, '10k', '+3V3', 'RESET'); const s = b.add(M, 'Switch:SW_Push', 'RESET', FP.SW); b.net('RESET', [s, '1']); b.net('GND', [s, '2'])
    const y = b.add(M, 'Device:Crystal_GND24', '8MHz', FP.XTAL); b.net('XTAL1', label('XTAL1/PB6'), [y, '1']); b.net('XTAL2', label('XTAL2/PB7'), [y, '3']); b.net('GND', [y, '2'], [y, '4']); b.C(M, '18p', 'XTAL1'); b.C(M, '18p', 'XTAL2')
    b.net('GND', label('ADC6'), label('ADC7'))
    const isp = b.add(M, 'Connector:Conn_01x06_Pin', 'ISP', FP.HDR(6))
    b.net('+3V3', [isp, '1']); b.net('GND', [isp, '2']); for (const [i, [s, l]] of ([['MISO', 'PB4'], ['MOSI', 'PB3'], ['SCK', 'PB5']] as const).entries()) { fixed(s, l); b.net(s, [isp, String(i + 3)]) } b.net('RESET', [isp, '6'])
    b.decisions.push({ block: M, choice: 'ATmega328P at 8 MHz and 3.3 V', why: 'Runs Arduino code on the same rail as the sensors. 8 MHz stays inside the speed the chip allows at 3.3 V.' })
  } else {
    b.net('+3V3', label('IOVDD'), label('USB_VDD'), label('ADC_AVDD'), label('VREG_IN')); b.net('GND', label('GND'), label('TESTEN'))
    b.netv('+1V1', { volts: 1.1 }, label('VREG_VOUT'), label('DVDD')); b.C(M, '1u', '+1V1'); b.C(M, '100n', '+1V1'); b.C(M, '1u', '+3V3'); for (let i = 0; i < 4; i++) b.C(M, '100n', '+3V3')
    b.net('RUN', label('RUN')); b.R(M, '10k', '+3V3', 'RUN'); const s = b.add(M, 'Switch:SW_Push', 'RESET', FP.SW); b.net('RUN', [s, '1']); b.net('GND', [s, '2'])
    b.netv('USB_DP', { cls: 'USB' }, label('USB_DP')); b.netv('USB_DM', { cls: 'USB' }, label('USB_DM')); b.R(M, '27', 'USB_D+', 'USB_DP'); b.R(M, '27', 'USB_D-', 'USB_DM')
    const y = b.add(M, 'Device:Crystal_GND24', '12MHz', FP.XTAL); b.net('XIN', label('XIN'), [y, '1']); b.net('XOUT', label('XOUT')); b.net('XTAL_B', [y, '3']); b.R(M, '1k', 'XOUT', 'XTAL_B'); b.net('GND', [y, '2'], [y, '4']); b.C(M, '15p', 'XIN'); b.C(M, '15p', 'XTAL_B')
    const f = b.add('Flash', 'Memory_Flash:W25Q128JVS', 'W25Q128JVS', '')
    for (const [q, l] of [['QSPI_SS', '~{CS}'], ['QSPI_SCLK', 'CLK'], ['QSPI_SD0', 'DI/IO_{0}'], ['QSPI_SD1', 'DO/IO_{1}'], ['QSPI_SD2', '~{WP}/IO_{2}'], ['QSPI_SD3', '~{HOLD}/~{RESET}/IO_{3}']] as const) b.net(q, label(q), [f, l])
    b.net('+3V3', [f, 'VCC']); b.net('GND', [f, 'GND']); b.C('Flash', '100n', '+3V3'); const bs = b.add('Flash', 'Switch:SW_Push', 'BOOTSEL', FP.SW); b.R('Flash', '1k', 'QSPI_SS', 'USB_BOOT'); b.net('USB_BOOT', [bs, '1']); b.net('GND', [bs, '2'])
    const swd = b.add(M, 'Connector:Conn_01x03_Pin', 'SWD', FP.HDR(3)); b.net('SWCLK', label('SWCLK'), [swd, '1']); b.net('GND', [swd, '2']); b.net('SWDIO', label('SWD'), [swd, '3'])
    b.decisions.push({ block: M, choice: 'RP2040 with 16 MB flash', why: 'Two Cortex-M0+ cores and PIO for custom timing, with SWD for debugging. It has no radio.', source: 'RP2040 datasheet p. 150' })
  }

  const i2cUsers = (['temp_humidity', 'co2', 'pressure', 'imu', 'oled', 'current_sense', 'i2c_header'] as const).filter(has)
  if (i2cUsers.length) {
    fixed('I2C_SDA', info.i2c.sda); fixed('I2C_SCL', info.i2c.scl); b.R('I2C bus', '4.7k', '+3V3', 'I2C_SDA'); b.R('I2C bus', '4.7k', '+3V3', 'I2C_SCL')
    b.decisions.push({ block: 'I2C bus', choice: 'One shared bus with 4.7 kΩ pull-ups', why: `${i2cUsers.length} device${i2cUsers.length > 1 ? 's share' : ' uses'} it. Each low level sinks about 0.6 mA, well under the 3 mA I2C limit.` })
  }
  const bus = (c: string, sda: string, scl: string) => { b.net('I2C_SDA', [c, sda]); b.net('I2C_SCL', [c, scl]) }

  const count = new Map<string, number>()
  const named = (k: string, want?: string) => { const base = (want || k).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || k.toUpperCase(); const n = (count.get(base) ?? 0) + 1; count.set(base, n); return n === 1 ? base : `${base}${n}` }
  for (const f of spec.features) switch (f.kind) {
    case 'temp_humidity': { const B = 'Temperature and humidity', c = b.add(B, 'Sensor_Humidity:SHT4x', 'SHT40-AD1B', ''); b.net('+3V3', [c, 'VDD']); b.net('GND', [c, 'VSS']); bus(c, 'SDA', 'SCL'); b.C(B, '100n', '+3V3'); b.decisions.push({ block: B, choice: 'Sensirion SHT40', why: 'Draws 350 µA while measuring, so it barely warms itself. Keep it away from the regulator and radio.', source: 'SHT4x datasheet p. 7', alternatives: has('co2') ? ['The SCD41 also reports temperature and humidity; drop the SHT40 if its accuracy is enough'] : ['BME280 adds pressure'] }); break }
    case 'co2': { const B = 'CO2 sensor', c = b.add(B, 'Sensor_Gas:SCD41-D-R2', 'SCD41', ''); b.net('+3V3', [c, 'VDD']); b.net('GND', [c, 'GND']); bus(c, 'SDA', 'SCL'); b.C(B, '100n', '+3V3'); b.C(B, '10u', '+3V3'); b.decisions.push({ block: B, choice: 'Sensirion SCD41', why: 'Measures CO2 directly by photoacoustic sensing. It pulls up to 205 mA for moments, so it gets its own 10 µF.', source: 'SCD40/SCD41 datasheet p. 4', alternatives: ['SCD40: cheaper, narrower accuracy range'] }); break }
    case 'pressure': { const B = 'Pressure sensor', c = b.add(B, 'Sensor:BME280', 'BME280', ''); b.net('+3V3', [c, 'VDD'], [c, 'VDDIO'], [c, 'CSB']); b.net('GND', [c, 'GND'], [c, 'SDO']); bus(c, 'SDI', 'SCK'); b.C(B, '100n', '+3V3'); b.C(B, '100n', '+3V3'); b.decisions.push({ block: B, choice: 'Bosch BME280', why: 'CSB is tied high to select I2C and SDO low for address 0x76.', source: 'BME280 datasheet p. 32' }); break }
    case 'imu': { const B = 'Motion sensor', c = b.add(B, 'Sensor_Motion:LSM6DS3', 'LSM6DS3TR-C', ''); b.net('+3V3', [c, 'VDD'], [c, 'VDDIO'], [c, 'CS']); b.net('GND', [c, 'GND'], [c, 'SDO/SA0'], [c, 'SDX'], [c, 'SCX']); bus(c, 'SDA', 'SCL'); b.net(assign('IMU_INT'), [c, 'INT1']); b.C(B, '100n', '+3V3'); b.C(B, '100n', '+3V3'); b.decisions.push({ block: B, choice: 'ST LSM6DS3TR-C', why: 'Six-axis accelerometer and gyroscope. SA0 is grounded for address 0x6A.', source: 'LSM6DS3TR-C datasheet p. 39' }); break }
    case 'oled': { const B = 'Display', c = b.add(B, 'Connector:Conn_01x04_Pin', 'SSD1306 OLED', FP.HDR(4)); b.net('GND', [c, '1']); b.net('+3V3', [c, '2']); bus(c, '4', '3'); b.C(B, '100n', '+3V3'); b.decisions.push({ block: B, choice: 'Header for a 0.96 inch SSD1306 module', why: 'Order is GND, VCC, SCL, SDA. Some modules swap GND and VCC, so check yours before plugging it in.' }); break }
    case 'current_sense': { const B = 'Current monitor', c = b.add(B, 'Sensor_Energy:INA219AxDCN', 'INA219', ''), j = b.add(B, 'Connector:Conn_01x02_Pin', 'LOAD', FP.HDR(2)); b.net('+3V3', [c, 'VS']); b.net('GND', [c, 'GND'], [c, 'A0'], [c, 'A1']); bus(c, 'SDA', 'SCL'); b.net('SENSE_IN', [c, 'IN+'], [j, '1']); b.net('SENSE_OUT', [c, 'IN-'], [j, '2']); const r = b.add(B, 'Device:R', '0.1', 'Resistor_SMD:R_2512_6332Metric', { tolerance: 1 }); b.net('SENSE_IN', [r, '1']); b.net('SENSE_OUT', [r, '2']); b.C(B, '100n', '+3V3'); b.decisions.push({ block: B, choice: 'TI INA219 with a 0.1 Ω shunt', why: 'High-side current and voltage over I2C at address 0x40.', source: 'INA219 datasheet p. 14' }); break }
    case 'led': { const n = named('led', f.name), B = `${n[0].toUpperCase()}${n.slice(1).toLowerCase()} LED`, l = b.add(B, 'Device:LED', n, FP.LED); assign(n); b.R(B, '1k', n, `${n}_A`); b.net(`${n}_A`, [l, 'A']); b.net('GND', [l, 'K']); break }
    case 'button': { const n = named('button', f.name), B = `Button ${n}`, s = b.add(B, 'Switch:SW_Push', n, FP.SW); assign(n); b.R(B, '10k', '+3V3', n); b.C(B, '100n', n); b.net(n, [s, '1']); b.net('GND', [s, '2']); break }
    case 'buzzer': { const n = named('buzzer'), B = 'Buzzer', q = b.add(B, 'Transistor_FET:AO3400A', 'AO3400A', ''), z = b.add(B, 'Device:Buzzer', 'Passive buzzer', FP.BZ), d = b.add(B, 'Device:D_Schottky', 'B5819W', FP.D); assign(n); b.R(B, '100', n, 'BUZZ_G'); b.net('BUZZ_G', [q, 'G']); b.R(B, '100k', 'BUZZ_G', 'GND'); b.net('GND', [q, 'S']); b.net('BUZZ_D', [q, 'D'], [z, '-'], [d, 'A']); b.net(sys, [z, '+'], [d, 'K']); break }
    case 'load_switch': { const n = named('load', f.name), B = `Switched output ${n}`, q = b.add(B, 'Transistor_FET:AO3400A', 'AO3400A', ''), j = b.add(B, 'Connector:Screw_Terminal_01x02', n, FP.TERM), d = b.add(B, 'Device:D_Schottky', 'B5819W', FP.D); assign(n); b.R(B, '100', n, `${n}_G`); b.net(`${n}_G`, [q, 'G']); b.R(B, '100k', `${n}_G`, 'GND'); b.net('GND', [q, 'S']); b.netv(`${n}_SW`, { cls: 'Power' }, [q, 'D'], [j, '2'], [d, 'A']); b.net(sys, [j, '1'], [d, 'K']); b.decisions.push({ block: B, choice: 'Low-side AO3400A', why: 'Its on-resistance is specified at 2.5 V gate drive, so a 3.3 V pin switches it fully. The diode catches inductive kick.', source: 'AO3400A datasheet p. 1' }); break }
    case 'motor': { const B = 'Motor driver', c = b.add(B, 'Driver_Motor:DRV8833PWP', 'DRV8833', ''), ja = b.add(B, 'Connector:Screw_Terminal_01x02', 'MOTOR A', FP.TERM), jb = b.add(B, 'Connector:Screw_Terminal_01x02', 'MOTOR B', FP.TERM)
      b.net(sys, [c, 'VM']); b.net('GND', [c, 'GND'], [c, 'AISEN'], [c, 'BISEN']); b.net('DRV_VINT', [c, 'VINT']); b.C(B, '2.2u', 'DRV_VINT'); b.net('DRV_VCP', [c, 'VCP']); b.C(B, '10n', 'DRV_VCP', sys); b.C(B, '10u', sys)
      for (const s of ['AIN1', 'AIN2', 'BIN1', 'BIN2']) b.net(assign(`MOTOR_${s}`), [c, s]); b.net(assign('MOTOR_SLEEP'), [c, '~{SLEEP}']); b.R(B, '100k', 'MOTOR_SLEEP', 'GND'); b.net(assign('MOTOR_FAULT'), [c, '~{FAULT}']); b.R(B, '10k', '+3V3', 'MOTOR_FAULT')
      for (const [s, j, p] of [['AOUT1', ja, '1'], ['AOUT2', ja, '2'], ['BOUT1', jb, '1'], ['BOUT2', jb, '2']] as const) b.netv(`MOTOR_${s}`, { cls: 'Power' }, [c, s], [j, p])
      b.decisions.push({ block: B, choice: 'TI DRV8833', why: 'Two brushed motors from 2.7 to 10.8 V. The sense pins are grounded, so the chip does not limit current itself.', source: 'DRV8833 datasheet p. 5' }); break }
    case 'can': { const B = 'CAN bus', c = b.add(B, 'Interface_CAN_LIN:SN65HVD230', 'SN65HVD230', ''), j = b.add(B, 'Connector:Screw_Terminal_01x02', 'CAN', FP.TERM); b.net('+3V3', [c, 'VCC']); b.net('GND', [c, 'GND']); b.net('CAN_RS', [c, 'Rs']); b.R(B, '10k', 'CAN_RS', 'GND'); b.net(assign('CAN_TX'), [c, 'D']); b.net(assign('CAN_RX'), [c, 'R']); b.net('CANH', [c, 'CANH'], [j, '1']); b.net('CANL', [c, 'CANL'], [j, '2']); b.R(B, '120', 'CANH', 'CANL'); b.C(B, '100n', '+3V3'); b.decisions.push({ block: B, choice: 'TI SN65HVD230', why: '3.3 V CAN transceiver. The 120 Ω resistor belongs only at the two ends of the bus; leave it off elsewhere.', source: 'SN65HVD230 datasheet p. 6' }); break }
    case 'rgb': { const B = 'RGB LED', c = b.add(B, 'LED:WS2812B', 'WS2812B', ''); assign('RGB_DATA'); b.R(B, '330', 'RGB_DATA', 'RGB_DIN'); b.net('RGB_DIN', [c, 'DIN']); let rail = sys
      if (sys === 'VBUS') { rail = 'RGB_VDD'; const k = b.add(B, 'Diode:1N4148W', '1N4148W', ''); b.net(sys, [k, 'A']); b.netv(rail, { volts: 4.3 }, [k, 'K']) }
      b.net(rail, [c, 'VDD']); b.net('GND', [c, 'VSS']); b.C(B, '100n', rail); b.decisions.push({ block: B, choice: sys === 'VBUS' ? 'WS2812B behind a diode from USB' : 'WS2812B on the battery and USB rail', why: 'It needs 3.5 to 5.3 V, so 3.3 V is too low. Its data input needs 0.7 of its supply, which 3.3 V signals reach up to about 4.7 V.', source: 'WS2812B datasheet p. 2' }); break }
    case 'analog_in': { const n = named('analog', f.name), B = `Analog input ${n}`, j = b.add(B, 'Connector:Conn_01x02_Pin', n, FP.HDR(2)); assign(n, info.adc); b.net(`${n}_IN`, [j, '1']); b.net('GND', [j, '2']); b.R(B, '1k', `${n}_IN`, n); b.C(B, '100n', n); break }
    case 'uart_header': { const B = 'Serial header', j = b.add(B, 'Connector:Conn_01x04_Pin', 'UART', FP.HDR(4)); fixed('UART_TX', info.uart.tx); fixed('UART_RX', info.uart.rx); b.net('+3V3', [j, '1']); b.net('GND', [j, '2']); b.net('UART_TX', [j, '3']); b.net('UART_RX', [j, '4']); break }
    case 'i2c_header': { const B = 'I2C header', j = b.add(B, 'Connector:Conn_01x04_Pin', 'I2C', FP.HDR(4)); b.net('GND', [j, '1']); b.net('+3V3', [j, '2']); bus(j, '4', '3'); break }
  }
  if (spec.power === 'usb_lipo') { const l = info.adc.find(x => !taken.has(x)); if (l) { fixed('VBAT_SENSE', l); b.R('Battery monitor', '1M', 'VBAT', 'VBAT_SENSE'); b.R('Battery monitor', '1M', 'VBAT_SENSE', 'GND'); b.C('Battery monitor', '100n', 'VBAT_SENSE') } }

  let p = newProject(spec.name)
  p.board = { ...defaultBoard(), holes: [] }
  if ((spec.layers ?? (spec.mcu === 'rp2040' ? 4 : 2)) === 4) p.board.stack = structuredClone(STACK_4L)
  p = applyOps(p, b.finish())
  p.firmware.target = info.family
  p = applyOps(p, layoutSchematic(p))
  return { project: p, decisions: b.decisions, pinmap }
}

const RULES: { re: RegExp; feature: Feature; label: string }[] = [
  { re: /\bco2\b|co₂|carbon dioxide|air quality/i, feature: { kind: 'co2' }, label: 'CO2 sensing' },
  { re: /temperature|humidity|thermomet|hygromet|weather|environment/i, feature: { kind: 'temp_humidity' }, label: 'Temperature and humidity sensing' },
  { re: /pressure|baromet|altitude|altimet/i, feature: { kind: 'pressure' }, label: 'Air pressure sensing' },
  { re: /\bimu\b|acceleromet|gyro|motion sens|tilt|orientation|balanc/i, feature: { kind: 'imu' }, label: 'Motion sensing' },
  { re: /display|screen|oled|\blcd\b/i, feature: { kind: 'oled' }, label: 'Small display' },
  { re: /motor|robot|\brover\b|wheels/i, feature: { kind: 'motor' }, label: 'Two brushed DC motors' },
  { re: /\bcan[ -]?bus\b|\bCAN\b|automotive|vehicle/, feature: { kind: 'can' }, label: 'CAN bus' },
  { re: /buzzer|beep|alarm|speaker/i, feature: { kind: 'buzzer' }, label: 'Audible alert' },
  { re: /rgb|neopixel|ws2812|addressable/i, feature: { kind: 'rgb' }, label: 'RGB LED' },
  { re: /current (sens|monitor|measur)|power (monitor|meter)|energy (monitor|meter)/i, feature: { kind: 'current_sense' }, label: 'Current measurement' },
  { re: /relay|valve|pump|solenoid|\bfan\b|heater|irrigation|switch(ed)? (load|output)/i, feature: { kind: 'load_switch', name: 'LOAD' }, label: 'Switched power output' },
  { re: /soil|moisture|potentiomet|analog|light sens|\bldr\b/i, feature: { kind: 'analog_in', name: 'ANALOG' }, label: 'Analog sensor input' },
  { re: /button|user input|keypad/i, feature: { kind: 'button', name: 'USER' }, label: 'Push button' },
  { re: /\bled\b|status light|indicator/i, feature: { kind: 'led', name: 'STATUS' }, label: 'Status LED' },
]

export interface Brief { spec: DesignSpec; requirements: Requirement[]; unsupported: string[] }

/** Reads a plain-language brief without a language model. Anything it assumes is recorded as an assumption, not hidden. */
export function interpretBrief(text: string, name?: string): Brief {
  const req: Requirement[] = [], features: Feature[] = []
  const add = (t: string, status: Requirement['status']) => req.push({ id: uid('q'), text: t, status })
  const wireless = /wi-?fi|wireless|bluetooth|\bble\b|connect(ed|ivity)|\biot\b|internet|mqtt/i.test(text)
  let mcu: McuChoice
  if (/esp32-?c3/i.test(text)) mcu = 'esp32c3'
  else if (/esp32/i.test(text)) mcu = 'esp32s3'
  else if (/rp2040|raspberry pi pico|\bpico\b/i.test(text)) mcu = 'rp2040'
  else if (/arduino|atmega|\buno\b|\bavr\b/i.test(text)) mcu = 'atmega328p'
  else mcu = wireless ? 'esp32c3' : 'esp32s3'
  const names: Record<McuChoice, string> = { esp32s3: 'ESP32-S3', esp32c3: 'ESP32-C3', rp2040: 'RP2040', atmega328p: 'ATmega328P' }
  const said = /esp32|rp2040|pico|arduino|atmega|\buno\b|\bavr\b/i.test(text)
  add(`${names[mcu]} controller`, said ? 'given' : 'assumed')
  const unsupported: string[] = []
  if (wireless) { if (mcu === 'rp2040' || mcu === 'atmega328p') unsupported.push(`${names[mcu]} has no radio. Pick an ESP32 for wireless.`); else add('Wi-Fi and Bluetooth LE', 'given') }
  for (const r of RULES) if (r.re.test(text)) { features.push(r.feature); add(r.label, 'given') }
  if (/lora\b|cellular|\blte\b|\bgps\b|gnss|\bgsm\b/i.test(text)) unsupported.push('LoRa, cellular and GPS modules have no ready-made block yet. Add the module from the parts library and wire it by hand.')
  if (/brushless|\bbldc\b|\besc\b|quadcopter|drone/i.test(text)) unsupported.push('Brushless motor drive has no ready-made block yet. The DRV8833 block drives brushed motors only.')
  if (/mains|230 ?v|120 ?v|110 ?v|\bac power\b/i.test(text)) unsupported.push('Mains voltage is not generated. It needs isolation and creepage design by a qualified engineer.')
  const battery = /batter|li-?po|li-?ion|portable|rechargeable|wearable|handheld/i.test(text)
  add(battery ? 'Single-cell LiPo with USB-C charging' : 'Powered from USB-C, 5 V', battery || /usb/i.test(text) ? 'given' : 'assumed')
  if (!features.some(f => f.kind === 'led')) { features.push({ kind: 'led', name: 'STATUS' }); add('One status LED', 'assumed') }
  if (battery) add('How long should it run on one charge? This sets the cell size and sleep schedule.', 'open')
  if (features.some(f => f.kind === 'motor')) add('What are the motor voltage and stall current? The driver handles 1.5 A RMS per bridge at most.', 'open')
  if (features.some(f => f.kind === 'load_switch')) add('What voltage and current does the switched load need?', 'open')
  add('Does the board have to fit an existing enclosure or size?', 'open')
  const guess = name || text.replace(/^(please\s+)?(build|make|design|create|i want|i need)( me)?( an?| the)?\s+/i, '').replace(/^(an?|the)\s+/i, '').split(/\s+(?:with|that|which|using|for|powered)\s+|[,.;]/i)[0].trim().slice(0, 60)
  return { spec: { name: guess ? guess[0].toUpperCase() + guess.slice(1) : 'New design', mcu, power: battery ? 'usb_lipo' : 'usb', features }, requirements: req, unsupported }
}

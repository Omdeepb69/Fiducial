import type { PartDef, Pin } from './types.ts'

export interface Caution { kind: 'strap' | 'input-only' | 'reserved'; text: string; source: string }
export interface McuInfo {
  family: 'esp32s3' | 'esp32c3' | 'atmega328p' | 'rp2040'
  label: string
  pio: { platform: string; board: string }
  fqbn: string
  framework: 'arduino'
  /** GPIO label (as printed in the symbol) to the expression used in code. */
  code: (pin: Pin) => string | undefined
  /** Labels in the order they should be handed out. */
  free: string[]
  adc: string[]
  i2c: { sda: string; scl: string }
  uart: { tx: string; rx: string }
  usb?: { dp: string; dm: string }
  caution: (pin: Pin) => Caution | undefined
}

const num = (p: Pin) => { const m = /^(?:IO|GPIO)(\d+)/.exec(p.name); return m ? m[1] : undefined }
const S3 = 'ESP32-S3-WROOM-1 datasheet p. 13', C3 = 'ESP32-C3-WROOM-02 datasheet p. 12'

const FAMILIES: { match: RegExp; info: McuInfo }[] = [
  { match: /^RF_Module:ESP32-S3-WROOM-1/, info: {
    family: 'esp32s3', label: 'ESP32-S3', pio: { platform: 'espressif32', board: 'esp32-s3-devkitc-1' }, fqbn: 'esp32:esp32:esp32s3', framework: 'arduino',
    code: p => ({ TXD0: '43', RXD0: '44', 'USB_D-': '19', 'USB_D+': '20' } as Record<string, string>)[p.name] ?? num(p),
    free: ['IO4', 'IO5', 'IO6', 'IO7', 'IO15', 'IO16', 'IO17', 'IO18', 'IO10', 'IO11', 'IO12', 'IO13', 'IO14', 'IO21', 'IO38', 'IO39', 'IO40', 'IO41', 'IO42', 'IO47', 'IO48', 'IO1', 'IO2'],
    adc: ['IO1', 'IO2', 'IO4', 'IO5', 'IO6', 'IO7', 'IO10'], i2c: { sda: 'IO8', scl: 'IO9' }, uart: { tx: 'TXD0', rx: 'RXD0' }, usb: { dp: 'USB_D+', dm: 'USB_D-' },
    caution: p => p.name === 'IO0' ? { kind: 'strap', text: 'GPIO0 has a weak pull-up and selects download mode when low at reset.', source: S3 }
      : p.name === 'IO46' ? { kind: 'strap', text: 'GPIO46 has a weak pull-down and is sampled with GPIO0 for the boot mode.', source: S3 }
      : p.name === 'IO45' ? { kind: 'strap', text: 'GPIO45 selects the VDD_SPI voltage at reset.', source: S3 }
      : p.name === 'IO3' ? { kind: 'strap', text: 'GPIO3 can select the JTAG signal source at reset.', source: 'ESP32-S3-WROOM-1 datasheet p. 15' } : undefined } },
  { match: /^RF_Module:ESP32-C3-WROOM-02/, info: {
    family: 'esp32c3', label: 'ESP32-C3', pio: { platform: 'espressif32', board: 'esp32-c3-devkitc-02' }, fqbn: 'esp32:esp32:esp32c3', framework: 'arduino',
    code: num, free: ['IO4', 'IO5', 'IO6', 'IO7', 'IO10', 'IO0', 'IO1', 'IO3'], adc: ['IO0', 'IO1', 'IO3', 'IO4'], i2c: { sda: 'IO6', scl: 'IO7' },
    uart: { tx: 'IO21/TXD', rx: 'IO20/RXD' }, usb: { dp: 'IO19', dm: 'IO18' },
    caution: p => ({ IO2: { kind: 'strap', text: 'GPIO2 is a strapping pin and floats by default.', source: C3 }, IO8: { kind: 'strap', text: 'GPIO8 is a strapping pin and floats by default.', source: C3 }, IO9: { kind: 'strap', text: 'GPIO9 has a weak pull-up and selects download mode when low at reset.', source: C3 } } as Record<string, Caution>)[p.name] } },
  { match: /^MCU_Microchip_ATmega:ATmega328P-/, info: {
    family: 'atmega328p', label: 'ATmega328P', pio: { platform: 'atmelavr', board: 'pro8MHzatmega328' }, fqbn: 'arduino:avr:pro:cpu=8MHzatmega328', framework: 'arduino',
    code: p => { const m = /^(P[BCD])(\d)$/.exec(p.name); if (!m) return p.name === 'ADC6' ? 'A6' : p.name === 'ADC7' ? 'A7' : undefined; return m[1] === 'PD' ? m[2] : m[1] === 'PB' ? String(8 + +m[2]) : `A${m[2]}` },
    free: ['PD2', 'PD3', 'PD4', 'PD5', 'PD6', 'PD7', 'PB0', 'PB1', 'PB2', 'PC0', 'PC1', 'PC2', 'PC3'], adc: ['PC0', 'PC1', 'PC2', 'PC3'], i2c: { sda: 'PC4', scl: 'PC5' }, uart: { tx: 'PD1', rx: 'PD0' },
    caution: () => undefined } },
  { match: /^MCU_RaspberryPi:RP2040$/, info: {
    family: 'rp2040', label: 'RP2040', pio: { platform: 'raspberrypi', board: 'pico' }, fqbn: 'rp2040:rp2040:rpipico', framework: 'arduino',
    code: num, free: ['GPIO2', 'GPIO3', 'GPIO6', 'GPIO7', 'GPIO8', 'GPIO9', 'GPIO10', 'GPIO11', 'GPIO12', 'GPIO13', 'GPIO14', 'GPIO15', 'GPIO16', 'GPIO17', 'GPIO18', 'GPIO19', 'GPIO20', 'GPIO21', 'GPIO22'],
    adc: ['GPIO26_ADC0', 'GPIO27_ADC1', 'GPIO28_ADC2', 'GPIO29_ADC3'], i2c: { sda: 'GPIO4', scl: 'GPIO5' }, uart: { tx: 'GPIO0', rx: 'GPIO1' }, usb: { dp: 'USB_DP', dm: 'USB_DM' },
    caution: p => p.name === 'TESTEN' ? { kind: 'strap', text: 'TESTEN is a factory test input and must be tied to ground.', source: 'RP2040 datasheet p. 14' } : undefined } },
]
export const mcuInfo = (part: PartDef): McuInfo | undefined => FAMILIES.find(f => f.match.test(part.id))?.info
